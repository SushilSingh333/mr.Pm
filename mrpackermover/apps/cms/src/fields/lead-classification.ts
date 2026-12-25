import type {
  CollectionAfterChangeHook,
  CollectionBeforeChangeHook,
  Field,
  FieldAccess,
  Payload,
} from 'payload';
import { sql } from '@payloadcms/db-postgres';
import {
  classify,
  destinationGiven,
  LOCAL_LIMIT_KM,
  MOVE_KINDS,
  placeIndex,
} from '../lib/lead-classify.js';
import { roadDistanceKm } from '../lib/road-distance.js';

/**
 * Where a lead's move starts and ends, and what kind of move it is (lib/lead-classify.ts).
 *
 * Filled automatically AFTER the lead is saved, so classifying can never slow down or fail
 * a quote form: the customer's request is stored first, the fields follow a moment later.
 * Staff can correct them; a corrected lead is not re-classified over the correction unless
 * its addresses change.
 *
 * Nobody can set these when creating a lead (anyone may create one through the public API),
 * and only admins and handlers can change them.
 */

const staffEdit: FieldAccess = ({ req }) => {
  const role = (req.user as { role?: string } | null)?.role;
  return role === 'admin' || role === 'handler';
};
const never: FieldAccess = () => false;

export const leadClassificationFields: Field[] = [
  {
    name: 'pickupCity',
    type: 'relationship',
    relationTo: 'locations',
    index: true,
    filterOptions: { type: { equals: 'city' } },
    access: { create: never, update: staffEdit },
    admin: {
      position: 'sidebar',
      description: 'City the move starts in. Filled from the pickup address; correct it if wrong.',
    },
  },
  {
    name: 'dropCity',
    type: 'relationship',
    relationTo: 'locations',
    index: true,
    filterOptions: { type: { equals: 'city' } },
    access: { create: never, update: staffEdit },
    admin: { position: 'sidebar', description: 'City the move ends in, when given.' },
  },
  {
    name: 'moveKind',
    type: 'select',
    index: true,
    options: MOVE_KINDS.map((k) => ({ label: k.label, value: k.value })),
    access: { create: never, update: staffEdit },
    admin: { position: 'sidebar', description: 'Local or intercity home move, office, vehicle…' },
  },
  {
    // 'auto' (the classifier) or 'staff' (someone corrected it). Not shown.
    name: 'classifiedBy',
    type: 'select',
    options: [
      { label: 'Automatic', value: 'auto' },
      { label: 'Staff', value: 'staff' },
    ],
    access: { create: never, update: never },
    admin: { hidden: true },
  },
];

const idOf = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'object') {
    const id = (v as { id?: unknown }).id;
    return id == null ? null : String(id);
  }
  return String(v);
};

/** A person changing the classification by hand marks it as theirs. */
export const markStaffClassification: CollectionBeforeChangeHook = ({
  data,
  originalDoc,
  operation,
  req,
}) => {
  if (operation !== 'update' || !data || !req.user || req.context?.classifying) return data;
  const changed =
    ('pickupCity' in data && idOf(data.pickupCity) !== idOf(originalDoc?.pickupCity)) ||
    ('dropCity' in data && idOf(data.dropCity) !== idOf(originalDoc?.dropCity)) ||
    ('moveKind' in data && data.moveKind !== originalDoc?.moveKind);
  if (changed) data.classifiedBy = 'staff';
  return data;
};

const INPUTS = ['pickup', 'dropLocation', 'service', 'distanceKm'] as const;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Classify one lead and store the result (also used by the backfill script and timer).
 *
 * Written with ONE targeted UPDATE of these columns, never a whole-document save. A
 * whole save writes back every field as it was when read, so if a handler assigned the
 * lead (or a salesperson moved it on) in the moment between our read and our write, their
 * change would be silently undone. Touching only our own columns makes that impossible,
 * and it adds no version entry or "updated" time to the lead.
 *
 * Returns 'updated', 'same' or 'missing' (the row is not there yet: a new lead whose saving
 * request has not committed).
 */
export async function classifyLead(
  payload: Payload,
  lead: Record<string, unknown> & { id: string | number },
  opts: { fresh?: boolean; overrideStaff?: boolean } = {},
): Promise<'updated' | 'same' | 'missing'> {
  const index = await placeIndex(payload, opts.fresh);
  const c = classify(lead as never, index);
  // A home move the form did not measure: ask Google Maps for the road distance (the same
  // 40 km line as the price checker). No answer: the addresses decide, as above.
  let measuredKm: number | null = null;
  const formKm = Number(lead.distanceKm);
  if (
    !(formKm > 0) &&
    // a home move: local, intercity, or "other" (neither address is a place we know)
    ['local-household', 'intercity-household', 'other'].includes(c.moveKind) &&
    String(lead.pickup ?? '').trim() &&
    destinationGiven(lead.dropLocation as string | null)
  ) {
    measuredKm = await roadDistanceKm(String(lead.pickup), String(lead.dropLocation));
    if (measuredKm != null)
      c.moveKind = measuredKm < LOCAL_LIMIT_KM ? 'local-household' : 'intercity-household';
  }
  const same =
    idOf(lead.pickupCity) === idOf(c.pickupCity) &&
    idOf(lead.dropCity) === idOf(c.dropCity) &&
    lead.moveKind === c.moveKind &&
    lead.classifiedBy === 'auto' &&
    measuredKm == null;
  if (same) return 'same';
  const db = (
    payload.db as unknown as {
      drizzle: { execute: (q: unknown) => Promise<{ rowCount?: number | null }> };
    }
  ).drizzle;
  const num = (v: string | number | null) => (v == null ? null : Number(v));
  const res = await db.execute(
    sql`UPDATE leads SET pickup_city_id = ${num(c.pickupCity)}, drop_city_id = ${num(c.dropCity)},
        move_kind = ${c.moveKind}, classified_by = 'auto',
        distance_km = COALESCE(distance_km, ${measuredKm})
        WHERE id = ${Number(lead.id)} AND (classified_by IS NULL OR classified_by = 'auto' OR ${opts.overrideStaff === true})`,
  );
  return (res.rowCount ?? 0) > 0 ? 'updated' : 'missing';
}

/**
 * After a lead is saved: classify it on the next tick. A new lead's row only becomes
 * visible when the saving request commits, so the first tries may not find it yet; it
 * waits and tries again. Any failure is logged and left for the marketplace timer to
 * retry, never thrown.
 */
export const classifyAfterSave: CollectionAfterChangeHook = ({
  doc,
  previousDoc,
  operation,
  req,
}) => {
  if (req.context?.classifying) return doc;
  if (operation !== 'create' && operation !== 'update') return doc;
  const inputsChanged =
    operation === 'create' ||
    INPUTS.some((k) => (doc as Record<string, unknown>)[k] !== previousDoc?.[k]);
  const missing = !doc.moveKind;
  if (!inputsChanged && !missing) return doc;
  // A staff correction stands until the addresses themselves change.
  if (doc.classifiedBy === 'staff' && !inputsChanged) return doc;
  const payload = req.payload;
  setImmediate(() => {
    void (async () => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          // A new lead is only visible once the request that saved it commits.
          const result = await classifyLead(payload, doc as never, {
            // Only a lead whose ADDRESSES changed after a staff correction is re-read.
            overrideStaff: doc.classifiedBy === 'staff',
          });
          if (result !== 'missing') return;
        } catch (error) {
          payload.logger.warn({ err: error, lead: doc.id }, 'lead-classify: could not classify');
          return;
        }
        await wait(400 * (attempt + 1));
      }
    })();
  });
  return doc;
};
