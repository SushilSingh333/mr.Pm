import type { Access, CollectionConfig } from 'payload';
import { isRole } from '../../access/index.js';
import {
  ALLOCATION_SOURCES,
  ALLOCATION_STAGES,
  BAD_LEAD_DECISIONS,
  BAD_LEAD_REASONS,
  LOST_REASONS,
  options,
} from '../constants.js';
import { afterAllocationChange, prepareManualAllocation } from '../engine.js';

/**
 * One lead given to one partner. The heart of the marketplace.
 *
 * At most two per lead: each takes a `slot` (1 or 2) and the database refuses a second row
 * in the same slot, so a lead can never reach a third partner, however two requests race.
 * A partner can also never hold the same lead twice.
 *
 * Staff use this table to:
 *   - **Give a lead to a partner by hand**: Create new → pick the lead and the partner
 *     (tick "Free" to give it without using their package). The partner's package and the
 *     2-partner limit are checked, with a clear message when it can't be done.
 *   - **Take a lead back**: set Status to "Taken back". The lead returns to their package.
 *   - **Decide a bad-lead report**: set the decision to Credited or Not credited.
 * The partner is notified in the app every time.
 *
 * The partner's own work on the lead (stage, follow-up date, quote, notes) is written by the
 * partner app through /api/partner/v1/leads.
 */
const staff: Access = ({ req }) => isRole(req, 'admin', 'handler');

