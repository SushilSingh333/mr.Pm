import fs from 'node:fs/promises';
import path from 'node:path';
import { sql } from '@payloadcms/db-postgres';
import type { Endpoint, PayloadRequest } from 'payload';
import {
  hashPassword,
  MAX_PASSWORD,
  MIN_PASSWORD,
  PARTNER_LOCK_MINUTES,
  PARTNER_MAX_FAILED,
  phoneCore,
  rateLimited,
  signPartnerToken,
  verifyPassword,
  type PartnerDoc,
} from '../auth.js';
import {
  AGREEMENT_VERSION,
  FILE_KINDS,
  MOVE_KINDS,
  REQUIRED_KYC,
  type FileKind,
} from '../constants.js';
import { PARTNER_FILES_DIR } from '../collections/PartnerFiles.js';
import { dailyMinimums } from '../engine.js';
import { recordReferral, referrerFor } from '../referrals.js';
import {
  BASE,
  body,
  cityRef,
  fail,
  idOf,
  iso,
  ok,
  param,
  publicRoute,
  withPartner,
} from './http.js';
import { adminUrl, alertStaff } from '../staff-alerts.js';

/**
 * Partner account: sign up, sign in, sign out, password, profile and documents.
 */

const KINDS = new Set<string>(MOVE_KINDS.filter((k) => k.value !== 'other').map((k) => k.value));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const db = (req: PayloadRequest) =>
  (
    req.payload.db as unknown as {
      drizzle: { execute: (q: unknown) => Promise<{ rows?: Record<string, unknown>[] }> };
    }
  ).drizzle;

/** Required KYC documents and the partner's latest upload for each kind. */
async function documentState(req: PayloadRequest, partnerId: number) {
  const files = (
    await req.payload.find({
      collection: 'partner-files',
      where: { partner: { equals: partnerId } } as never,
      sort: '-createdAt',
      depth: 0,
      limit: 200,
      pagination: false,
      overrideAccess: true,
    })
  ).docs as unknown as Record<string, unknown>[];
  const kyc = FILE_KINDS.filter((k) => k.kyc).map((k) => {
    const latest = files.find((f) => f.kind === k.value);
    return {
      kind: k.value,
      label: k.label,
      required: k.required,
      status: latest ? String(latest.status) : 'missing',
      reviewNote: latest?.reviewNote ? String(latest.reviewNote) : null,
      fileId: latest ? Number(latest.id) : null,
      uploadedAt: iso(latest?.createdAt),
    };
  });
  return { files, kyc };
}

/** The profile the app shows, with what is still missing. */
export async function partnerOut(req: PayloadRequest, p: PartnerDoc) {
  const minimum = (await dailyMinimums(req.payload, [p.id])).get(Number(p.id)) ?? 0;
  const { kyc } = await documentState(req, p.id);
  const checks: [string, boolean][] = [
    ['Business name', Boolean(p.businessName)],
    ['Owner name', Boolean(p.ownerName)],
    ['Email', Boolean(p.email)],
    ['Address', Boolean(p.address)],
    ['City', Boolean(idOf(p.city))],
    ['Service cities', ((p.serviceCities as unknown[]) ?? []).length > 0],
    ['Kinds of move', ((p.moveKinds as unknown[]) ?? []).length > 0],
    ...REQUIRED_KYC.map(
      (k) =>
        [
          FILE_KINDS.find((f) => f.value === k)!.label,
          kyc.some((d) => d.kind === k && d.status !== 'missing' && d.status !== 'rejected'),
        ] as [string, boolean],
    ),
  ];
  const done = checks.filter(([, v]) => v).length;
  const rmId = idOf(p.relationshipManager);
  let rm: { name: string; phone: string | null; email: string | null } | null = null;
  if (rmId) {
    const u = (await req.payload
      .findByID({ collection: 'users', id: rmId, depth: 0, overrideAccess: true })
      .catch(() => null)) as { name?: string; email?: string } | null;
    if (u)
      rm = {
        name: String(u.name ?? ''),
        phone: (p.relationshipManagerPhone as string) || null,
        email: u.email ?? null,
      };
  }
  return {
    id: p.id,
    businessName: p.businessName,
    ownerName: p.ownerName,
    phone: p.phone,
    email: (p.email as string) ?? null,
    address: (p.address as string) ?? null,
    city: await cityRef(req, p.city),
    serviceCities: await Promise.all(
      ((p.serviceCities as unknown[]) ?? []).map((c) => cityRef(req, c)),
    ),
    moveKinds: (p.moveKinds as string[]) ?? [],
    about: (p.about as string) ?? null,
    yearsInBusiness: (p.yearsInBusiness as number) ?? null,
    teamSize: (p.teamSize as number) ?? null,
    gstNumber: (p.gstNumber as string) ?? null,
    panNumber: (p.panNumber as string) ?? null,
    status: p.status,
    statusMessage: (p.rejectionReason as string) ?? null,
    paused: Boolean(p.paused),
    dailyLeadCap: (p.dailyLeadCap as number) ?? null,
    // What their running packages promise a day; while above 0 they cannot pause or set
    // their daily limit below it.
    dailyLeadMin: minimum,
    canPause: minimum === 0,
    relationshipManager: rm,
    profileCompletion: {
      percent: Math.round((done / checks.length) * 100),
      missing: checks.filter(([, v]) => !v).map(([k]) => k),
    },
    photo: idOf(p.photo) ? { fileId: Number(idOf(p.photo)) } : null,
    createdAt: iso(p.createdAt),
  };
}

