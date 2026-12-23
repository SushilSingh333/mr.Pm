import type { Access, CollectionConfig } from 'payload';
import { isRole } from '../../access/index.js';
import {
  DEVICE_PLATFORMS,
  NOTIFICATION_TYPES,
  TICKET_CATEGORIES,
  TICKET_STATUS,
  options,
} from '../constants.js';
import { notifyPartner } from '../notify.js';

/**
 * Support, notifications, devices and the ledger for partners.
 */
const staff: Access = ({ req }) => isRole(req, 'admin', 'handler');
const adminOnly: Access = ({ req }) => isRole(req, 'admin');
const nobody: Access = () => false;
const staffNav = ({ user }: { user?: unknown }) =>
  !['admin', 'handler'].includes(String((user as { role?: string })?.role));

/**
 * Partner support tickets: a category, a subject and a conversation. Partners open and
 * reply from the app; staff reply here by adding a message (From: Staff). The partner gets
 * a notification on every staff reply.
 */
export const PartnerTickets: CollectionConfig = {
  slug: 'partner-tickets',
  labels: { singular: 'Partner ticket', plural: 'Partner tickets' },
  admin: {
    group: 'Partners',
    useAsTitle: 'subject',
    defaultColumns: ['subject', 'partner', 'category', 'status', 'assignedTo', 'updatedAt'],
    description: 'Support requests from partners. Reply by adding a message at the bottom.',
    hidden: staffNav,
  },
  access: { read: staff, create: staff, update: staff, delete: adminOnly },
  hooks: {
    beforeChange: [
      ({ data, originalDoc, req }) => {
        if (!data) return data;
        const before = (originalDoc?.messages ?? []) as unknown[];
        const after = (data.messages ?? []) as Record<string, unknown>[];
        // New rows added by staff in the CMS are staff messages, stamped now.
        if (req.user && after.length > before.length) {
          for (const m of after.slice(before.length)) {
            m.from = 'staff';
            m.authorName = String((req.user as { name?: string }).name ?? 'MrMoverPacker');
            m.at = new Date().toISOString();
          }
          if (!originalDoc?.firstResponseAt) data.firstResponseAt = new Date().toISOString();
          if (data.status === 'open') data.status = 'in-progress';
        }
        if (
          data.status &&
          data.status !== originalDoc?.status &&
          (data.status === 'resolved' || data.status === 'closed')
        ) {
          data.resolvedAt = new Date().toISOString();
        }
        return data;
      },
    ],
    afterChange: [
      ({ doc, previousDoc, operation, req }) => {
        if (operation !== 'update' || !req.user) return doc;
        const added = (doc.messages?.length ?? 0) > (previousDoc?.messages?.length ?? 0);
        const statusChanged = doc.status !== previousDoc?.status;
        if (!added && !statusChanged) return doc;
        const partnerId = typeof doc.partner === 'object' ? doc.partner?.id : doc.partner;
        const payload = req.payload;
        setImmediate(() => {
          void notifyPartner(payload, partnerId, {
            type: 'ticket-reply',
            title: added
              ? `Support replied: ${doc.subject}`
              : `Ticket ${doc.status}: ${doc.subject}`,
            body: added
              ? String(doc.messages[doc.messages.length - 1]?.body ?? '').slice(0, 180)
              : '',
            data: { ticketId: doc.id },
          }).catch(() => undefined);
        });
        return doc;
      },
    ],
  },
  fields: [
    { name: 'partner', type: 'relationship', relationTo: 'partners', required: true, index: true },
    {
      type: 'row',
      fields: [
        {
          name: 'category',
          type: 'select',
          required: true,
          options: options(TICKET_CATEGORIES),
          admin: { width: '50%' },
        },
        { name: 'subject', type: 'text', required: true, maxLength: 150, admin: { width: '50%' } },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'relatedSubscription',
          type: 'relationship',
          label: 'Order',
          relationTo: 'partner-subscriptions',
          admin: { width: '50%' },
        },
        {
          name: 'relatedAllocation',
          type: 'relationship',
          label: 'Lead',
          relationTo: 'lead-allocations',
          admin: { width: '50%' },
        },
      ],
    },
    {
      name: 'messages',
      type: 'array',
      admin: {
        description:
          'The conversation, oldest first. To reply: Add Message, type it, Save. The partner gets a notification.',
      },
      fields: [
        { name: 'body', type: 'textarea', required: true, maxLength: 4000 },
        {
          type: 'row',
          fields: [
            {
              name: 'from',
              type: 'select',
              defaultValue: 'staff',
              options: [
                { label: 'Partner', value: 'partner' },
                { label: 'Staff', value: 'staff' },
              ],
              admin: { width: '33%', readOnly: true },
            },
            { name: 'authorName', type: 'text', admin: { width: '33%', readOnly: true } },
            {
              name: 'at',
              type: 'date',
              admin: { width: '33%', readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
            },
          ],
        },
        { name: 'attachment', type: 'relationship', relationTo: 'partner-files' },
      ],
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'open',
      index: true,
      options: options(TICKET_STATUS),
      admin: { position: 'sidebar' },
    },
    {
      name: 'assignedTo',
      type: 'relationship',
      relationTo: 'users',
      filterOptions: { role: { in: ['admin', 'handler', 'sales'] } },
      admin: { position: 'sidebar' },
    },
    {
      name: 'firstResponseAt',
      type: 'date',
      label: 'First replied',
      admin: {
        position: 'sidebar',
        readOnly: true,
        condition: (data) => Boolean(data?.firstResponseAt),
      },
    },
    {
      name: 'resolvedAt',
      type: 'date',
      label: 'Resolved',
      admin: {
        position: 'sidebar',
        readOnly: true,
        condition: (data) => Boolean(data?.resolvedAt),
      },
    },
  ],
};

