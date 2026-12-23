import type { Access, CollectionConfig } from 'payload';
import { isRole } from '../../access/index.js';
import {
  COMPLAINT_CATEGORIES,
  COMPLAINT_CLOSED,
  COMPLAINT_SOURCES,
  COMPLAINT_STATUS,
  LEAD_REQUEST_STATUS,
  MOVE_KINDS,
  REFERRAL_STATUS,
  options,
} from '../constants.js';
import { ledger } from '../ledger.js';
import { notifyPartner } from '../notify.js';
import { StaffError } from '../staff-error.js';

/**
 * Looking after partners: customer complaints about a partner, the partner's feedback on
 * the app, and referrals (Refer a friend). All three are worked from the CMS; partners see
 * their side in the app through /api/partner/v1 (api/care.ts).
 */
const staff: Access = ({ req }) => isRole(req, 'admin', 'handler');
const adminOnly: Access = ({ req }) => isRole(req, 'admin');
const nobody: Access = () => false;
const staffNav = ({ user }: { user?: unknown }) =>
  !['admin', 'handler'].includes(String((user as { role?: string })?.role));
const idOf = (v: unknown): string | null =>
  v == null || v === ''
    ? null
    : typeof v === 'object'
      ? String((v as { id?: unknown }).id ?? '') || null
      : String(v);
const who = (user: unknown) =>
  user
    ? { id: (user as { id: number }).id, name: String((user as { name?: string }).name ?? '') }
    : null;

/**
 * A customer complained about a partner (by phone, the website, WhatsApp...). Staff log it
 * here; the partner is told at once and answers in the app; staff read the answer and close
 * it as Resolved or Not upheld, with an outcome the partner sees.
 */