function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD)
    return `At least ${MIN_PASSWORD} characters.`;
  if (pw.length > MAX_PASSWORD) return `At most ${MAX_PASSWORD} characters.`;
  return null;
}

const signup: Endpoint = {
  path: `${BASE}/auth/signup`,
  method: 'post',
  handler: publicRoute('signup', 10, 60 * 60_000, async (req) => {
    const b = await body(req);
    const fields: Record<string, string> = {};
    const businessName = String(b.businessName ?? '').trim();
    const ownerName = String(b.ownerName ?? '').trim();
    const phone = phoneCore(String(b.phone ?? ''));
    const email = String(b.email ?? '').trim();
    if (businessName.length < 2) fields.businessName = 'Enter your business name.';
    if (ownerName.length < 2) fields.ownerName = 'Enter the owner name.';
    if (!phone) fields.phone = 'Enter a 10-digit mobile number.';
    if (email && !EMAIL.test(email)) fields.email = 'Enter a valid email.';
    const pwProblem = passwordProblem(b.password);
    if (pwProblem) fields.password = pwProblem;
    if (b.acceptAgreement !== true) fields.acceptAgreement = 'Please accept the partner agreement.';
    // Optional: the code of the partner who told them about us.
    const referrer = b.referralCode ? await referrerFor(req.payload, b.referralCode) : null;
    if (b.referralCode && !referrer) {
      fields.referralCode = 'This referral code is not valid. Check it, or leave it empty.';
    }
    if (Object.keys(fields).length)
      return fail('validation', 'Please check the highlighted fields.', fields);

    const taken = await req.payload.count({
      collection: 'partners',
      where: { phone: { equals: phone } } as never,
      overrideAccess: true,
    });
    if (taken.totalDocs)
      return fail('conflict', 'An account with this phone number already exists. Please sign in.', {
        phone: 'Already registered.',
      });

    const created = (await req.payload.create({
      collection: 'partners',
      data: {
        businessName,
        ownerName,
        phone,
        email: email || undefined,
        city: idOf(b.city) ? Number(idOf(b.city)) : undefined,
        status: 'pending',
        passwordHash: await hashPassword(String(b.password)),
        sessionVersion: 0,
        agreementVersion: AGREEMENT_VERSION,
        agreementAcceptedAt: new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
      } as never,
      overrideAccess: true,
      context: { partnerAuth: true },
    })) as unknown as PartnerDoc;
    alertStaff(req.payload, created.id, {
      title: `New partner: ${businessName}`,
      body: `${ownerName} signed up in the app${referrer ? ` (referred by ${String(referrer.businessName)})` : ''}. Their documents come next.`,
      url: adminUrl('partners', created.id),
      tag: `partner-${created.id}`,
    });
    if (referrer) {
      await recordReferral(
        req.payload,
        referrer,
        created as unknown as Record<string, unknown>,
      ).catch((e) => req.payload.logger.warn({ err: e }, 'partner signup: referral not recorded'));
    }
    const t = signPartnerToken(created.id, 0);
    return ok({ ...t, partner: await partnerOut(req, created) }, 201);
  }),
};

