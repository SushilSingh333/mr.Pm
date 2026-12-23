import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CollectionConfig } from 'payload';
import { isRole } from '../../access/index.js';
import { FILE_KINDS, FILE_STATUS, options } from '../constants.js';
import { notifyPartner } from '../notify.js';

/**
 * Files partners upload: KYC documents, payment screenshots, support attachments.
 *
 * PRIVATE. Stored on the droplet's own disk (not on public Cloudinary, which serves Media),
 * in PARTNER_FILES_DIR (default: apps/cms/private-uploads/partner-files, git-ignored). The
 * only ways to read one: staff in the CMS, or the partner who uploaded it through
 * GET /api/partner/v1/files/:id. Never a public URL.
 */
const dirname = path.dirname(fileURLToPath(import.meta.url));
export const PARTNER_FILES_DIR =
  process.env.PARTNER_FILES_DIR || path.resolve(dirname, '../../../private-uploads/partner-files');

const staff = ({
  req,
}: {
  req: Parameters<NonNullable<CollectionConfig['access']>['read'] & object>[0]['req'];
}) => isRole(req, 'admin', 'handler');

export const PartnerFiles: CollectionConfig = {
  slug: 'partner-files',
  labels: { singular: 'Partner file', plural: 'Partner files' },
  admin: {
    // Not in the menu: opened from a partner's page (Documents / History tabs).
    group: false,
    useAsTitle: 'filename',
    defaultColumns: ['filename', 'partner', 'kind', 'status', 'createdAt'],
    description:
      'Documents and screenshots partners uploaded. Approve or reject each KYC document.',
    hidden: ({ user }) => !['admin', 'handler'].includes(String((user as { role?: string })?.role)),
  },
  access: { read: staff, create: staff, update: staff, delete: ({ req }) => isRole(req, 'admin') },
  upload: {
    staticDir: PARTNER_FILES_DIR,
    mimeTypes: [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/heic',
      'image/heif',
      'application/pdf',
    ],
    // No resized copies: these are documents, not pictures for a page.
    disableLocalStorage: false,
  },
  hooks: {
    beforeChange: [
      ({ data, originalDoc, operation, req }) => {
        if (operation === 'update' && data && data.status && data.status !== originalDoc?.status) {
          data.reviewedAt = new Date().toISOString();
          data.reviewedBy = req.user?.id ?? null;
        }
        return data;
      },
    ],
    afterChange: [
      ({ doc, previousDoc, operation, req }) => {
        if (operation !== 'update' || doc.status === previousDoc?.status) return doc;
        if (doc.status !== 'approved' && doc.status !== 'rejected') return doc;
        const label = FILE_KINDS.find((k) => k.value === doc.kind)?.label ?? 'document';
        const partnerId = typeof doc.partner === 'object' ? doc.partner?.id : doc.partner;
        if (!partnerId) return doc;
        const payload = req.payload;
        setImmediate(() => {
          void notifyPartner(payload, partnerId, {
            type: 'documents',
            title: doc.status === 'approved' ? `${label} approved` : `${label} needs another look`,
            body:
              doc.status === 'approved'
                ? 'Thank you, this document is checked.'
                : String(doc.reviewNote || 'Please upload it again, clearly readable.'),
          }).catch(() => undefined);
        });
        return doc;
      },
    ],
  },
  fields: [
    { name: 'partner', type: 'relationship', relationTo: 'partners', required: true, index: true },
    { name: 'kind', type: 'select', required: true, index: true, options: options(FILE_KINDS) },
    {
      name: 'status',
      type: 'select',
      defaultValue: 'submitted',
      index: true,
      options: options(FILE_STATUS),
      admin: { description: 'For KYC documents: approve or reject after checking.' },
    },
    {
      name: 'reviewNote',
      type: 'textarea',
      admin: { description: 'Shown to the partner when rejected.' },
    },
    { name: 'reviewedBy', type: 'relationship', relationTo: 'users', admin: { readOnly: true } },
    { name: 'reviewedAt', type: 'date', admin: { readOnly: true } },
  ],
};
