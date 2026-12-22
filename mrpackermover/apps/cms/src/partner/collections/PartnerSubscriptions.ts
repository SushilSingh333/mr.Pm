import { sql } from '@payloadcms/db-postgres';
import type { Access, CollectionConfig } from 'payload';
import { isRole } from '../../access/index.js';
import { MOVE_KINDS, ORDER_STATUS, PACKAGE_TIERS, options } from '../constants.js';
import { ledger } from '../ledger.js';
import { notifyPartner } from '../notify.js';
import { kickEngine } from '../engine.js';
import { onPackageActivated } from '../referrals.js';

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

export const PartnerSubscriptions: CollectionConfig = {
  slug: 'partner-subscriptions',
  labels: { singular: 'Partner order / package', plural: 'Partner orders & packages' },
  admin: {
    group: 'Partners',
    useAsTitle: 'orderNumber',
    defaultColumns: [
      'orderNumber',
      'partner',
      'packageName',
      'total',
      'status',
      'endsAt',
      'createdAt',
    ],
    description:
      'Packages bought by partners. To approve a payment: check the UTR in the bank, then set Status to Active (the partner must be Verified first).',
    hidden: ({ user }) => !['admin', 'handler'].includes(String((user as { role?: string })?.role)),
  },
  access: {
    read: staff,
    create: ({ req }) => isRole(req, 'admin'),
    update: staff,
    delete: ({ req }) => isRole(req, 'admin'),
  },
  hooks: {
    beforeChange: [
      async ({ data, originalDoc, operation, req }) => {
        if (!data) return data;
        if (operation === 'create' && !data.orderNumber) {
          const d = new Date();
          const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
          data.orderNumber = `MPP-${ymd}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
        }
        const before = originalDoc?.status;
        const after = data.status;
        if (operation === 'update' && after && after !== before) {
          // Approving: only an order waiting for payment can become active.
          if (after === 'active' && before !== 'active') {
            if (!['payment-submitted', 'awaiting-payment', 'rejected'].includes(String(before))) {
              throw new Error(`An order that is "${before}" cannot be made active.`);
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
              throw new Error(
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
            throw new Error('Write a short reason in "Rejection note": the partner will see it.');
          }
        }
        return data;
      },
    ],
    afterChange: [
      ({ doc, previousDoc, operation, req }) => {
        if (operation !== 'update' || doc.status === previousDoc?.status) return doc;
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
    { name: 'orderNumber', type: 'text', unique: true, index: true, admin: { readOnly: true } },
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
          admin: { width: '50%' },
        },
      ],
    },
    {
      type: 'collapsible',
      label: 'Package, as bought',
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'packageName', type: 'text', required: true, admin: { width: '50%' } },
            {
              name: 'tier',
              type: 'select',
              options: options(PACKAGE_TIERS),
              admin: { width: '50%' },
            },
          ],
        },
        { name: 'moveKinds', type: 'select', hasMany: true, options: options(MOVE_KINDS) },
        { name: 'cities', type: 'relationship', relationTo: 'locations', hasMany: true },
        {
          type: 'row',
          fields: [
            { name: 'leadCount', type: 'number', required: true, min: 0, admin: { width: '25%' } },
            {
              name: 'validityDays',
              type: 'number',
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
              required: true,
              min: 0,
              admin: { width: '25%', description: '₹ before GST' },
            },
            {
              name: 'gstRate',
              type: 'number',
              min: 0,
              admin: { width: '25%', description: 'GST %' },
            },
            {
              name: 'gstAmount',
              type: 'number',
              min: 0,
              admin: { width: '25%', description: '₹' },
            },
            {
              name: 'total',
              type: 'number',
              required: true,
              min: 0,
              admin: { width: '25%', description: '₹ to pay' },
            },
          ],
        },
      ],
    },
    {
      name: 'payment',
      type: 'group',
      admin: { description: 'What the partner sent after paying.' },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'method',
              type: 'select',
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
              admin: { width: '33%', description: '₹ the partner says they paid' },
            },
          ],
        },
        {
          name: 'proof',
          type: 'upload',
          relationTo: 'partner-files',
          admin: { description: 'Payment screenshot (click to open it full size).' },
        },
        {
          name: 'submittedAt',
          type: 'date',
          admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
        },
      ],
    },
    {
      name: 'staffNote',
      type: 'textarea',
      admin: { description: 'Internal note (not shown to the partner).' },
    },
    // ── Sidebar ──
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'awaiting-payment',
      index: true,
      options: options(ORDER_STATUS),
      admin: { position: 'sidebar', description: 'Set to Active to approve the payment.' },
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
      index: true,
      admin: { position: 'sidebar', readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'endsAt',
      type: 'date',
      index: true,
      admin: {
        position: 'sidebar',
        date: { pickerAppearance: 'dayAndTime' },
        description: 'Staff may extend it.',
      },
    },
    {
      name: 'leadsTotal',
      type: 'number',
      defaultValue: 0,
      admin: { position: 'sidebar', readOnly: true },
    },
    {
      name: 'leadsDelivered',
      type: 'number',
      defaultValue: 0,
      admin: { position: 'sidebar', readOnly: true, description: 'Kept up to date automatically.' },
    },
    {
      name: 'leadsCredited',
      type: 'number',
      defaultValue: 0,
      admin: { position: 'sidebar', readOnly: true, description: 'Bad leads returned.' },
    },
    {
      name: 'extraLeads',
      type: 'number',
      defaultValue: 0,
      admin: {
        position: 'sidebar',
        description: 'Staff: add (or remove) leads by hand, e.g. goodwill.',
      },
    },
    {
      name: 'approvedBy',
      type: 'relationship',
      relationTo: 'users',
      admin: { position: 'sidebar', readOnly: true },
    },
    { name: 'approvedAt', type: 'date', admin: { position: 'sidebar', readOnly: true } },
    {
      name: 'reminded',
      type: 'select',
      hasMany: true,
      options: ['7-days', '2-days', 'ended'],
      admin: { hidden: true },
    },
  ],
};
