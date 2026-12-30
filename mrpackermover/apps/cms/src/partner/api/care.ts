import type { Endpoint, PayloadRequest } from 'payload';
import type { PartnerDoc } from '../auth.js';
import {
  COMPLAINT_CATEGORIES,
  COMPLAINT_CLOSED,
  COMPLAINT_STATUS,
  LEAD_REQUEST_STATUS,
  MOVE_KINDS,
  REFERRAL_STATUS,
} from '../constants.js';
import { placeIndex } from '../../lib/lead-classify.js';
import { resolveCities } from '../places.js';
import { codeFor, normaliseCode, referrerFor } from '../referrals.js';
import { marketSettings } from '../settings.js';
import { mimeTypes, saveUpload } from './account.js';
import {
  BASE,
  body,
  cityRef,
  fail,
  idOf,
  iso,
  ok,
  paging,
  param,
  publicRoute,
  query,
  withPartner,
} from './http.js';
import { adminUrl, alertStaff } from '../staff-alerts.js';

/**
 * Looking after partners in the app: customer complaints (read and reply), app feedback,
 * and Refer a friend. The CMS side is collections/PartnerCare.ts.
 */

type Row = Record<string, unknown>;
const label = (list: readonly { value: string; label: string }[], v: unknown) =>
  list.find((x) => x.value === v)?.label ?? String(v ?? '');

/* ── Customer complaints ──────────────────────────────────────────────────── */

function complaintOut(c: Row, full: boolean, mimes: Map<number, string> = new Map()) {
  const msgs = (c.messages as Row[]) ?? [];
  const status = String(c.status);
  const closed = COMPLAINT_CLOSED.includes(status);
  const base = {
    id: Number(c.id),
    summary: String(c.summary),
    category: String(c.category),
    categoryLabel: label(COMPLAINT_CATEGORIES, c.category),
    status,
    statusLabel: status === 'open' ? 'Waiting for your reply' : label(COMPLAINT_STATUS, status),
    needsReply: status === 'open',
    customerName: (c.customerName as string) || null,
    leadId: idOf(c.allocation) ? Number(idOf(c.allocation)) : null,
    replyBy: closed ? null : iso(c.replyBy),
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  };
  if (!full) return base;
  return {
    ...base,
    details: String(c.details ?? ''),
    messages: msgs.map((m) => ({
      from: String(m.from),
      authorName: m.from === 'staff' ? String(m.authorName ?? 'MrMoverPacker') : null,
      body: String(m.body),
      attachmentFileId: idOf(m.attachment) ? Number(idOf(m.attachment)) : null,
      attachmentMimeType: mimes.get(Number(idOf(m.attachment))) ?? null,
      at: iso(m.at),
    })),
    resolution: closed ? ((c.resolution as string) ?? null) : null,
    resolvedAt: closed ? iso(c.resolvedAt) : null,
  };
}

/** File types of a conversation's attachments. */
const attachmentTypes = (req: PayloadRequest, c: Row) =>
  mimeTypes(
    req,
    ((c.messages as Row[]) ?? []).map((m) => m.attachment),
  );

async function myComplaint(req: PayloadRequest, partner: PartnerDoc): Promise<Row | null> {
  const c = (await req.payload
    .findByID({
      collection: 'partner-complaints',
      id: param(req, 'id'),
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)) as unknown as Row | null;
  return c && idOf(c.partner) === String(partner.id) ? c : null;
}

const listComplaints: Endpoint = {
  path: `${BASE}/complaints`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const { page, limit } = paging(req);
      const where: Row[] = [{ partner: { equals: partner.id } }];
      const status = query(req, 'status');
      if (status) {
        const known = status.split(',').filter((v) => COMPLAINT_STATUS.some((x) => x.value === v));
        // Only real statuses reach the database; none at all matches nothing.
        where.push(known.length ? { status: { in: known } } : { id: { equals: -1 } });
      }
      const res = await req.payload.find({
        collection: 'partner-complaints',
        where: { and: where } as never,
        sort: '-updatedAt',
        page,
        limit,
        depth: 0,
        overrideAccess: true,
      });
      const open = await req.payload.count({
        collection: 'partner-complaints',
        where: {
          and: [{ partner: { equals: partner.id } }, { status: { equals: 'open' } }],
        } as never,
        overrideAccess: true,
      });
      return ok(
        (res.docs as unknown as Row[]).map((c) => complaintOut(c, false)),
        200,
        { page, limit, total: res.totalDocs, needsReply: open.totalDocs },
      );
    },
    { needs: 'any' },
  ),
};

