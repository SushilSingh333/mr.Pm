import type { Access, CollectionConfig } from 'payload';
import { isRole } from '../../access/index.js';
import { MOVE_KINDS, PACKAGE_TIERS, options } from '../constants.js';

/**
 * The price list partners buy from. Keep it short: a few packages per city, three tiers.
 *
 * A package covers some kinds of move in some cities. A partner sees only packages for
 * their own service cities and kinds of move. Prices are whole rupees before GST; the app
 * shows GST and the total. Changing a package never changes an order already placed: each
 * order copies the package at the moment of buying (Partner subscriptions).
 */
const staff: Access = ({ req }) => isRole(req, 'admin', 'handler');

export const LeadPackages: CollectionConfig = {
  slug: 'lead-packages',
  labels: { singular: 'Lead package', plural: 'Lead packages' },
  admin: {
    group: 'Partners',
    useAsTitle: 'name',
    defaultColumns: ['name', 'tier', 'leadCount', 'price', 'validityDays', 'active'],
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
      name: 'moveKinds',
      type: 'select',
      hasMany: true,
      required: true,
      options: options(MOVE_KINDS.filter((k) => k.value !== 'other')),
      admin: { description: 'Kinds of move this package gives leads for.' },
    },
    {
      name: 'cities',
      type: 'relationship',
      relationTo: 'locations',
      hasMany: true,
      required: true,
      filterOptions: { type: { equals: 'city' } },
      admin: { description: 'Cities it is sold in (a lead counts when it starts in one of them).' },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'leadCount',
          type: 'number',
          required: true,
          min: 1,
          max: 10000,
          admin: { width: '25%', description: 'Leads included' },
        },
        {
          name: 'validityDays',
          type: 'number',
          required: true,
          min: 1,
          max: 730,
          defaultValue: 60,
          admin: { width: '25%', description: 'Days to use them' },
        },
        {
          name: 'price',
          type: 'number',
          required: true,
          min: 0,
          admin: { width: '25%', description: '₹, before GST' },
        },
        {
          name: 'gstRate',
          type: 'number',
          required: true,
          min: 0,
          max: 28,
          defaultValue: 18,
          admin: { width: '25%', description: 'GST %' },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'maxPerDay',
          type: 'number',
          min: 1,
          admin: { width: '50%', description: 'Optional: most leads per day from this package' },
        },
        {
          name: 'badLeadAllowancePct',
          type: 'number',
          min: 0,
          max: 100,
          defaultValue: 15,
          admin: { width: '50%', description: 'Most bad-lead credits, as % of the leads' },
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