export const PartnerComplaints: CollectionConfig = {
  slug: 'partner-complaints',
  labels: { singular: 'Customer complaint', plural: 'Customer complaints' },
  admin: {
    group: 'Partners',
    useAsTitle: 'summary',
    defaultColumns: ['summary', 'partner', 'category', 'status', 'replyBy', 'createdAt'],
    listSearchableFields: ['summary', 'customerName', 'customerPhone'],
    description:
      'A customer complained about a partner? Create it here: the partner is told in the app and replies. Read the reply under "Replies", then set the status to Resolved or Not upheld and write the outcome.',
    hidden: staffNav,
  },
  access: { read: staff, create: staff, update: staff, delete: adminOnly },
  hooks: {
    beforeChange: [
      async ({ data, originalDoc, operation, req }) => {
        if (!data) return data;
        const partner = idOf(data.partner ?? originalDoc?.partner);
        const allocation = idOf(data.allocation ?? originalDoc?.allocation);
        // The lead must be one this partner received; its customer fills the blanks.
        if (allocation && allocation !== idOf(originalDoc?.allocation)) {
          const a = (await req.payload
            .findByID({
              collection: 'lead-allocations',
              id: allocation,
              depth: 1,
              overrideAccess: true,
            })
            .catch(() => null)) as Record<string, unknown> | null;
          if (!a || idOf(a.partner) !== partner) {
            throw new StaffError(
              'That lead was not given to this partner. Pick one of their leads.',
            );
          }
          const lead = (a.lead ?? {}) as { name?: string; phone?: string };
          if (!data.customerName) data.customerName = lead.name ?? null;
          if (!data.customerPhone) data.customerPhone = lead.phone ?? null;
        }
        if (operation === 'create') {
          data.status = 'open';
          if (!data.replyBy) data.replyBy = new Date(Date.now() + 48 * 3600000).toISOString();
        }
        // New reply rows added here by staff are staff messages, stamped now.
        const before = (originalDoc?.messages ?? []) as unknown[];
        const after = (data.messages ?? []) as Record<string, unknown>[];
        if (req.user && after.length > before.length) {
          for (const m of after.slice(before.length)) {
            m.from = 'staff';
            m.authorName = String((req.user as { name?: string }).name ?? 'MrMoverPacker');
            m.at = new Date().toISOString();
          }
          // Asking the partner something hands it back to them.
          if (data.status === 'partner-replied' && originalDoc?.status === 'partner-replied') {
            data.status = 'open';
          }
        }
        const closing =
          COMPLAINT_CLOSED.includes(String(data.status)) &&
          !COMPLAINT_CLOSED.includes(String(originalDoc?.status));
        if (closing) {
          if (!String(data.resolution ?? originalDoc?.resolution ?? '').trim()) {
            throw new StaffError('Write the outcome in "Outcome": the partner will see it.');
          }
          data.resolvedAt = new Date().toISOString();
          data.resolvedBy = req.user?.id ?? null;
        }
        if (
          operation === 'update' &&
          data.status &&
          !COMPLAINT_CLOSED.includes(String(data.status)) &&
          COMPLAINT_CLOSED.includes(String(originalDoc?.status))
        ) {
          data.resolvedAt = null;
          data.resolvedBy = null;
        }
        return data;
      },
    ],
    afterChange: [
      ({ doc, previousDoc, operation, req }) => {
        const payload = req.payload;
        const partnerId = idOf(doc.partner);
        const by = who(req.user);
        const created = operation === 'create';
        const added =
          operation === 'update' &&
          Boolean(req.user) &&
          (doc.messages?.length ?? 0) > (previousDoc?.messages?.length ?? 0);
        const closed =
          operation === 'update' &&
          COMPLAINT_CLOSED.includes(String(doc.status)) &&
          !COMPLAINT_CLOSED.includes(String(previousDoc?.status));
        if (!created && !added && !closed) return doc;
        setImmediate(() => {
          void (async () => {
            if (created) {
              await notifyPartner(payload, partnerId, {
                type: 'complaint',
                title: `Customer complaint: ${doc.summary}`,
                body: 'Please read it and reply in the app.',
                data: { complaintId: doc.id },
              });
              await ledger(payload, {
                partner: partnerId,
                allocation: idOf(doc.allocation),
                event: 'complaint-opened',
                note: doc.summary,
                by,
              });
            } else if (closed) {
              await notifyPartner(payload, partnerId, {
                type: 'complaint-update',
                title:
                  doc.status === 'resolved'
                    ? `Complaint resolved: ${doc.summary}`
                    : `Complaint not upheld: ${doc.summary}`,
                body: String(doc.resolution ?? '').slice(0, 180),
                data: { complaintId: doc.id },
              });
              await ledger(payload, {
                partner: partnerId,
                allocation: idOf(doc.allocation),
                event: `complaint-${doc.status}`,
                note: String(doc.resolution ?? ''),
                by,
              });
            } else {
              await notifyPartner(payload, partnerId, {
                type: 'complaint-update',
                title: `Message about a complaint: ${doc.summary}`,
                body: String(doc.messages[doc.messages.length - 1]?.body ?? '').slice(0, 180),
                data: { complaintId: doc.id },
              });
            }
          })().catch((e) =>
            payload.logger.warn({ err: e }, 'partner-complaints: follow-up failed'),
          );
        });
        return doc;
      },
    ],
  },
  fields: [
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
          name: 'allocation',
          type: 'relationship',
          relationTo: 'lead-allocations',
          label: 'Which of their leads',
          filterOptions: ({ siblingData }) => {
            const p = idOf((siblingData as { partner?: unknown })?.partner);
            return p ? { partner: { equals: p } } : false;
          },
          admin: {
            width: '50%',
            description: 'Optional. Pick the partner first; fills in the customer.',
          },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'customerName', type: 'text', label: 'Customer name', admin: { width: '50%' } },
        {
          name: 'customerPhone',
          type: 'text',
          label: 'Customer phone',
          admin: { width: '50%', description: 'For our team only.' },
        },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'category',
          type: 'select',
          required: true,
          options: options(COMPLAINT_CATEGORIES),
          admin: { width: '50%' },
        },
        {
          name: 'source',
          type: 'select',
          defaultValue: 'phone',
          options: options(COMPLAINT_SOURCES),
          label: 'How the customer told us',
          admin: { width: '50%' },
        },
      ],
    },
    {
      name: 'summary',
      type: 'text',
      required: true,
      maxLength: 150,
      label: 'Complaint in one line',
      admin: { description: 'The partner sees this as the title.' },
    },
    {
      name: 'details',
      type: 'textarea',
      required: true,
      maxLength: 4000,
      label: 'What the customer said',
      admin: { description: 'Shown to the partner.' },
    },
    {
      name: 'messages',
      type: 'array',
      label: 'Replies',
      labels: { singular: 'Reply', plural: 'Replies' },
      admin: {
        // After saving: the partner answers in the app.
        condition: (data) => Boolean(data?.id),
        description:
          'The partner’s replies appear here. Add a row to ask them something or tell them more (they get a notification).',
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
        {
          name: 'attachment',
          type: 'upload',
          relationTo: 'partner-files',
          admin: { readOnly: true, description: 'Photo the partner sent.' },
        },
      ],
    },
    {
      name: 'resolution',
      type: 'textarea',
      label: 'Outcome',
      maxLength: 2000,
      admin: {
        condition: (data) => Boolean(data?.id),
        description:
          'What was decided (refund agreed, customer satisfied, not the partner’s fault...). Needed to close; shown to the partner.',
      },
    },
    {
      name: 'internalNote',
      type: 'textarea',
      label: 'Note for our team',
      admin: { description: 'For our team only. Never shown to the partner.' },
    },
    // ── Sidebar ──
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'open',
      index: true,
      options: options(COMPLAINT_STATUS),
      admin: {
        position: 'sidebar',
        description: 'Close as Resolved or Not upheld once you have the partner’s side.',
      },
    },
    {
      name: 'replyBy',
      type: 'date',
      label: 'Partner replies by',
      admin: {
        position: 'sidebar',
        date: { pickerAppearance: 'dayAndTime' },
        description: 'The partner sees this deadline. 48 hours unless you change it.',
      },
    },
    {
      name: 'assignedTo',
      type: 'relationship',
      relationTo: 'users',
      filterOptions: { role: { in: ['admin', 'handler', 'sales'] } },
      label: 'Followed up by',
      admin: { position: 'sidebar', description: 'Who on our team follows it up.' },
    },
    {
      name: 'partnerRepliedAt',
      type: 'date',
      label: 'Partner replied',
      admin: {
        position: 'sidebar',
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        condition: (data) => Boolean(data?.partnerRepliedAt),
      },
    },
    {
      name: 'resolvedAt',
      type: 'date',
      label: 'Closed',
      admin: {
        position: 'sidebar',
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        condition: (data) => Boolean(data?.resolvedAt),
      },
    },
    {
      name: 'resolvedBy',
      type: 'relationship',
      relationTo: 'users',
      label: 'Closed by',
      admin: {
        position: 'sidebar',
        readOnly: true,
        condition: (data) => Boolean(data?.resolvedBy),
      },
    },
  ],
};