const getComplaint: Endpoint = {
  path: `${BASE}/complaints/:id`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const c = await myComplaint(req, partner);
      return c
        ? ok(complaintOut(c, true, await attachmentTypes(req, c)))
        : fail('not-found', 'Complaint not found.');
    },
    { needs: 'any' },
  ),
};

const replyComplaint: Endpoint = {
  path: `${BASE}/complaints/:id/reply`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const c = await myComplaint(req, partner);
      if (!c) return fail('not-found', 'Complaint not found.');
      if (COMPLAINT_CLOSED.includes(String(c.status))) {
        return fail('closed', 'This complaint is closed. Raise a support ticket if you need to.');
      }
      const b = await body(req);
      const text = String(b.body ?? '').trim();
      if (text.length < 5 || text.length > 4000) {
        return fail('validation', 'Write your side of what happened.', { body: 'Required.' });
      }
      let attachment: number | null = null;
      if (req.file) {
        const saved = await saveUpload(req, partner.id, 'complaint-attachment');
        if (saved instanceof Response) return saved;
        attachment = saved.id;
      }
      const now = new Date().toISOString();
      const messages = [
        ...((c.messages as Row[]) ?? []).map((m) => ({
          body: m.body,
          from: m.from,
          authorName: m.authorName,
          at: m.at,
          attachment: idOf(m.attachment) ? Number(idOf(m.attachment)) : null,
        })),
        { body: text, from: 'partner', authorName: partner.ownerName, at: now, attachment },
      ];
      const updated = (await req.payload.update({
        collection: 'partner-complaints',
        id: Number(c.id),
        data: { messages, status: 'partner-replied', partnerRepliedAt: now } as never,
        depth: 0,
        overrideAccess: true,
      })) as unknown as Row;
      alertStaff(req.payload, partner.id, {
        title: `Complaint reply: ${String(c.summary)}`,
        body: `${partner.businessName}: ${text}`,
        url: adminUrl('partner-complaints', Number(c.id)),
        tag: `complaint-${c.id}`,
      });
      return ok(complaintOut(updated, true, await attachmentTypes(req, updated)), 201);
    },
    { needs: 'any' },
  ),
};

/* ── App feedback ─────────────────────────────────────────────────────────── */

