import type { CollectionAfterChangeHook, Field, FieldAccess } from 'payload';
import { MARKET_MODES, MARKET_STATUS, options } from './constants.js';
import { scheduleLead } from './engine.js';

/**
 * The partner marketplace on a lead (sidebar of the lead screen):
 *
 *   - **Partner selling** (staff choose): Automatic (as set in Partner marketplace), Keep
 *     for our team (never given to partners) or Give to partners now.
 *   - **Customer asked not to share**: never sold, whatever the rules say.
 *   - What the engine decided and **why** (read-only).
 *   - **Given to partners**: who got it (open a row to take it back).
 *
 * Nobody can set any of this when creating a lead (anyone can create one through the
 * public API). The engine writes its own read-only fields with a targeted update, never a
 * whole-lead save, so it can never undo what someone else just changed on the lead.
 */
const staffEdit: FieldAccess = ({ req }) => {
  const role = (req.user as { role?: string } | null)?.role;
  return role === 'admin' || role === 'handler';
};
const never: FieldAccess = () => false;

export const leadMarketplaceFields: Field[] = [
  {
    name: 'marketMode',
    label: 'Partner selling',
    type: 'select',
    defaultValue: 'auto',
    options: options(MARKET_MODES),
    access: { create: never, update: staffEdit },
    admin: {
      position: 'sidebar',
      description:
        'Automatic follows Partner marketplace → Selling. Or keep this lead for our team only, or give it to partners now.',
    },
  },
  {
    name: 'marketOptOut',
    label: 'Customer asked not to share',
    type: 'checkbox',
    defaultValue: false,
    access: { create: never, update: staffEdit },
    admin: { position: 'sidebar' },
  },
  {
    name: 'marketStatus',
    label: 'Marketplace',
    type: 'select',
    index: true,
    options: options(MARKET_STATUS),
    access: { create: never, update: never },
    admin: { position: 'sidebar', readOnly: true },
  },
  {
    name: 'marketReason',
    label: 'Why',
    type: 'textarea',
    access: { create: never, update: never },
    admin: { position: 'sidebar', readOnly: true },
  },
  {
    name: 'marketRule',
    label: 'Decided by',
    type: 'text',
    access: { create: never, update: never },
    admin: { position: 'sidebar', readOnly: true },
  },
  {
    // Which "Leads we keep" row kept this lead (engine only; counts towards its daily number).
    name: 'marketKeep',
    type: 'text',
    index: true,
    access: { create: never, update: never },
    admin: { hidden: true },
  },
  {
    name: 'marketCheckedAt',
    type: 'date',
    access: { create: never, update: never },
    admin: { hidden: true },
  },
  {
    name: 'partnerAllocations',
    label: 'Given to partners',
    type: 'join',
    collection: 'lead-allocations',
    on: 'lead',
    admin: { position: 'sidebar' },
  },
];

/** After any save of a lead: let the engine look at it (after classification has run). */
export const marketplaceAfterSave: CollectionAfterChangeHook = ({ doc, req }) => {
  if (req.context?.classifying || req.context?.marketEngine) return doc;
  scheduleLead(req.payload, doc.id);
  return doc;
};