/** What partners think of the app: stars, the CMS-set questions, and a comment. */
export const PartnerFeedback: CollectionConfig = {
  slug: 'partner-feedback',
  labels: { singular: 'App feedback', plural: 'App feedback' },
  admin: {
    group: 'Partners',
    useAsTitle: 'title',
    defaultColumns: ['title', 'partner', 'rating', 'reviewed', 'createdAt'],
    description:
      'Sent by partners from the app. Tick "Reviewed" once read. The questions are set in Partner marketplace → App feedback.',
    hidden: staffNav,
  },
  access: { read: staff, create: nobody, update: staff, delete: adminOnly },
  fields: [
    // The page heading already shows it; kept for the list and search.
    { name: 'title', type: 'text', admin: { readOnly: true, condition: () => false } },
    {
      type: 'row',
      fields: [
        {
          name: 'partner',
          type: 'relationship',
          relationTo: 'partners',
          index: true,
          admin: { width: '50%', readOnly: true },
        },
        {
          name: 'rating',
          type: 'number',
          min: 1,
          max: 5,
          label: 'Stars (1 to 5)',
          admin: { width: '50%', readOnly: true },
        },
      ],
    },
    {
      name: 'answers',
      type: 'array',
      admin: { readOnly: true },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'question', type: 'text', admin: { width: '70%' } },
            { name: 'answer', type: 'text', admin: { width: '30%' } },
          ],
        },
      ],
    },
    { name: 'comment', type: 'textarea', admin: { readOnly: true } },
    {
      name: 'reviewed',
      type: 'checkbox',
      defaultValue: false,
      index: true,
      admin: { position: 'sidebar' },
    },
    {
      name: 'staffNote',
      type: 'textarea',
      admin: {
        position: 'sidebar',
        description: 'What we did about it (not shown to the partner).',
      },
    },
    { name: 'appVersion', type: 'text', admin: { position: 'sidebar', readOnly: true } },
    { name: 'platform', type: 'text', admin: { position: 'sidebar', readOnly: true } },
  ],
};

