import type { CollectionConfig, FieldAccess } from 'payload';
import { isRole } from '../../access/index.js';
import { hashPassword, MIN_PASSWORD, phoneCore } from '../auth.js';
import { sql } from '@payloadcms/db-postgres';
import { KYC_KINDS, MOVE_KINDS, PARTNER_STATUS, options } from '../constants.js';
import { kickEngine } from '../engine.js';
import { notifyPartner } from '../notify.js';
import { ledger } from '../ledger.js';
import { newReferralCode } from '../referrals.js';
import { StaffError } from '../staff-error.js';

/**
 * Partners: the packers-and-movers businesses that buy our spare leads through the partner
 * app. Not staff users and not website customers: they sign in to the app with phone +
 * password (partner/auth.ts) and only ever reach their own data through /api/partner/v1.
 *
 * Here in the CMS, staff review a partner: their documents (Partner files), then set the
 * status to Verified (only verified partners receive leads), assign a relationship manager,
 * suspend, or reset the password.
 */

const staff = ({ req }: { req: Parameters<FieldAccess>[0]['req'] }) =>
  isRole(req, 'admin', 'handler');
const adminOnly: FieldAccess = ({ req }) => isRole(req, 'admin');
const never: FieldAccess = () => false;
const SECRET_FIELDS = [
  'passwordHash',
  'sessionVersion',
  'failedLogins',
  'lockedUntil',
  'passwordChangedAt',
  // Email verification: set only by the partner typing the code we emailed (email-codes.ts).
  'emailVerifiedAt',
  'emailCodeHash',
  'emailCodePurpose',
  'emailCodeExpiresAt',
  'emailCodeTries',
  'emailCodeSentAt',
];