async function lastFeedbackAt(req: PayloadRequest, partnerId: number): Promise<string | null> {
  const last = (
    await req.payload.find({
      collection: 'partner-feedback',
      where: { partner: { equals: partnerId } } as never,
      sort: '-createdAt',
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as unknown as Row | undefined;
  return iso(last?.createdAt);
}
const FEEDBACK_GAP_MS = 24 * 3600000;

/** A question about leads (they mention leads, customers or quotes): asked once there is one. */
const LEAD_TOPIC = /\b(leads?|customers?|quotes?|quoted)\b/i;
const topicOf = (question: string): 'leads' | 'app' =>
  LEAD_TOPIC.test(question) ? 'leads' : 'app';

/** The questions this partner is asked: none about leads before their first lead. */
async function questionsFor(req: PayloadRequest, partnerId: number) {
  const s = await marketSettings(req.payload);
  const hadALead =
    (
      await req.payload.count({
        collection: 'lead-allocations',
        where: { partner: { equals: partnerId } } as never,
        overrideAccess: true,
      })
    ).totalDocs > 0;
  return s.feedbackQuestions
    .map((q) => ({ ...q, topic: topicOf(q.question) }))
    .filter((q) => hadALead || q.topic !== 'leads');
}

const feedbackForm: Endpoint = {
  path: `${BASE}/feedback/form`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const last = await lastFeedbackAt(req, partner.id);
      return ok({
        ratingQuestion: 'How would you rate the app?',
        questions: (await questionsFor(req, partner.id)).map((q) => ({
          id: String(q.id),
          question: q.question,
          type: q.type,
          required: Boolean(q.required),
          topic: q.topic,
        })),
        commentLabel: 'Anything else you want to tell us?',
        lastSentAt: last,
        canSend: !last || Date.now() - new Date(last).getTime() >= FEEDBACK_GAP_MS,
      });
    },
    { needs: 'any' },
  ),
};

const sendFeedback: Endpoint = {
  path: `${BASE}/feedback`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const last = await lastFeedbackAt(req, partner.id);
      if (last && Date.now() - new Date(last).getTime() < FEEDBACK_GAP_MS) {
        return fail('feedback-sent-today', 'You already sent feedback today. Thank you!');
      }
      const b = await body(req);
      const fields: Record<string, string> = {};
      const rating = Number(b.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5)
        fields.rating = 'Pick 1 to 5 stars.';
      const given = (b.answers && typeof b.answers === 'object' ? b.answers : {}) as Row;
      const answers: { question: string; answer: string }[] = [];
      for (const q of await questionsFor(req, partner.id)) {
        const raw = given[String(q.id)];
        const empty = raw == null || String(raw).trim() === '';
        if (empty) {
          if (q.required) fields[`answers.${q.id}`] = 'Please answer this.';
          continue;
        }
        let answer = String(raw).trim();
        if (q.type === 'yes-no') {
          if (raw === true || answer.toLowerCase() === 'yes') answer = 'Yes';
          else if (raw === false || answer.toLowerCase() === 'no') answer = 'No';
          else fields[`answers.${q.id}`] = 'Answer yes or no.';
        } else if (q.type === 'rating') {
          const n = Number(raw);
          if (!Number.isInteger(n) || n < 1 || n > 5) fields[`answers.${q.id}`] = 'Pick 1 to 5.';
          else answer = `${n} / 5`;
        } else answer = answer.slice(0, 1000);
        answers.push({ question: q.question, answer });
      }
      const comment = String(b.comment ?? '')
        .trim()
        .slice(0, 2000);
      if (Object.keys(fields).length) {
        return fail('validation', 'Please check the highlighted answers.', fields);
      }
      await req.payload.create({
        collection: 'partner-feedback',
        data: {
          title: `${rating} star${rating === 1 ? '' : 's'}: ${partner.businessName}`,
          partner: partner.id,
          rating,
          answers,
          comment: comment || null,
          appVersion: String(b.appVersion ?? '').slice(0, 20) || null,
          platform: String(b.platform ?? '').slice(0, 20) || null,
        } as never,
        overrideAccess: true,
      });
      if (rating <= 2) {
        alertStaff(req.payload, partner.id, {
          title: `App rated ${rating} star${rating === 1 ? '' : 's'} by ${partner.businessName}`,
          body: comment || 'No comment. Their answers are in App feedback.',
          url: '/admin/collections/partner-feedback?where[reviewed][equals]=false',
          tag: `feedback-${partner.id}`,
        });
      }
      return ok({ thanks: true, message: 'Thank you! Our team reads every message.' }, 201);
    },
    { needs: 'any' },
  ),
};

/* ── Refer a friend ───────────────────────────────────────────────────────── */