/** The partner app's bell list. Written by partner/notify.ts; read by the app. */
export const PartnerNotifications: CollectionConfig = {
  slug: 'partner-notifications',
  labels: { singular: 'Partner notification', plural: 'Partner notifications' },
  admin: {
    group: 'Partners',
    useAsTitle: 'title',
    defaultColumns: ['title', 'partner', 'type', 'readAt', 'createdAt'],
    hidden: () => true,
  },
  access: { read: staff, create: nobody, update: nobody, delete: adminOnly },
  fields: [
    { name: 'partner', type: 'relationship', relationTo: 'partners', required: true, index: true },
    {
      name: 'type',
      type: 'select',
      required: true,
      index: true,
      options: options(NOTIFICATION_TYPES),
    },
    { name: 'title', type: 'text', required: true },
    { name: 'body', type: 'textarea' },
    { name: 'data', type: 'json' },
    { name: 'readAt', type: 'date', index: true },
  ],
};

/** Phones the partner app registered for push notifications. */
export const PartnerDevices: CollectionConfig = {
  slug: 'partner-devices',
  labels: { singular: 'Partner device', plural: 'Partner devices' },
  admin: { group: 'Partners', hidden: () => true },
  access: { read: staff, create: nobody, update: nobody, delete: adminOnly },
  fields: [
    { name: 'partner', type: 'relationship', relationTo: 'partners', required: true, index: true },
    { name: 'platform', type: 'select', required: true, options: options(DEVICE_PLATFORMS) },
    { name: 'token', type: 'text', required: true, unique: true, index: true },
    { name: 'deviceName', type: 'text' },
    { name: 'appVersion', type: 'text' },
    { name: 'lastSeenAt', type: 'date' },
  ],
};

/**
 * The partner ledger: one row per thing that touched a partner's money or leads (lead
 * given, taken back, credited; payment approved or rejected; status changes). Append-only:
 * nobody can edit or delete a row, not even an admin, so it is the record to settle any
 * dispute with.
 */
export const PartnerLedger: CollectionConfig = {
  slug: 'partner-ledger',
  labels: { singular: 'Ledger entry', plural: 'Partner ledger' },
  admin: {
    // Not in the menu: opened from a partner's page (Documents / History tabs).
    group: false,
    useAsTitle: 'event',
    defaultColumns: ['createdAt', 'partner', 'event', 'lead', 'amount', 'byName'],
    description: 'Every lead given, taken back or credited, and every payment. Cannot be edited.',
    hidden: staffNav,
  },
  access: { read: staff, create: nobody, update: nobody, delete: nobody },
  fields: [
    { name: 'partner', type: 'relationship', relationTo: 'partners', index: true },
    { name: 'event', type: 'text', label: 'What happened', required: true, index: true },
    { name: 'lead', type: 'relationship', relationTo: 'leads' },
    {
      name: 'allocation',
      type: 'relationship',
      relationTo: 'lead-allocations',
      label: 'Lead given',
    },
    {
      name: 'subscription',
      type: 'relationship',
      relationTo: 'partner-subscriptions',
      label: 'Order',
    },
    { name: 'amount', type: 'number', label: 'Amount (₹)' },
    { name: 'note', type: 'textarea', label: 'Details' },
    { name: 'by', type: 'relationship', relationTo: 'users' },
    { name: 'byName', type: 'text', label: 'By' },
  ],
};