const login: Endpoint = {
  path: `${BASE}/auth/login`,
  method: 'post',
  handler: publicRoute('login', 30, 15 * 60_000, async (req) => {
    const b = await body(req);
    const phone = phoneCore(String(b.phone ?? ''));
    const password = String(b.password ?? '');
    if (!phone || !password) return fail('validation', 'Enter your phone number and password.');
    if (rateLimited(`partner-login-phone:${phone}`, 10, 15 * 60_000)) {
      return fail('rate-limited', 'Too many attempts for this number. Please wait a few minutes.');
    }
    const found = (
      await req.payload.find({
        collection: 'partners',
        where: { phone: { equals: phone } } as never,
        depth: 0,
        limit: 1,
        overrideAccess: true,
      })
    ).docs[0] as unknown as PartnerDoc | undefined;
    // Same work whether or not the account exists, so timing tells nothing.
    const good = await verifyPassword(password, (found?.passwordHash as string) ?? null);
    if (!found) return fail('unauthorized', 'Phone number or password is wrong.');
    if (found.lockedUntil && new Date(String(found.lockedUntil)).getTime() > Date.now()) {
      return fail(
        'locked',
        `Too many wrong passwords. Try again after ${PARTNER_LOCK_MINUTES} minutes, or ask support to reset it.`,
      );
    }
    if (!good) {
      const res = await db(req).execute(sql`
        UPDATE partners SET failed_logins = COALESCE(failed_logins, 0) + 1,
          locked_until = CASE WHEN COALESCE(failed_logins, 0) + 1 >= ${PARTNER_MAX_FAILED}
                              THEN ${new Date(Date.now() + PARTNER_LOCK_MINUTES * 60000).toISOString()}::timestamptz ELSE locked_until END
        WHERE id = ${Number(found.id)} RETURNING failed_logins`);
      const n = Number(res.rows?.[0]?.failed_logins ?? 0);
      return fail(
        n >= PARTNER_MAX_FAILED ? 'locked' : 'unauthorized',
        n >= PARTNER_MAX_FAILED
          ? `Too many wrong passwords. Try again after ${PARTNER_LOCK_MINUTES} minutes.`
          : 'Phone number or password is wrong.',
      );
    }
    await db(req).execute(
      sql`UPDATE partners SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = ${Number(found.id)}`,
    );
    const t = signPartnerToken(found.id, Number(found.sessionVersion ?? 0));
    return ok({ ...t, partner: await partnerOut(req, found) });
  }),
};

const logout: Endpoint = {
  path: `${BASE}/auth/logout`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      // Tokens are stateless: the app forgets its token. Forget this phone's push token too,
      // so a signed-out phone stops getting this partner's alerts.
      const b = await body(req);
      if (typeof b.pushToken === 'string' && b.pushToken) {
        const d = await req.payload.find({
          collection: 'partner-devices',
          where: {
            and: [{ token: { equals: b.pushToken } }, { partner: { equals: partner.id } }],
          } as never,
          limit: 1,
          overrideAccess: true,
        });
        for (const x of d.docs)
          await req.payload.delete({
            collection: 'partner-devices',
            id: x.id,
            overrideAccess: true,
          });
      }
      if (b.everywhere === true) {
        await db(req).execute(
          sql`UPDATE partners SET session_version = COALESCE(session_version, 0) + 1 WHERE id = ${Number(partner.id)}`,
        );
      }
      return ok({ signedOut: true });
    },
    { needs: 'any' },
  ),
};

const changePassword: Endpoint = {
  path: `${BASE}/auth/password`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const b = await body(req);
      if (rateLimited(`partner-password:${partner.id}`, 10, 15 * 60_000))
        return fail('rate-limited', 'Too many attempts.');
      const full = (await req.payload.findByID({
        collection: 'partners',
        id: partner.id,
        depth: 0,
        overrideAccess: true,
      })) as unknown as PartnerDoc;
      if (!(await verifyPassword(String(b.currentPassword ?? ''), full.passwordHash as string))) {
        return fail('validation', 'Your current password is wrong.', {
          currentPassword: 'Wrong password.',
        });
      }
      const problem = passwordProblem(b.newPassword);
      if (problem) return fail('validation', problem, { newPassword: problem });
      const version = Number(full.sessionVersion ?? 0) + 1;
      await req.payload.update({
        collection: 'partners',
        id: partner.id,
        data: {
          passwordHash: await hashPassword(String(b.newPassword)),
          sessionVersion: version,
          passwordChangedAt: new Date().toISOString(),
        } as never,
        overrideAccess: true,
        context: { partnerAuth: true },
      });
      // Every other phone is signed out; this one gets a fresh token.
      return ok({ ...signPartnerToken(partner.id, version), passwordChanged: true });
    },
    { needs: 'any' },
  ),
};

const me: Endpoint = {
  path: `${BASE}/me`,
  method: 'get',
  handler: withPartner(async (req, partner) => ok(await partnerOut(req, partner)), {
    needs: 'any',
  }),
};