/**
 * A mover who signed up with another partner's referral code. Rewarded automatically
 * (partner/referrals.ts) when the new mover's first package payment is approved; staff can
 * stop a reward for a suspicious sign-up by setting "Not rewarded" before that.
 */
export const PartnerReferrals: CollectionConfig = {
  slug: 'partner-referrals',
  labels: { singular: 'Referral', plural: 'Referrals' },
  admin: {
    group: 'Partners',
    useAsTitle: 'title',
    defaultColumns: ['title', 'status', 'rewardLeads', 'createdAt'],
    description:
      'Movers who joined with another partner’s code. The reward is added automatically when the new mover’s first package payment is approved. Looks fake? Set "Not rewarded" before then.',
    hidden: staffNav,
  },
  access: { read: staff, create: nobody, update: staff, delete: adminOnly },
  hooks: {
    beforeChange: [
      ({ data, originalDoc, operation, req }) => {
        if (!data || operation !== 'update' || req.context?.referralSystem) return data;
        const before = String(originalDoc?.status);
        const after = String(data.status ?? before);
        if (after === before) return data;
        if (before === 'rewarded') {
          throw new StaffError(
            'Already rewarded. To take the leads back, lower "Extra leads" on that package.',
          );
        }
        // Staff only stop a reward, or undo that; rewards themselves are automatic.
        if (after === 'rejected' || (before === 'rejected' && after === 'joined')) return data;
        throw new StaffError('Rewards are given automatically. You can only set "Not rewarded".');
      },
    ],
  },
  fields: [
    // The page heading already shows it; kept for the list and search.
    { name: 'title', type: 'text', admin: { readOnly: true, condition: () => false } },
    {
      type: 'row',
      fields: [
        {
          name: 'referrer',
          type: 'relationship',
          relationTo: 'partners',
          index: true,
          label: 'Referred by',
          admin: { width: '50%', readOnly: true },
        },
        {
          name: 'referred',
          type: 'relationship',
          relationTo: 'partners',
          unique: true,
          label: 'New mover',
          admin: { width: '50%', readOnly: true },
        },
      ],
    },
    { name: 'code', type: 'text', admin: { readOnly: true } },
    {
      name: 'rejectReason',
      type: 'textarea',
      label: 'Why not rewarded',
      admin: {
        condition: (d) => d?.status === 'rejected',
        description: 'For our team only.',
      },
    },
    // ── Sidebar ──
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'joined',
      index: true,
      options: options(REFERRAL_STATUS),
      admin: { position: 'sidebar' },
    },
    {
      name: 'rewardLeads',
      type: 'number',
      label: 'Free leads earned',
      admin: { position: 'sidebar', readOnly: true },
    },
    {
      name: 'rewardSubscription',
      type: 'relationship',
      relationTo: 'partner-subscriptions',
      label: 'Added to package',
      admin: { position: 'sidebar', readOnly: true },
    },
    {
      name: 'welcomeLeads',
      type: 'number',
      label: 'Welcome leads for the new mover',
      admin: { position: 'sidebar', readOnly: true },
    },
    {
      name: 'qualifiedAt',
      type: 'date',
      label: 'Qualified',
      admin: {
        position: 'sidebar',
        readOnly: true,
        condition: (data) => Boolean(data?.qualifiedAt),
      },
    },
    {
      name: 'rewardedAt',
      type: 'date',
      label: 'Rewarded',
      admin: {
        position: 'sidebar',
        readOnly: true,
        condition: (data) => Boolean(data?.rewardedAt),
      },
    },
  ],
};