export const LeadAllocations: CollectionConfig = {
  slug: 'lead-allocations',
  labels: { singular: 'Lead given to a partner', plural: 'Leads given to partners' },
  admin: {
    group: 'Partners',
    defaultColumns: ['lead', 'partner', 'stage', 'source', 'status', 'deliveredAt'],
    description:
      'Every lead given to a partner. Create one to give a lead by hand; set Status to "Taken back" to take it back.',
    hidden: ({ user }) => !['admin', 'handler'].includes(String((user as { role?: string })?.role)),
  },
  access: { read: staff, create: staff, update: staff, delete: ({ req }) => isRole(req, 'admin') },
  indexes: [
    { fields: ['lead', 'slot'], unique: true },
    { fields: ['lead', 'partner'], unique: true },
  ],
  hooks: {
    beforeChange: [prepareManualAllocation],
    afterChange: [afterAllocationChange],
  },
  fields: [
    {
      type: 'row',
      fields: [
        {
          name: 'lead',
          type: 'relationship',
          relationTo: 'leads',
          required: true,
          index: true,
          admin: { width: '50%' },
        },
        {
          name: 'partner',
          type: 'relationship',
          relationTo: 'partners',
          required: true,
          index: true,
          admin: { width: '50%' },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'subscription',
          type: 'relationship',
          relationTo: 'partner-subscriptions',
          index: true,
          admin: {
            width: '50%',
            description: 'The package paying for it. Leave empty: the best one is chosen.',
          },
        },
        {
          name: 'free',
          type: 'checkbox',
          virtual: true,
          admin: {
            width: '50%',
            description: 'Give it free (goodwill, trial): not taken from a package.',
            condition: (data) => !data?.id,
          },
        },
      ],
    },
    // ── The partner's work on the lead ──
    {
      type: 'collapsible',
      label: "Partner's progress",
      // Filled by the partner in the app once they have the lead.
      admin: { condition: (data) => Boolean(data?.id) },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'stage',
              type: 'select',
              defaultValue: 'new',
              index: true,
              options: options(ALLOCATION_STAGES),
              admin: { width: '33%' },
            },
            {
              name: 'dueAt',
              type: 'date',
              admin: { width: '33%', date: { pickerAppearance: 'dayAndTime' } },
            },
            {
              name: 'quoteAmount',
              type: 'number',
              min: 0,
              admin: { width: '33%', description: '₹' },
            },
          ],
        },
        { name: 'lostReason', type: 'select', options: options(LOST_REASONS) },
        {
          name: 'notes',
          type: 'array',
          admin: { description: "The partner's notes." },
          fields: [
            { name: 'body', type: 'textarea', required: true, maxLength: 2000 },
            { name: 'at', type: 'date', admin: { date: { pickerAppearance: 'dayAndTime' } } },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'viewedAt', type: 'date', admin: { width: '33%', readOnly: true } },
            { name: 'firstContactAt', type: 'date', admin: { width: '33%', readOnly: true } },
            {
              name: 'contactCount',
              type: 'number',
              defaultValue: 0,
              admin: {
                width: '33%',
                readOnly: true,
                description: 'Call attempts, counted at most once every 15 minutes.',
              },
            },
          ],
        },
        // When the last counted attempt was; drives the 15-minute spacing above.
        { name: 'lastContactAt', type: 'date', admin: { hidden: true } },
      ],
    },
    {
      name: 'badLead',
      type: 'group',
      label: 'Bad-lead report',
      admin: {
        description: 'The partner reported a problem with this lead. Decide it here.',
        condition: (data) => Boolean(data?.badLead?.reportedAt || data?.badLead?.reason),
      },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'reason',
              type: 'select',
              options: options(BAD_LEAD_REASONS),
              admin: { width: '50%' },
            },
            {
              name: 'decision',
              type: 'select',
              index: true,
              options: options(BAD_LEAD_DECISIONS),
              admin: { width: '50%', description: 'Credited returns the lead to their package.' },
            },
          ],
        },
        { name: 'note', type: 'textarea', admin: { description: "The partner's explanation." } },
        {
          name: 'decisionNote',
          type: 'textarea',
          admin: { description: 'Why (shown to the partner).' },
        },
        {
          type: 'row',
          fields: [
            { name: 'reportedAt', type: 'date', admin: { width: '33%', readOnly: true } },
            { name: 'decidedAt', type: 'date', admin: { width: '33%', readOnly: true } },
            {
              name: 'decidedBy',
              type: 'relationship',
              relationTo: 'users',
              admin: { width: '33%', readOnly: true },
            },
          ],
        },
        { name: 'autoDecided', type: 'checkbox', admin: { readOnly: true } },
      ],
    },
    // ── Sidebar ──
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'active',
      index: true,
      options: [
        { label: 'With the partner', value: 'active' },
        { label: 'Taken back', value: 'revoked' },
      ],
      admin: {
        position: 'sidebar',
        description: 'Taken back: the partner loses access; the lead returns to their package.',
      },
    },
    {
      name: 'revokeReason',
      type: 'text',
      admin: {
        position: 'sidebar',
        condition: (d) => d?.status === 'revoked',
        description: 'Shown to the partner.',
      },
    },
    {
      name: 'source',
      type: 'select',
      label: 'How it was given',
      options: options(ALLOCATION_SOURCES),
      admin: { position: 'sidebar', readOnly: true, condition: (data) => Boolean(data?.id) },
    },
    {
      name: 'ruleName',
      type: 'text',
      label: 'Sharing rule',
      admin: {
        position: 'sidebar',
        readOnly: true,
        condition: (data) => Boolean(data?.ruleName),
      },
    },
    {
      name: 'why',
      type: 'textarea',
      label: 'Why this partner',
      admin: { position: 'sidebar', readOnly: true, condition: (data) => Boolean(data?.why) },
    },
    {
      name: 'givenBy',
      type: 'relationship',
      relationTo: 'users',
      label: 'Given by',
      admin: { position: 'sidebar', readOnly: true, condition: (data) => Boolean(data?.givenBy) },
    },
    {
      name: 'deliveredAt',
      type: 'date',
      label: 'Given at',
      index: true,
      admin: {
        position: 'sidebar',
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        condition: (data) => Boolean(data?.id),
      },
    },
    {
      name: 'slot',
      type: 'number',
      label: 'Partner no.',
      min: 1,
      max: 2,
      admin: {
        position: 'sidebar',
        readOnly: true,
        description: '1 = the first partner given this lead, 2 = the second.',
        condition: (data) => Boolean(data?.id),
      },
    },
    {
      name: 'revokedAt',
      type: 'date',
      label: 'Taken back at',
      admin: { position: 'sidebar', readOnly: true, condition: (data) => Boolean(data?.revokedAt) },
    },
    {
      name: 'revokedBy',
      type: 'relationship',
      relationTo: 'users',
      label: 'Taken back by',
      admin: { position: 'sidebar', readOnly: true, condition: (data) => Boolean(data?.revokedBy) },
    },
    { name: 'customerPhone', type: 'text', index: true, admin: { hidden: true } },
  ],
};