const EDITABLE = [
  'businessName',
  'ownerName',
  'email',
  'address',
  'about',
  'gstNumber',
  'panNumber',
] as const;

const updateMe: Endpoint = {
  path: `${BASE}/me`,
  method: 'patch',
  handler: withPartner(async (req, partner) => {
    const b = await body(req);
    const data: Record<string, unknown> = {};
    const fields: Record<string, string> = {};
    for (const k of EDITABLE) {
      if (!(k in b)) continue;
      const v = b[k] == null ? '' : String(b[k]).trim();
      if ((k === 'businessName' || k === 'ownerName') && v.length < 2) fields[k] = 'Too short.';
      else if (k === 'email' && v && !EMAIL.test(v)) fields[k] = 'Enter a valid email.';
      else data[k] = v || null;
    }
    for (const k of ['yearsInBusiness', 'teamSize', 'dailyLeadCap'] as const) {
      if (!(k in b)) continue;
      if (b[k] == null || b[k] === '') data[k] = null;
      else if (!Number.isFinite(Number(b[k])) || Number(b[k]) < 0) fields[k] = 'Enter a number.';
      else data[k] = Math.round(Number(b[k]));
    }
    if ('paused' in b) data.paused = b.paused === true;
    // Packages with a daily minimum run every day: no pausing, no limit below it.
    const minimum = (await dailyMinimums(req.payload, [partner.id])).get(Number(partner.id)) ?? 0;
    if (minimum > 0 && data.paused === true && !partner.paused) {
      return fail(
        'daily-minimum',
        `Your package gives you at least ${minimum} lead${minimum === 1 ? '' : 's'} a day, so new leads cannot be paused while it runs. Please call your relationship manager if you need a break.`,
      );
    }
    if (minimum > 0 && typeof data.dailyLeadCap === 'number' && data.dailyLeadCap < minimum) {
      fields.dailyLeadCap = `At least ${minimum} a day while your package runs.`;
    }
    if ('city' in b) data.city = idOf(b.city) ? Number(idOf(b.city)) : null;
    if ('serviceCities' in b) {
      if (!Array.isArray(b.serviceCities)) fields.serviceCities = 'A list of city ids.';
      else
        data.serviceCities = b.serviceCities
          .map((c) => Number(idOf(c)))
          .filter(Number.isFinite)
          .slice(0, 30);
    }
    if ('moveKinds' in b) {
      if (!Array.isArray(b.moveKinds) || b.moveKinds.some((k) => !KINDS.has(String(k))))
        fields.moveKinds = 'Unknown kind of move.';
      else data.moveKinds = [...new Set(b.moveKinds.map(String))];
    }
    if (Object.keys(fields).length)
      return fail('validation', 'Please check the highlighted fields.', fields);
    const updated = (await req.payload.update({
      collection: 'partners',
      id: partner.id,
      data: data as never,
      depth: 0,
      overrideAccess: true,
    })) as unknown as PartnerDoc;
    return ok(await partnerOut(req, updated));
  }),
};

const listDocuments: Endpoint = {
  path: `${BASE}/me/documents`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const { kyc } = await documentState(req, partner.id);
      return ok({
        documents: kyc,
        allRequiredSubmitted: REQUIRED_KYC.every((k) =>
          kyc.find((d) => d.kind === k && !['missing', 'rejected'].includes(d.status)),
        ),
      });
    },
    { needs: 'any' },
  ),
};

const MAX_FILE = 8 * 1024 * 1024;
const MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
]);

/** Save an uploaded file for this partner (used by documents, payment proof and tickets). */
export async function saveUpload(
  req: PayloadRequest,
  partnerId: number,
  kind: FileKind,
  opts: { imagesOnly?: boolean; status?: 'submitted' | 'approved' } = {},
): Promise<{ id: number } | Response> {
  const file = req.file as
    { data?: Buffer; mimetype?: string; name?: string; size?: number } | undefined;
  if (!file?.data || !file.size)
    return fail('validation', 'Attach a file (field name "file").', { file: 'Required.' });
  if (file.size > MAX_FILE)
    return fail('validation', 'The file is larger than 8 MB.', { file: 'Max 8 MB.' });
  if (opts.imagesOnly && !String(file.mimetype).startsWith('image/'))
    return fail('validation', 'Use a photo (JPG, PNG, WEBP or HEIC).', { file: 'Wrong type.' });
  if (!MIMES.has(String(file.mimetype)))
    return fail('validation', 'Use a photo (JPG, PNG, WEBP, HEIC) or a PDF.', {
      file: 'Wrong type.',
    });
  const safe = String(file.name || 'upload')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .slice(-60);
  const doc = await req.payload.create({
    collection: 'partner-files',
    data: { partner: partnerId, kind, status: opts.status ?? 'submitted' } as never,
    file: {
      data: file.data,
      mimetype: String(file.mimetype),
      name: `p${partnerId}-${kind}-${Date.now()}-${safe}`,
      size: file.size,
    },
    overrideAccess: true,
  });
  return { id: Number(doc.id) };
}

