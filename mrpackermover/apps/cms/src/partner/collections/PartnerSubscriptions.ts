import { sql } from '@payloadcms/db-postgres';
import type { Access, CollectionConfig } from 'payload';
import { isRole } from '../../access/index.js';
import { MOVE_KINDS, ORDER_STATUS, PACKAGE_TIERS, options } from '../constants.js';
import { ledger } from '../ledger.js';
import { notifyPartner } from '../notify.js';
import { kickEngine } from '../engine.js';
import { onPackageActivated } from '../referrals.js';
import { liveCities } from '../cities.js';
import { priceOf } from '../pricing.js';
import { StaffError } from '../staff-error.js';

/**
 * A package a partner bought: the order and, once paid, the subscription that pays for
 * their leads.
 *
 * Paying (agreed 15 Dec 2026): the app shows our QR code; the partner pays, then sends the
 * UTR and a screenshot (status "Payment submitted"). Staff check the bank and set the
 * status to **Active** to approve (the package starts now and ends after its validity), or
 * **Payment rejected** with a note. The partner is told either way.
 *
 * Everything about the package is COPIED here at the moment of buying (name, leads,
 * validity, price, GST, cities, kinds), so a later price change never changes an order.
 * Lead counts (delivered, credited) are kept up to date by the marketplace engine from the
 * lead allocations; remaining = total + credited + extra − delivered.
 */
const staff: Access = ({ req }) => isRole(req, 'admin', 'handler');

const addDays = (iso: string, days: number) =>
  new Date(new Date(iso).getTime() + days * 86400000).toISOString();
const idOf = (v: unknown) => Number(typeof v === 'object' && v ? (v as { id: unknown }).id : v);
const asIds = (v: unknown) => ((v as unknown[]) ?? []).map(idOf).filter(Boolean);