const referrals: Endpoint = {
  path: `${BASE}/referrals`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const s = await marketSettings(req.payload);
      const code = await codeFor(req.payload, partner.id);
      const link = s.appLink || null;
      const n = s.referralRewardLeads;
      const message = String(s.referralMessage || 'Join MrMoverPacker with my code {code}: {link}')
        .replaceAll('{code}', code)
        .replaceAll('{link}', link ?? '')
        .replace(/[\s:]+$/, '');
      const rows = (
        await req.payload.find({
          collection: 'partner-referrals',
          where: { referrer: { equals: partner.id } } as never,
          sort: '-createdAt',
          depth: 1,
          limit: 100,
          pagination: false,
          overrideAccess: true,
        })
      ).docs as unknown as Row[];
      const rewarded = rows.filter((r) => r.status === 'rewarded');
      return ok({
        enabled: s.referralsEnabled,
        code,
        link,
        shareMessage: message,
        rewardLeads: n,
        welcomeLeads: s.referralWelcomeLeads,
        headline: n > 0 ? `Get ${n} free leads` : 'Invite other movers',
        subline:
          n > 0 ? 'for every mover who joins with your code and buys their first package' : null,
        steps: [
          'Share your code with another packers and movers business.',
          'They sign up in the MrMoverPacker Partner app with your code.',
          n > 0
            ? `When their first package payment is confirmed, ${n} free leads are added to your package.`
            : 'They get verified and start receiving leads.',
        ],
        terms: s.referralTerms ?? null,
        stats: {
          joined: rows.length,
          rewarded: rewarded.length,
          pending: rows.filter((r) => r.status === 'joined' || r.status === 'reward-pending')
            .length,
          leadsEarned: rewarded.reduce((t, r) => t + Number(r.rewardLeads ?? 0), 0),
        },
        history: rows.map((r) => ({
          id: Number(r.id),
          businessName: String((r.referred as Row | null)?.businessName ?? 'A mover'),
          joinedAt: iso(r.createdAt),
          status: String(r.status),
          statusLabel:
            r.status === 'joined'
              ? 'Joined: no package yet'
              : r.status === 'reward-pending'
                ? 'Earned: added to your next package'
                : label(REFERRAL_STATUS, r.status),
          rewardLeads:
            r.status === 'rewarded' || r.status === 'reward-pending'
              ? Number(r.rewardLeads ?? 0)
              : 0,
          rewardedAt: iso(r.rewardedAt),
        })),
      });
    },
    { needs: 'any' },
  ),
};

/** Sign-up screen: check a referral code as it is typed (no sign-in needed). */
const checkReferralCode: Endpoint = {
  path: `${BASE}/auth/referral-code/:code`,
  method: 'get',
  handler: publicRoute('refcode', 30, 15 * 60_000, async (req) => {
    const p = await referrerFor(req.payload, normaliseCode(param(req, 'code')));
    return p
      ? ok({ valid: true, businessName: String(p.businessName) })
      : fail('not-found', 'This referral code is not valid.');
  }),
};

/* ── Ask for more leads ───────────────────────────────────────────────────── */

async function leadRequestOut(req: PayloadRequest, r: Row) {
  return {
    id: Number(r.id),
    cities: (await Promise.all(((r.cities as unknown[]) ?? []).map((c) => cityRef(req, c)))).filter(
      Boolean,
    ),
    moveKinds: (r.moveKinds as string[]) ?? [],
    leadsPerWeek: (r.leadsPerWeek as number) ?? null,
    note: (r.note as string) || null,
    status: String(r.status),
    statusLabel: label(LEAD_REQUEST_STATUS, r.status),
    reply: (r.reply as string) || null,
    createdAt: iso(r.createdAt),
  };
}

const listLeadRequests: Endpoint = {
  path: `${BASE}/lead-requests`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const { page, limit } = paging(req);
      const res = await req.payload.find({
        collection: 'partner-lead-requests',
        where: { partner: { equals: partner.id } } as never,
        sort: '-createdAt',
        page,
        limit,
        depth: 0,
        overrideAccess: true,
      });
      return ok(
        await Promise.all((res.docs as unknown as Row[]).map((r) => leadRequestOut(req, r))),
        200,
        { page, limit, total: res.totalDocs },
      );
    },
    { needs: 'any' },
  ),
};

const KINDS = new Set<string>(MOVE_KINDS.filter((k) => k.value !== 'other').map((k) => k.value));