const uploadDocument: Endpoint = {
  path: `${BASE}/me/documents`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const b = await body(req);
      const kind = String(b.kind ?? '');
      const def = FILE_KINDS.find((k) => k.value === kind);
      if (!def || (!def.kyc && kind !== 'logo'))
        return fail('validation', 'Unknown document kind.', { kind: 'Unknown.' });
      const saved = await saveUpload(req, partner.id, kind as FileKind);
      if (saved instanceof Response) return saved;
      // All required documents in: the account moves to "under review" for our team.
      const { kyc } = await documentState(req, partner.id);
      const complete = REQUIRED_KYC.every((k) =>
        kyc.find((d) => d.kind === k && !['missing', 'rejected'].includes(d.status)),
      );
      if (complete && partner.status === 'pending') {
        await req.payload.update({
          collection: 'partners',
          id: partner.id,
          data: { status: 'under-review' } as never,
          overrideAccess: true,
        });
        alertStaff(req.payload, partner.id, {
          title: `Documents to check: ${partner.businessName}`,
          body: 'All required documents are in. Check them, then set the partner to Verified.',
          url: adminUrl('partners', partner.id),
          tag: `partner-${partner.id}`,
        });
      }
      return ok({ fileId: saved.id, documents: kyc, allRequiredSubmitted: complete }, 201);
    },
    { needs: 'any' },
  ),
};

const getFile: Endpoint = {
  path: `${BASE}/files/:id`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const doc = (await req.payload
        .findByID({
          collection: 'partner-files',
          id: param(req, 'id'),
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)) as unknown as {
        partner?: unknown;
        filename?: string;
        mimeType?: string;
      } | null;
      if (!doc || idOf(doc.partner) !== String(partner.id) || !doc.filename)
        return fail('not-found', 'File not found.');
      const full = path.join(PARTNER_FILES_DIR, path.basename(doc.filename));
      const data = await fs.readFile(full).catch(() => null);
      if (!data) return fail('not-found', 'File not found.');
      return new Response(new Uint8Array(data), {
        headers: {
          'content-type': doc.mimeType ?? 'application/octet-stream',
          'cache-control': 'private, no-store',
        },
      });
    },
    { needs: 'any' },
  ),
};

/** Remove a profile photo file (the record and the file on disk). */
async function dropPhoto(req: PayloadRequest, fileId: string | null): Promise<void> {
  if (!fileId) return;
  await req.payload
    .delete({ collection: 'partner-files', id: fileId, overrideAccess: true })
    .catch(() => undefined);
}

const uploadPhoto: Endpoint = {
  path: `${BASE}/me/photo`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      await body(req); // reads the multipart form, so req.file is set
      const saved = await saveUpload(req, partner.id, 'profile-photo', {
        imagesOnly: true,
        status: 'approved',
      });
      if (saved instanceof Response) return saved;
      const old = idOf(partner.photo);
      const updated = (await req.payload.update({
        collection: 'partners',
        id: partner.id,
        data: { photo: saved.id } as never,
        depth: 0,
        overrideAccess: true,
      })) as unknown as PartnerDoc;
      await dropPhoto(req, old);
      return ok(await partnerOut(req, updated), 201);
    },
    { needs: 'any' },
  ),
};

const removePhoto: Endpoint = {
  path: `${BASE}/me/photo`,
  method: 'delete',
  handler: withPartner(
    async (req, partner) => {
      const old = idOf(partner.photo);
      const updated = (await req.payload.update({
        collection: 'partners',
        id: partner.id,
        data: { photo: null } as never,
        depth: 0,
        overrideAccess: true,
      })) as unknown as PartnerDoc;
      await dropPhoto(req, old);
      return ok(await partnerOut(req, updated));
    },
    { needs: 'any' },
  ),
};

export const accountEndpoints: Endpoint[] = [
  uploadPhoto,
  removePhoto,
  signup,
  login,
  logout,
  changePassword,
  me,
  updateMe,
  listDocuments,
  uploadDocument,
  getFile,
];