export const PartnerSubscriptions: CollectionConfig = {
  slug: 'partner-subscriptions',
  labels: { singular: 'Partner order', plural: 'Partner orders' },
  admin: {
    group: 'Partners',
    useAsTitle: 'orderNumber',
    defaultColumns: [
      'orderNumber',
      'partner',
      'packageName',
      'cities',
      'moveKinds',
      'status',
      'endsAt',
    ],
    description:
      'Packages bought by partners. To approve a payment: check the UTR in the bank, then set Status to Active (the partner must be Verified first). Sold one on the phone? Create an order: pick the partner and the package, set Status to Active, save.',
    hidden: ({ user }) => !['admin', 'handler'].includes(String((user as { role?: string })?.role)),
  },
  access: {
    read: staff,
    create: ({ req }) => isRole(req, 'admin'),
    update: staff,
    delete: ({ req }) => isRole(req, 'admin'),
  },
  hooks: {
    beforeValidate: [
      // An order staff create by hand (a package sold on the phone): picking the package
      // fills in everything else, priced the way the app prices it. The cities and kinds of
      // move left empty come from the partner's profile, within what the package covers.
      async ({ data, operation, req }) => {
        if (operation !== 'create' || !data?.package || data.packageName) return data;
        const p = (await req.payload
          .findByID({
            collection: 'lead-packages',
            id: idOf(data.package),
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)) as Record<string, unknown> | null;
        if (!p) return data;
        Object.assign(data, {
          packageName: p.name,
          tier: p.tier ?? null,
          leadCount: p.leadCount,
          validityDays: p.validityDays,
          maxPerDay: p.maxPerDay ?? null,
          dailyLeadMin: p.dailyLeadMin || null,
          badLeadAllowancePct: p.badLeadAllowancePct ?? 15,
          ...priceOf(p),
        });
        const partner = data.partner
          ? ((await req.payload
              .findByID({
                collection: 'partners',
                id: idOf(data.partner),
                depth: 0,
                overrideAccess: true,
              })
              .catch(() => null)) as Record<string, unknown> | null)
          : null;
        if (!asIds(data.cities).length) {
          const covered = asIds(p.cities).length
            ? asIds(p.cities)
            : (await liveCities(req.payload)).map((c) => c.id);
          data.cities = asIds(partner?.serviceCities).filter((c) => covered.includes(c));
          if (!data.cities.length && covered.length === 1) data.cities = covered;
        }
        if (!((data.moveKinds as unknown[]) ?? []).length) {
          const covered = (p.moveKinds as string[]) ?? [];
          const theirs = (partner?.moveKinds as string[]) ?? [];
          data.moveKinds = covered.length ? theirs.filter((k) => covered.includes(k)) : theirs;
          if (!data.moveKinds.length && covered.length === 1) data.moveKinds = covered;
        }
        return data;
      },
    ],
    beforeChange: [
      async ({ data, originalDoc, operation, req }) => {
        if (!data) return data;
        if (operation === 'create') {
          if (!((data.cities as unknown[]) ?? []).length) {
            throw new StaffError(
              'Pick the cities this package covers: the partner has none of them on their profile.',
            );
          }
          if (!((data.moveKinds as unknown[]) ?? []).length) {
            throw new StaffError(
              'Pick the kinds of move this package covers: the partner has none of them on their profile.',
            );
          }
        }
        if (operation === 'create' && !data.orderNumber) {
          const d = new Date();
          const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
          data.orderNumber = `MPP-${ymd}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
        }
        const before = originalDoc?.status;
        const after = data.status;
        if (after && (operation === 'create' || after !== before)) {
          // Approving: only an order waiting for payment can become active. Staff may also
          // create an order as Active straight away (paid on the phone or in cash).
          if (after === 'active' && before !== 'active') {
            if (
              operation === 'update' &&
              !['payment-submitted', 'awaiting-payment', 'rejected'].includes(String(before))
            ) {
              throw new StaffError(`An order that is "${before}" cannot be made active.`);
            }
            // The package's days start now, and only verified partners receive leads: verify
            // first, so no paid day goes by without leads.
            const pid = data.partner ?? originalDoc?.partner;
            const partner = (await req.payload
              .findByID({
                collection: 'partners',
                id: typeof pid === 'object' ? pid?.id : pid,
                depth: 0,
                overrideAccess: true,
              })
              .catch(() => null)) as { status?: string; businessName?: string } | null;
            if (partner?.status !== 'verified') {
              throw new StaffError(
                `${partner?.businessName ?? 'This partner'} is not verified yet. Check their documents and set them to Verified (Partners), then approve the payment, so their package days do not run while they cannot get leads.`,
              );
            }
            const start = new Date().toISOString();
            data.startsAt = start;
            data.endsAt = addDays(
              start,
              Number(data.validityDays ?? originalDoc?.validityDays ?? 30),
            );
            data.leadsTotal = Number(data.leadCount ?? originalDoc?.leadCount ?? 0);
            data.approvedBy = req.user?.id ?? null;
            data.approvedAt = start;
            data.rejectionNote = null;
          }
          if (after === 'rejected' && !(data.rejectionNote ?? '').trim()) {
            throw new StaffError(
              'Write a short reason in "Rejection note": the partner will see it.',
            );
          }
        }
        return data;
      },
    ],
    afterChange: [
      ({ doc, previousDoc, operation, req }) => {
        const createdActive = operation === 'create' && doc.status === 'active';
        if (!createdActive && (operation !== 'update' || doc.status === previousDoc?.status))
          return doc;
        const payload = req.payload;
        const partnerId = typeof doc.partner === 'object' ? doc.partner?.id : doc.partner;
        const by = req.user
          ? { id: req.user.id, name: String((req.user as { name?: string }).name ?? '') }
          : null;
        setImmediate(() => {
          void (async () => {
            if (doc.status === 'active') {
              // A package with a daily minimum runs every day: leads paused before it was
              // bought are switched back on (staff can still pause them by hand).
              if (Number(doc.dailyLeadMin) > 0) {
                const res = (await (
                  payload.db as unknown as {
                    drizzle: { execute: (q: unknown) => Promise<{ rows?: unknown[] }> };
                  }
                ).drizzle.execute(
                  sql`UPDATE partners SET paused = false WHERE id = ${Number(partnerId)} AND paused = true RETURNING id`,
                )) as { rows?: unknown[] };
                if (res.rows?.length) {
                  await notifyPartner(payload, partnerId, {
                    type: 'account',
                    title: 'New leads are switched on',
                    body: `${doc.packageName} gives you at least ${doc.dailyLeadMin} leads a day, so leads cannot stay paused while it runs.`,
                  });
                }
              }
              await notifyPartner(payload, partnerId, {
                type: 'payment-approved',
                title: 'Payment approved: package active',
                body: `${doc.packageName}: ${doc.leadsTotal} leads until ${new Date(doc.endsAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })}.`,
                data: { orderId: doc.id },
              });
              await ledger(payload, {
                partner: partnerId,
                subscription: doc.id,
                event: 'payment-approved',
                amount: doc.total,
                by,
              });
              await onPackageActivated(payload, doc);
              kickEngine(payload, 'package-activated');
            } else if (doc.status === 'rejected') {
              await notifyPartner(payload, partnerId, {
                type: 'payment-rejected',
                title: 'Payment could not be confirmed',
                body: String(doc.rejectionNote ?? ''),
                data: { orderId: doc.id },
              });
              await ledger(payload, {
                partner: partnerId,
                subscription: doc.id,
                event: 'payment-rejected',
                note: doc.rejectionNote,
                by,
              });
            } else {
              await ledger(payload, {
                partner: partnerId,
                subscription: doc.id,
                event: 'order-status',
                note: `${previousDoc?.status} -> ${doc.status}`,
                by,
              });
            }
          })().catch((e) =>
            payload.logger.warn({ err: e }, 'partner-subscriptions: follow-up failed'),
          );
        });
        return doc;
      },
    ],
  },
  fields: [
    {
      name: 'orderNumber',
      type: 'text',
      unique: true,
      index: true,
      admin: { readOnly: true, condition: (data) => Boolean(data?.id) },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'partner',
          type: 'relationship',
          relationTo: 'partners',
          required: true,
          index: true,
          admin: { width: '50%' },
        },
        {
          name: 'package',
          type: 'relationship',
          relationTo: 'lead-packages',
          admin: {
            width: '50%',
            description: 'Creating an order by hand? Pick the package: the rest fills itself.',
            condition: (data) => !data?.id || Boolean(data?.package),
          },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'cities',
          type: 'relationship',
          relationTo: 'locations',
          hasMany: true,
          filterOptions: { type: { equals: 'city' } },
          admin: {
            width: '50%',
            description: 'Leads come from these. Empty = the partner’s own cities.',
          },
        },
        {
          name: 'moveKinds',
          type: 'select',
          hasMany: true,
          label: 'Kinds of move',
          options: options(MOVE_KINDS),
          admin: { width: '50%', description: 'Empty = the partner’s own kinds of move.' },
        },
      ],
    },
    {
      name: 'payment',
      type: 'group',
      label: 'Payment',
      admin: { description: 'What the partner sent after paying (or what you took by phone).' },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'method',
              type: 'select',
              label: 'Paid by',
              options: [
                { label: 'UPI', value: 'upi' },
                { label: 'Bank transfer', value: 'bank-transfer' },
                { label: 'Cash', value: 'cash' },
                { label: 'Other', value: 'other' },
              ],
              admin: { width: '33%' },
            },
            { name: 'utr', type: 'text', label: 'UTR / reference', admin: { width: '33%' } },
            {
              name: 'paidAmount',
              type: 'number',
              label: 'Amount paid (₹)',
              admin: { width: '33%', description: '₹ the partner says they paid' },
            },
          ],
        },
        {
          name: 'proof',
          type: 'upload',
          relationTo: 'partner-files',
          label: 'Screenshot',
          admin: { description: 'Click to open it full size.' },
        },
        {
          name: 'submittedAt',
          type: 'date',
          label: 'Sent at',
          admin: {
            readOnly: true,
            date: { pickerAppearance: 'dayAndTime' },
            condition: (data) => Boolean(data?.payment?.submittedAt),
          },
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'Package, as bought',
      admin: {
        initCollapsed: true,
        description: 'Copied from the package when the order was placed.',
        // Creating with a package picked: these are filled from it on save.
        condition: (data) => Boolean(data?.id) || !data?.package,
      },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'packageName',
              type: 'text',
              label: 'Package',
              required: true,
              admin: { width: '50%' },
            },
            {
              name: 'tier',
              type: 'select',
              options: options(PACKAGE_TIERS),
              admin: { width: '50%' },
            },
          ],
        },
        {
          type: 'row',
          fields: [
            {
              name: 'leadCount',
              type: 'number',
              label: 'Leads',
              required: true,
              min: 0,
              admin: { width: '25%' },
            },
            {
              name: 'validityDays',
              type: 'number',
              label: 'Valid for (days)',
              required: true,
              min: 1,
              admin: { width: '25%' },
            },
            {
              name: 'maxPerDay',
              type: 'number',
              label: 'Max leads a day',
              admin: { width: '25%' },
            },
            {
              name: 'dailyLeadMin',
              type: 'number',
              min: 1,
              label: 'Minimum leads a day',
              validate: (
                value: unknown,
                { siblingData }: { siblingData: Record<string, unknown> },
              ) => {
                const min = Number(value) || 0;
                const max = Number(siblingData?.maxPerDay) || 0;
                return !min || !max || min <= max || 'Cannot be more than "Max leads a day".';
              },
              admin: {
                width: '25%',
                description:
                  'We give at least this many a day while it runs (when enough leads come in). The partner cannot pause or lower their daily limit below it. Empty = no minimum.',
              },
            },
            {
              name: 'badLeadAllowancePct',
              type: 'number',
              label: 'Bad leads we credit (%)',
              defaultValue: 15,
              admin: { width: '25%' },
            },
          ],
        },
        {
          type: 'row',
          fields: [
            {
              name: 'price',
              type: 'number',
              label: 'Price (₹, before GST)',
              required: true,
              min: 0,
              admin: { width: '25%' },
            },
            {
              name: 'gstRate',
              type: 'number',
              label: 'GST %',
              min: 0,
              admin: { width: '25%' },
            },
            {
              name: 'gstAmount',
              type: 'number',
              label: 'GST (₹)',
              min: 0,
              admin: { width: '25%' },
            },
            {
              name: 'total',
              type: 'number',
              label: 'To pay (₹)',
              required: true,
              min: 0,
              admin: { width: '25%' },
            },
          ],
        },
      ],
    },
    {
      name: 'staffNote',
      type: 'textarea',
      label: 'Note for our team',
      admin: { description: 'Not shown to the partner.' },
    },
    // ── Sidebar ──
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'awaiting-payment',
      index: true,
      options: options(ORDER_STATUS),
      admin: {
        position: 'sidebar',
        description:
          'Set to Active to approve the payment: the package starts now. Creating one for a partner who already paid? Pick Active.',
      },
    },
    {
      name: 'rejectionNote',
      type: 'textarea',
      admin: {
        position: 'sidebar',
        condition: (d) => d?.status === 'rejected',
        description: 'Why the payment could not be confirmed. Shown to the partner.',
      },
    },
    {
      name: 'startsAt',
      type: 'date',
      label: 'Started',
      index: true,
      admin: {
        position: 'sidebar',
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        condition: (data) => Boolean(data?.startsAt),
      },
    },
    {
      name: 'endsAt',
      type: 'date',
      label: 'Ends',
      index: true,
      admin: {
        position: 'sidebar',
        condition: (data) => Boolean(data?.startsAt),
        date: { pickerAppearance: 'dayAndTime' },
        description: 'Staff may extend it.',
      },
    },
    {
      name: 'leadsTotal',
      type: 'number',
      label: 'Leads in the package',
      defaultValue: 0,
      admin: { position: 'sidebar', readOnly: true, condition: (data) => Boolean(data?.startsAt) },
    },
    {
      name: 'leadsDelivered',
      type: 'number',
      label: 'Leads given',
      defaultValue: 0,
      admin: {
        position: 'sidebar',
        readOnly: true,
        description: 'Kept up to date automatically.',
        condition: (data) => Boolean(data?.startsAt),
      },
    },
    {
      name: 'leadsCredited',
      type: 'number',
      label: 'Bad leads credited back',
      defaultValue: 0,
      admin: { position: 'sidebar', readOnly: true, condition: (data) => Boolean(data?.startsAt) },
    },
    {
      name: 'extraLeads',
      type: 'number',
      label: 'Extra leads',
      defaultValue: 0,
      admin: {
        position: 'sidebar',
        condition: (data) => Boolean(data?.id),
        description: 'Staff: add (or remove) leads by hand, e.g. goodwill.',
      },
    },
    {
      name: 'approvedBy',
      type: 'relationship',
      relationTo: 'users',
      admin: {
        position: 'sidebar',
        readOnly: true,
        condition: (data) => Boolean(data?.approvedBy),
      },
    },
    {
      name: 'approvedAt',
      type: 'date',
      admin: {
        position: 'sidebar',
        readOnly: true,
        condition: (data) => Boolean(data?.approvedAt),
      },
    },
    {
      name: 'reminded',
      type: 'select',
      hasMany: true,
      options: ['7-days', '2-days', 'ended'],
      admin: { hidden: true },
    },
  ],
};
