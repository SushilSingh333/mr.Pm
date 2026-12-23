import type { Access, CollectionConfig } from 'payload';
import { isRole } from '../../access/index.js';
import { MOVE_KINDS, PACKAGE_TIERS, options } from '../constants.js';

/**
 * The price list partners buy from: e.g. 60 leads for ₹6,000, 130 for ₹11,000.
 *
 * The partner PICKS their cities and kinds of move when buying (several of each), from the
 * choices set here (empty = any). The order keeps what they picked, and their leads come
 * from exactly those. The price is whole rupees, before GST or including it ("Price includes
 * GST"); the app shows GST and the total. Changing a package never changes an order already
 * placed: each order copies the package at the moment of buying (Partner orders).
 */
const staff: Access = ({ req }) => isRole(req, 'admin', 'handler');

export const LeadPackages: CollectionConfig = {
  slug: 'lead-packages',
  labels: { singular: 'Lead package', plural: 'Lead packages' },
  admin: {
    group: 'Partners',
    useAsTitle: 'name',
    defaultColumns: ['name', 'leadCount', 'price', 'validityDays', 'sortOrder', 'active'],
    description: 'The packages partners can buy in the app.',
    hidden: ({ user }) => !['admin', 'handler'].includes(String((user as { role?: string })?.role)),
  },
  access: {
    read: staff,
    create: ({ req }) => isRole(req, 'admin'),
    update: ({ req }) => isRole(req, 'admin'),
    delete: ({ req }) => isRole(req, 'admin'),
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'name', type: 'text', required: true, admin: { width: '60%' } },
        {
          name: 'tier',
          type: 'select',
          required: true,
          defaultValue: 'standard',
          options: options(PACKAGE_TIERS),
          admin: { width: '40%' },
        },
      ],
    },
    { name: 'description', type: 'textarea', maxLength: 500 },
    {
      type: 'collapsible',
      label: 'What the partner picks when buying',
      admin: {
        description:
          'The partner chooses their cities and kinds of move (several of each) when they buy. Leave a list empty to let them pick from all.',
      },
      fields: [
        {
          name: 'cities',
          type: 'relationship',
          relationTo: 'locations',
          hasMany: true,
          label: 'Cities they can pick from',
          filterOptions: { type: { equals: 'city' } },
          admin: {
            allowCreate: false,
            description:
              'Empty = any city. A lead counts when its pickup is in one of the cities they pick.',
          },
        },
        {
          type: 'row',
          fields: [
            {
              name: 'maxCities',
              type: 'number',
              min: 1,
              max: 50,
              label: 'Most cities they can pick',
              admin: { width: '50%', description: 'Empty = no limit.' },
            },
            {
              name: 'moveKinds',
              type: 'select',
              hasMany: true,
              label: 'Kinds of move they can pick from',
              options: options(MOVE_KINDS.filter((k) => k.value !== 'other')),
              admin: { width: '50%', description: 'Empty = any kind.' },
            },
          ],
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'leadCount',
          label: 'Leads',
          type: 'number',
          required: true,
          min: 1,
          max: 10000,
          admin: { width: '25%', description: 'Leads in the package.' },
        },
        {
          name: 'validityDays',
          label: 'Valid for (days)',
          type: 'number',
          required: true,
          min: 1,
          max: 730,
          defaultValue: 60,
          admin: { width: '25%', description: 'Unused leads lapse after this.' },
        },
        {
          name: 'price',
          label: 'Price (₹)',
          type: 'number',
          required: true,
          min: 0,
          admin: { width: '25%', description: 'Whole rupees. GST: see below.' },
        },
        {
          name: 'gstRate',
          label: 'GST %',
          type: 'number',
          required: true,
          min: 0,
          max: 28,
          defaultValue: 18,
          admin: { width: '25%' },
        },
      ],
    },
    {
      name: 'priceIncludesGst',
      type: 'checkbox',
      defaultValue: false,
      label: 'The price above already includes GST',
      admin: {
        description:
          'Usually leave this UNticked: GST is added on top (₹6,000 + 18% = ₹7,080 to pay). Tick only if the price you typed is the final amount with GST inside it. Partners always see the total with GST.',
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'maxPerDay',
          label: 'Max leads a day',
          type: 'number',
          min: 1,
          admin: { width: '33%', description: 'Optional: most leads a day from this package.' },
        },
        {
          name: 'dailyLeadMin',
          type: 'number',
          min: 1,
          label: 'Minimum leads a day',
          validate: (value: unknown, { siblingData }: { siblingData: Record<string, unknown> }) => {
            const min = Number(value) || 0;
            const max = Number(siblingData?.maxPerDay) || 0;
            return !min || !max || min <= max || 'Cannot be more than "Max leads a day".';
          },
          admin: {
            width: '33%',
            description:
              'At least this many a day while it runs. The partner cannot pause or set a lower daily limit. Empty = none.',
          },
        },
        {
          name: 'badLeadAllowancePct',
          label: 'Bad leads we credit (%)',
          type: 'number',
          min: 0,
          max: 100,
          defaultValue: 15,
          admin: { width: '33%', description: 'Most bad-lead credits, as % of the leads.' },
        },
      ],
    },
    {
      name: 'highlights',
      type: 'array',
      maxRows: 6,
      admin: { description: 'Short points shown on the package card.' },
      fields: [{ name: 'text', type: 'text', required: true, maxLength: 80 }],
    },
    {
      name: 'active',
      type: 'checkbox',
      defaultValue: true,
      index: true,
      admin: { position: 'sidebar', description: 'Only active packages are shown in the app.' },
    },
    {
      name: 'sortOrder',
      type: 'number',
      defaultValue: 0,
      admin: { position: 'sidebar', description: 'Lower shows first.' },
    },
  ],
};