export const Partners: CollectionConfig = {
  slug: 'partners',
  labels: { singular: 'Partner', plural: 'Partners' },
  admin: {
    group: 'Partners',
    useAsTitle: 'businessName',
    defaultColumns: ['businessName', 'ownerName', 'phone', 'city', 'status', 'createdAt'],
    listSearchableFields: ['businessName', 'ownerName', 'phone', 'email'],
    description:
      'Movers who buy our spare leads through the partner app. Check their documents, then set the status to Verified.',
    hidden: ({ user }) => !['admin', 'handler'].includes(String((user as { role?: string })?.role)),
  },
  access: {
    read: staff,
    create: ({ req }) => isRole(req, 'admin'),
    update: staff,
    delete: ({ req }) => isRole(req, 'admin'),
  },
  hooks: {
    // A partner with history (orders, leads, complaints, tickets) is kept for the record:
    // staff suspend them instead of deleting.
    beforeDelete: [
      async ({ id, req }) => {
        for (const collection of [
          'partner-subscriptions',
          'lead-allocations',
          'partner-complaints',
          'partner-tickets',
        ] as const) {
          const n = await req.payload.count({
            collection,
            where: { partner: { equals: id } } as never,
            overrideAccess: true,
          });
          if (n.totalDocs) {
            throw new StaffError(
              'This partner has orders, leads, complaints or tickets, so it is kept for the record. Set the status to Suspended instead.',
            );
          }
        }
        // No history: remove what only belonged to them (their uploaded files go from disk).
        await req.payload.update({
          collection: 'partners',
          id,
          data: { photo: null } as never,
          overrideAccess: true,
        });
        for (const collection of [
          'partner-notifications',
          'partner-devices',
          'partner-files',
        ] as const) {
          await req.payload.delete({
            collection,
            where: { partner: { equals: id } } as never,
            overrideAccess: true,
          });
        }
        await req.payload.delete({
          collection: 'partner-referrals',
          where: { or: [{ referrer: { equals: id } }, { referred: { equals: id } }] } as never,
          overrideAccess: true,
        });
      },
    ],
    beforeChange: [
      async ({ data, originalDoc, operation, req }) => {
        if (!data) return data;
        // The sign-in fields can only be changed by the sign-in code itself. Anything else
        // sending them (a staff REST call, a stale admin form) keeps the stored values.
        if (!req.context?.partnerAuth) {
          for (const key of SECRET_FIELDS) {
            if (operation === 'create') delete data[key];
            else if (originalDoc) data[key] = originalDoc[key];
          }
        }
        // GST and PAN in one spelling: capitals, no spaces.
        for (const k of ['gstNumber', 'panNumber'] as const) {
          if (typeof data[k] === 'string')
            data[k] = data[k].replace(/[\s-]/g, '').toUpperCase() || null;
        }
        // One spelling of an email: trimmed and lower case. A new address is not verified.
        if (typeof data.email === 'string') data.email = data.email.trim().toLowerCase() || null;
        if (
          operation === 'update' &&
          'email' in data &&
          (data.email ?? null) !==
            (String(originalDoc?.email ?? '')
              .trim()
              .toLowerCase() || null)
        ) {
          // ...and a code sent to the old address can no longer be used.
          data.emailVerifiedAt = null;
          data.emailCodeHash = null;
          data.emailCodeExpiresAt = null;
          data.emailCodeSentAt = null;
        }
        if (operation === 'create' && !data.referralCode) data.referralCode = newReferralCode();
        if (operation === 'update' && originalDoc?.referralCode) {
          data.referralCode = originalDoc.referralCode; // a shared code never changes
        }
        if (typeof data.phone === 'string') {
          const core = phoneCore(data.phone);
          if (!core) throw new StaffError('Phone must be a 10-digit Indian mobile number');
          data.phone = core;
        }
        // Admin password reset: a new password typed into the (unsaved) field below.
        if (typeof data.newPassword === 'string' && data.newPassword.length > 0) {
          if (data.newPassword.length < MIN_PASSWORD) {
            throw new StaffError(`The new password needs at least ${MIN_PASSWORD} characters`);
          }
          data.passwordHash = await hashPassword(data.newPassword);
          data.sessionVersion = Number(originalDoc?.sessionVersion ?? 0) + 1;
          data.failedLogins = 0;
          data.lockedUntil = null;
          data.passwordChangedAt = new Date().toISOString();
        }
        delete data.newPassword;
        if (data.signOutEverywhere) {
          data.sessionVersion = Number(originalDoc?.sessionVersion ?? 0) + 1;
        }
        delete data.signOutEverywhere;
        // Verifying stamps who and when.
        if (
          operation === 'update' &&
          data.status === 'verified' &&
          originalDoc?.status !== 'verified'
        ) {
          data.verifiedAt = new Date().toISOString();
          data.verifiedBy = req.user?.id ?? null;
          data.rejectionReason = null;
        }
        return data;
      },
    ],
    afterChange: [
      ({ doc, previousDoc, operation, req }) => {
        if (operation !== 'update' || !previousDoc || doc.status === previousDoc.status) return doc;
        const payload = req.payload;
        const by = req.user
          ? { id: req.user.id, name: String((req.user as { name?: string }).name ?? '') }
          : null;
        setImmediate(() => {
          void (async () => {
            const messages: Record<string, [string, string]> = {
              verified: [
                'Your account is verified',
                'You can now buy a package and start receiving leads.',
              ],
              rejected: [
                'Your account was not approved',
                String(doc.rejectionReason || 'Please contact support.'),
              ],
              suspended: ['Your account is suspended', 'Please contact your relationship manager.'],
              'under-review': [
                'Documents received',
                'We are checking your documents. This usually takes a day.',
              ],
            };
            if (doc.status === 'verified') {
              // Verifying the partner approves the documents they sent (one step for staff),
              // and they may now take leads that found no partner earlier.
              await (
                payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<unknown> } }
              ).drizzle.execute(sql`
                UPDATE partner_files SET status = 'approved', reviewed_at = now()
                 WHERE partner_id = ${Number(doc.id)} AND status = 'submitted' AND kind IN ${KYC_KINDS}`);
              kickEngine(payload, 'partner-verified');
            }
            const m = messages[doc.status as string];
            if (m)
              await notifyPartner(payload, doc.id, { type: 'account', title: m[0], body: m[1] });
            await ledger(payload, {
              partner: doc.id,
              event: 'partner-status',
              note: `${previousDoc.status} -> ${doc.status}`,
              by,
            });
          })().catch((e) => payload.logger.warn({ err: e }, 'partners: status follow-up failed'));
        });
        return doc;
      },
    ],
  },
  fields: [
    {
      type: 'tabs',
      tabs: [
        {
          label: 'Business',
          fields: [
            {
              type: 'row',
              fields: [
                { name: 'businessName', type: 'text', required: true, admin: { width: '50%' } },
                { name: 'ownerName', type: 'text', required: true, admin: { width: '50%' } },
              ],
            },
            {
              type: 'row',
              fields: [
                {
                  name: 'phone',
                  type: 'text',
                  required: true,
                  unique: true,
                  index: true,
                  admin: { width: '50%' },
                },
                { name: 'email', type: 'email', admin: { width: '50%' } },
              ],
            },
            { name: 'address', type: 'textarea' },
            {
              type: 'row',
              fields: [
                {
                  name: 'city',
                  type: 'relationship',
                  relationTo: 'locations',
                  filterOptions: { type: { equals: 'city' } },
                  admin: { width: '50%', description: 'Where the business is based.' },
                },
                {
                  name: 'yearsInBusiness',
                  type: 'number',
                  min: 0,
                  max: 100,
                  admin: { width: '25%' },
                },
                { name: 'teamSize', type: 'number', min: 0, max: 10000, admin: { width: '25%' } },
              ],
            },
            {
              name: 'serviceCities',
              type: 'relationship',
              relationTo: 'locations',
              hasMany: true,
              filterOptions: { type: { equals: 'city' } },
              label: 'Cities they work in',
              admin: {
                description:
                  'Decides which packages the app shows them. Their leads come from the cities of the packages they buy.',
              },
            },
            {
              name: 'moveKinds',
              type: 'select',
              hasMany: true,
              label: 'Kinds of move',
              options: options(MOVE_KINDS.filter((k) => k.value !== 'other')),
            },
            { name: 'about', type: 'textarea', maxLength: 1000 },
            {
              type: 'row',
              fields: [
                { name: 'gstNumber', type: 'text', label: 'GST number', admin: { width: '34%' } },
                { name: 'panNumber', type: 'text', label: 'PAN number', admin: { width: '33%' } },
                {
                  name: 'aadhaarLast4',
                  type: 'text',
                  label: 'Aadhaar (last 4 digits)',
                  maxLength: 4,
                  validate: (v: unknown) =>
                    !v || /^\d{4}$/.test(String(v)) || 'Only the last 4 digits.',
                  admin: {
                    width: '33%',
                    description: 'We keep only the last 4. The full card is in Documents.',
                  },
                },
              ],
            },
          ],
        },
        {
          label: 'Documents',
          description: 'Setting the partner to Verified approves the documents they sent.',
          fields: [
            {
              name: 'files',
              type: 'join',
              collection: 'partner-files',
              on: 'partner',
              label: 'Documents and photos',
              defaultSort: '-createdAt',
              admin: { defaultColumns: ['filename', 'kind', 'status', 'createdAt'] },
            },
          ],
        },
        {
          label: 'Orders & leads',
          fields: [
            {
              name: 'subscriptions',
              type: 'join',
              collection: 'partner-subscriptions',
              on: 'partner',
              label: 'Orders',
              defaultSort: '-createdAt',
              admin: {
                defaultColumns: [
                  'orderNumber',
                  'packageName',
                  'cities',
                  'moveKinds',
                  'status',
                  'endsAt',
                ],
              },
            },
            {
              name: 'leadsGiven',
              type: 'join',
              collection: 'lead-allocations',
              on: 'partner',
              label: 'Leads given',
              defaultSort: '-deliveredAt',
              admin: { defaultColumns: ['lead', 'stage', 'status', 'deliveredAt'] },
            },
          ],
        },
        {
          label: 'Support',
          fields: [
            {
              name: 'tickets',
              type: 'join',
              collection: 'partner-tickets',
              on: 'partner',
              label: 'Support messages',
              defaultSort: '-updatedAt',
              admin: { defaultColumns: ['subject', 'category', 'status', 'updatedAt'] },
            },
            {
              name: 'complaints',
              type: 'join',
              collection: 'partner-complaints',
              on: 'partner',
              label: 'Customer complaints',
              defaultSort: '-createdAt',
              admin: { defaultColumns: ['summary', 'category', 'status', 'createdAt'] },
            },
            {
              name: 'referralsMade',
              type: 'join',
              collection: 'partner-referrals',
              on: 'referrer',
              label: 'Movers they referred',
              defaultSort: '-createdAt',
              admin: { defaultColumns: ['title', 'status', 'createdAt'] },
            },
          ],
        },
        {
          label: 'History',
          description:
            'Every lead given, taken back or credited, every payment and status change. Cannot be edited.',
          fields: [
            {
              name: 'history',
              type: 'join',
              collection: 'partner-ledger',
              on: 'partner',
              label: 'History',
              defaultSort: '-createdAt',
              admin: { defaultColumns: ['createdAt', 'event', 'note', 'amount', 'byName'] },
            },
          ],
        },
      ],
    },
    // ── Sidebar: status and staff controls ──
    {
      name: 'photo',
      type: 'upload',
      relationTo: 'partner-files',
      label: 'Profile photo',
      filterOptions: { kind: { equals: 'profile-photo' } },
      admin: {
        position: 'sidebar',
        description: 'Set by the partner in the app. Remove it here if it is not suitable.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'pending',
      index: true,
      options: options(PARTNER_STATUS),
      admin: { position: 'sidebar', description: 'Only Verified partners receive leads.' },
    },
    {
      name: 'emailVerifiedAt',
      type: 'date',
      label: 'Email verified',
      admin: {
        position: 'sidebar',
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        description:
          'Set when the partner types the code we emailed. Empty = not verified (they cannot reset their password by email). Changing the email clears it.',
      },
    },
    {
      name: 'rejectionReason',
      type: 'textarea',
      admin: {
        position: 'sidebar',
        condition: (data) => data?.status === 'rejected' || data?.status === 'suspended',
        description: 'Shown to the partner.',
      },
    },
    {
      name: 'relationshipManager',
      type: 'relationship',
      relationTo: 'users',
      filterOptions: { role: { in: ['admin', 'handler', 'sales'] } },
      admin: { position: 'sidebar', description: 'Shown in the app with a Call button.' },
    },
    {
      name: 'relationshipManagerPhone',
      type: 'text',
      admin: { position: 'sidebar', description: 'Number the partner calls their manager on.' },
    },
    {
      name: 'paused',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        position: 'sidebar',
        description:
          'New leads paused (holiday, busy). Partners cannot pause while a package with a daily minimum runs; staff can, here.',
      },
    },
    {
      name: 'dailyLeadCap',
      type: 'number',
      min: 0,
      admin: {
        position: 'sidebar',
        description:
          'Most leads a day the partner wants. Empty = no limit. Never below their packages’ daily minimum.',
      },
    },
    {
      name: 'newPassword',
      type: 'text',
      virtual: true,
      access: { read: never, create: adminOnly, update: adminOnly },
      admin: {
        position: 'sidebar',
        description:
          'Admin: type a new password to reset it. Signs the partner out of the app everywhere.',
      },
    },
    {
      name: 'signOutEverywhere',
      type: 'checkbox',
      virtual: true,
      access: { read: never, create: adminOnly, update: adminOnly },
      admin: { position: 'sidebar', description: 'Sign this partner out of every phone.' },
    },
    {
      name: 'verifiedAt',
      type: 'date',
      admin: { position: 'sidebar', readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'verifiedBy',
      type: 'relationship',
      relationTo: 'users',
      admin: { position: 'sidebar', readOnly: true },
    },
    {
      name: 'referralCode',
      type: 'text',
      unique: true,
      index: true,
      admin: { position: 'sidebar', readOnly: true, description: 'Their Refer a friend code.' },
    },
    {
      name: 'referredBy',
      type: 'relationship',
      relationTo: 'partners',
      admin: {
        position: 'sidebar',
        readOnly: true,
        description: 'Joined with this partner’s code.',
      },
    },
    { name: 'agreementVersion', type: 'text', admin: { position: 'sidebar', readOnly: true } },
    { name: 'agreementAcceptedAt', type: 'date', admin: { position: 'sidebar', readOnly: true } },
    { name: 'lastLoginAt', type: 'date', admin: { position: 'sidebar', readOnly: true } },
    // ── Sign-in secrets: never readable through the API, only changed by the sign-in code
    //    (context.partnerAuth) or the admin reset above; see the beforeChange guard. ──
    { name: 'passwordHash', type: 'text', access: { read: never }, admin: { hidden: true } },
    {
      name: 'sessionVersion',
      type: 'number',
      defaultValue: 0,
      access: { read: never },
      admin: { hidden: true },
    },
    {
      name: 'failedLogins',
      type: 'number',
      defaultValue: 0,
      access: { read: never },
      admin: { hidden: true },
    },
    { name: 'lockedUntil', type: 'date', access: { read: never }, admin: { hidden: true } },
    { name: 'passwordChangedAt', type: 'date', access: { read: never }, admin: { hidden: true } },
    // The code we emailed (verify the address, or reset a password): only its hash.
    { name: 'emailCodeHash', type: 'text', access: { read: never }, admin: { hidden: true } },
    { name: 'emailCodePurpose', type: 'text', access: { read: never }, admin: { hidden: true } },
    { name: 'emailCodeExpiresAt', type: 'date', access: { read: never }, admin: { hidden: true } },
    {
      name: 'emailCodeTries',
      type: 'number',
      defaultValue: 0,
      access: { read: never },
      admin: { hidden: true },
    },
    { name: 'emailCodeSentAt', type: 'date', access: { read: never }, admin: { hidden: true } },
  ],
};