/**
 * A partner asking for (more) leads in some cities, from "Ask for more leads" in the app.
 * Shown on the Partner desk ("Where partners want leads") and as a to-do until handled.
 */
export const PartnerLeadRequests: CollectionConfig = {
  slug: 'partner-lead-requests',
  labels: { singular: 'Lead request', plural: 'Lead requests' },
  admin: {
    group: 'Partners',
    useAsTitle: 'title',
    defaultColumns: ['title', 'partner', 'leadsPerWeek', 'status', 'createdAt'],
    description:
      'Partners asking for more leads in some cities. Call them back (a bigger package, or keep fewer leads for us in that city: Partner marketplace → Selling), then set the status. Your reply is shown in their app.',
    hidden: staffNav,
  },
  access: { read: staff, create: nobody, update: staff, delete: adminOnly },
  hooks: {
    afterChange: [
      ({ doc, previousDoc, operation, req }) => {
        if (operation !== 'update' || !req.user) return doc;
        const changed =
          doc.status !== previousDoc?.status || (doc.reply ?? '') !== (previousDoc?.reply ?? '');
        if (!changed) return doc;
        const payload = req.payload;
        setImmediate(() => {
          void notifyPartner(payload, idOf(doc.partner), {
            type: 'lead-request',
            title: 'Update on your lead request',
            body: String(doc.reply || label(LEAD_REQUEST_STATUS, doc.status)).slice(0, 180),
            data: { leadRequestId: doc.id },
          }).catch(() => undefined);
        });
        return doc;
      },
    ],
  },
  fields: [
    // The page heading already shows it; kept for the list and search.
    { name: 'title', type: 'text', admin: { readOnly: true, condition: () => false } },
    {
      type: 'row',
      fields: [
        {
          name: 'partner',
          type: 'relationship',
          relationTo: 'partners',
          index: true,
          admin: { width: '50%', readOnly: true },
        },
        {
          name: 'leadsPerWeek',
          type: 'number',
          label: 'Leads a week they want',
          admin: { width: '50%', readOnly: true },
        },
      ],
    },
    {
      name: 'cities',
      type: 'relationship',
      relationTo: 'locations',
      hasMany: true,
      admin: { readOnly: true },
    },
    {
      name: 'moveKinds',
      type: 'select',
      label: 'Kinds of move',
      hasMany: true,
      options: options(MOVE_KINDS.filter((k) => k.value !== 'other')),
      admin: { readOnly: true },
    },
    { name: 'note', type: 'textarea', label: 'Their message', admin: { readOnly: true } },
    {
      name: 'reply',
      type: 'textarea',
      label: 'Reply to the partner',
      maxLength: 1000,
      admin: { description: 'Shown in their app (they get a notification when you save).' },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'new',
      index: true,
      options: options(LEAD_REQUEST_STATUS),
      admin: { position: 'sidebar' },
    },
    {
      name: 'staffNote',
      type: 'textarea',
      label: 'Note for our team',
      admin: { position: 'sidebar', description: 'Not shown to the partner.' },
    },
  ],
};

const label = (list: readonly { value: string; label: string }[], v: unknown) =>
  list.find((x) => x.value === v)?.label ?? String(v ?? '');