const createLeadRequest: Endpoint = {
  path: `${BASE}/lead-requests`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const b = await body(req);
      const fields: Record<string, string> = {};
      // Any city: ours, or one picked on Google Maps (added as a hidden city if new).
      const sent = Array.isArray(b.cities) ? b.cities : [];
      const picked =
        sent.length && sent.length <= 10
          ? await resolveCities(req.payload, sent, partner.id)
          : { ids: [] as number[], error: 'Pick 1 to 10 cities.' };
      if (picked.error || !picked.ids.length)
        fields.cities = picked.error ?? 'Pick 1 to 10 cities.';
      const cities = picked.ids.map(String);
      const kinds = Array.isArray(b.moveKinds) ? [...new Set(b.moveKinds.map(String))] : [];
      if (kinds.some((k) => !KINDS.has(k))) fields.moveKinds = 'Unknown kind of move.';
      let perWeek: number | null = null;
      if (b.leadsPerWeek != null && b.leadsPerWeek !== '') {
        perWeek = Number(b.leadsPerWeek);
        if (!Number.isInteger(perWeek) || perWeek < 1 || perWeek > 1000) {
          fields.leadsPerWeek = 'A number from 1 to 1000.';
        }
      }
      const note = String(b.note ?? '').trim();
      if (note.length > 1000) fields.note = 'Up to 1000 characters.';
      if (Object.keys(fields).length) {
        return fail('validation', 'Please check the highlighted fields.', fields);
      }
      const open = await req.payload.count({
        collection: 'partner-lead-requests',
        where: {
          and: [{ partner: { equals: partner.id } }, { status: { in: ['new', 'in-touch'] } }],
        } as never,
        overrideAccess: true,
      });
      if (open.totalDocs >= 3) {
        return fail(
          'too-many-lead-requests',
          'You have 3 requests open already. We will call you soon.',
        );
      }
      const index = await placeIndex(req.payload, true);
      const names = cities.map((id) => index.byId.get(id)?.name ?? id).join(', ');
      const created = (await req.payload.create({
        collection: 'partner-lead-requests',
        data: {
          title: `${partner.businessName}: ${names}${perWeek ? ` (${perWeek} a week)` : ''}`,
          partner: partner.id,
          cities: cities.map(Number),
          moveKinds: kinds,
          leadsPerWeek: perWeek,
          note: note || null,
          status: 'new',
        } as never,
        overrideAccess: true,
      })) as unknown as Row;
      // Packages already on sale for these cities: the app can offer them straight away.
      const packages = (
        await req.payload.find({
          collection: 'lead-packages',
          where: { active: { equals: true } } as never,
          depth: 0,
          limit: 200,
          pagination: false,
          overrideAccess: true,
        })
      ).docs as unknown as Row[];
      const matching = packages.filter(
        (p) =>
          (!((p.cities as unknown[]) ?? []).length ||
            ((p.cities as unknown[]) ?? []).some((c) => cities.includes(String(idOf(c))))) &&
          (!kinds.length ||
            !((p.moveKinds as string[]) ?? []).length ||
            ((p.moveKinds as string[]) ?? []).some((k) => kinds.includes(k))),
      ).length;
      alertStaff(req.payload, partner.id, {
        title: `Lead request: ${partner.businessName}`,
        body: `${names}${perWeek ? ` · ${perWeek} leads a week` : ''}${note ? ` · ${note}` : ''}`,
        url: adminUrl('partner-lead-requests', Number(created.id)),
        tag: `leadreq-${created.id}`,
      });
      return ok({ ...(await leadRequestOut(req, created)), matchingPackages: matching }, 201);
    },
    { needs: 'any' },
  ),
};

/** The partner withdraws a request they no longer need (new or in touch only). */
const cancelLeadRequest: Endpoint = {
  path: `${BASE}/lead-requests/:id/cancel`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const r = (await req.payload
        .findByID({
          collection: 'partner-lead-requests',
          id: param(req, 'id'),
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)) as unknown as Row | null;
      if (!r || idOf(r.partner) !== String(partner.id)) {
        return fail('not-found', 'Request not found.');
      }
      if (!['new', 'in-touch'].includes(String(r.status))) {
        return fail('closed', 'This request is already closed.');
      }
      const updated = (await req.payload.update({
        collection: 'partner-lead-requests',
        id: Number(r.id),
        data: { status: 'cancelled' } as never,
        depth: 0,
        overrideAccess: true,
      })) as unknown as Row;
      return ok(await leadRequestOut(req, updated));
    },
    { needs: 'any' },
  ),
};

export const careEndpoints: Endpoint[] = [
  listLeadRequests,
  createLeadRequest,
  cancelLeadRequest,
  listComplaints,
  getComplaint,
  replyComplaint,
  feedbackForm,
  sendFeedback,
  referrals,
  checkReferralCode,
];
