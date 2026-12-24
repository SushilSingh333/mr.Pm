import { sql } from '@payloadcms/db-postgres';
import type { Endpoint, PayloadRequest } from 'payload';
import type { PartnerDoc } from '../auth.js';
import {
  ALLOCATION_STAGES,
  BAD_LEAD_REASONS,
  LOST_REASONS,
  STAGES_NEEDING_DATE,
  type AllocationStage,
} from '../constants.js';
import { marketSettings } from '../settings.js';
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
  query,
  withPartner,
} from './http.js';
import { adminUrl, alertStaff } from '../staff-alerts.js';

/**
 * A partner's leads: list, detail, their own progress on each, contact taps, notes, and
 * reporting a bad lead. The "lead id" the app uses is the allocation id (this partner's copy
 * of the lead), never our internal lead id.
 *
 * Partners see the customer and the move. They never see our notes, our staff, where the
 * lead came from, or who the other partner is (only how many partners have it).
 */

type Row = Record<string, unknown>;
const db = (req: PayloadRequest) =>
  (
    req.payload.db as unknown as {
      drizzle: { execute: (q: unknown) => Promise<{ rows?: Row[]; rowCount?: number | null }> };
    }
  ).drizzle;
const STAGES = new Set<string>(ALLOCATION_STAGES.map((s) => s.value));

async function sharedWith(req: PayloadRequest, leadId: unknown): Promise<number> {
  const r = await req.payload.count({
    collection: 'lead-allocations',
    where: { and: [{ lead: { equals: idOf(leadId) } }, { status: { equals: 'active' } }] } as never,
    overrideAccess: true,
  });
  return r.totalDocs;
}

async function leadOut(req: PayloadRequest, a: Row, full: boolean) {
  const lead = (a.lead && typeof a.lead === 'object' ? a.lead : {}) as Row;
  const s = await marketSettings(req.payload);
  const deliveredAt = iso(a.deliveredAt);
  const reportUntil = deliveredAt
    ? new Date(new Date(deliveredAt).getTime() + s.badLeadReportHours * 3600000)
    : null;
  const bad = (a.badLead ?? {}) as Row;
  const base = {
    id: Number(a.id),
    receivedAt: deliveredAt,
    stage: String(a.stage ?? 'new'),
    dueAt: iso(a.dueAt),
    quoteAmount: (a.quoteAmount as number) ?? null,
    viewed: Boolean(a.viewedAt),
    customer: { name: String(lead.name ?? ''), phone: String(lead.phone ?? '') },
    move: {
      service: (lead.service as string) || null,
      moveKind: (lead.moveKind as string) ?? null,
      from: (lead.pickup as string) ?? null,
      to: (lead.dropLocation as string) ?? null,
      pickupCity: await cityRef(req, lead.pickupCity),
      dropCity: await cityRef(req, lead.dropCity),
      moveDate: (lead.moveDate as string) ? String(lead.moveDate).slice(0, 10) : null,
    },
  };
  if (!full) return base;
  return {
    ...base,
    customer: { ...base.customer, email: (lead.email as string) ?? null },
    move: {
      ...base.move,
      size: (lead.moveSize as string) ?? null,
      distanceKm: (lead.distanceKm as number) ?? null,
      customerNote: (lead.customerNote as string) ?? null,
    },
    sharedWithPartners: await sharedWith(req, lead.id),
    lostReason: (a.lostReason as string) ?? null,
    notes: ((a.notes as Row[]) ?? []).map((n) => ({ body: String(n.body), at: iso(n.at) })),
    contact: { count: Number(a.contactCount ?? 0), firstAt: iso(a.firstContactAt) },
    badLead: bad.reason
      ? {
          reason: String(bad.reason),
          note: (bad.note as string) ?? null,
          decision: String(bad.decision ?? 'pending'),
          decisionNote: (bad.decisionNote as string) ?? null,
          reportedAt: iso(bad.reportedAt),
          decidedAt: iso(bad.decidedAt),
        }
      : null,
    canReportUntil:
      !bad.reason && reportUntil && reportUntil.getTime() > Date.now()
        ? reportUntil.toISOString()
        : null,
  };
}

/** This partner's allocation by the id in the URL, with the lead, or null. */
async function mine(req: PayloadRequest, partner: PartnerDoc): Promise<Row | null> {
  const a = (await req.payload
    .findByID({
      collection: 'lead-allocations',
      id: param(req, 'id'),
      depth: 1,
      overrideAccess: true,
    })
    .catch(() => null)) as unknown as Row | null;
  if (!a || idOf(a.partner) !== String(partner.id) || a.status !== 'active') return null;
  return a;
}

const listLeads: Endpoint = {
  path: `${BASE}/leads`,
  method: 'get',
  handler: withPartner(async (req, partner) => {
    const { page, limit } = paging(req);
    const where: Row[] = [{ partner: { equals: partner.id } }, { status: { equals: 'active' } }];
    if (query(req, 'due') === 'today') {
      const end = new Date();
      end.setUTCHours(18, 29, 59, 999); // end of today in IST
      if (end.getTime() < Date.now()) end.setUTCDate(end.getUTCDate() + 1);
      // Same leads as Home's "due today" count: open follow-ups, surveys and quotes.
      where.push(
        { dueAt: { less_than_equal: end.toISOString() } },
        { stage: { in: ['follow-up', 'scheduled', 'quoted'] } },
      );
    }
    const q = query(req, 'q');
    if (q) {
      where.push({
        or: [
          { 'lead.name': { like: q } },
          { 'lead.phone': { like: q } },
          { 'lead.pickup': { like: q } },
          { 'lead.dropLocation': { like: q } },
        ],
      });
    }
    // Every tab's count, for the same search and "due today" (the stage filter aside).
    const stagesOf = (
      await req.payload.find({
        collection: 'lead-allocations',
        where: { and: where } as never,
        select: { stage: true } as never,
        depth: 0,
        pagination: false,
        overrideAccess: true,
      })
    ).docs as unknown as Row[];
    const counts: Record<string, number> = { all: stagesOf.length };
    for (const st of ALLOCATION_STAGES) counts[st.value] = 0;
    for (const r of stagesOf) {
      const k = String(r.stage ?? 'new');
      counts[k] = (counts[k] ?? 0) + 1;
    }
    const stage = query(req, 'stage');
    if (stage) {
      const known = stage.split(',').filter((v) => STAGES.has(v));
      // Unknown stages match nothing.
      where.push(known.length ? { stage: { in: known } } : { id: { equals: -1 } });
    }
    const res = await req.payload.find({
      collection: 'lead-allocations',
      where: { and: where } as never,
      sort: query(req, 'due') === 'today' ? 'dueAt' : '-deliveredAt',
      page,
      limit,
      depth: 1,
      overrideAccess: true,
    });
    return ok(
      await Promise.all((res.docs as unknown as Row[]).map((a) => leadOut(req, a, false))),
      200,
      { page, limit, total: res.totalDocs, counts },
    );
  }),
};

const getLead: Endpoint = {
  path: `${BASE}/leads/:id`,
  method: 'get',
  handler: withPartner(async (req, partner) => {
    const a = await mine(req, partner);
    if (!a) return fail('not-found', 'Lead not found.');
    if (!a.viewedAt)
      await db(req).execute(
        sql`UPDATE lead_allocations SET viewed_at = now() WHERE id = ${Number(a.id)} AND viewed_at IS NULL`,
      );
    return ok(await leadOut(req, a, true));
  }),
};

const updateLead: Endpoint = {
  path: `${BASE}/leads/:id`,
  method: 'patch',
  handler: withPartner(async (req, partner) => {
    const a = await mine(req, partner);
    if (!a) return fail('not-found', 'Lead not found.');
    const b = await body(req);
    const data: Row = {};
    const fields: Record<string, string> = {};
    const stage = (b.stage ?? a.stage) as AllocationStage;
    if ('stage' in b && !STAGES.has(String(b.stage))) fields.stage = 'Unknown stage.';
    if ('dueAt' in b) {
      if (b.dueAt == null || b.dueAt === '') data.dueAt = null;
      else if (Number.isNaN(Date.parse(String(b.dueAt))))
        fields.dueAt = 'Use an ISO date and time.';
      else data.dueAt = new Date(String(b.dueAt)).toISOString();
    }
    if ('quoteAmount' in b) {
      if (b.quoteAmount == null || b.quoteAmount === '') data.quoteAmount = null;
      else if (!(Number(b.quoteAmount) > 0)) fields.quoteAmount = 'Enter the amount in rupees.';
      else data.quoteAmount = Math.round(Number(b.quoteAmount));
    }
    if ('lostReason' in b) {
      if (b.lostReason && !LOST_REASONS.some((r) => r.value === b.lostReason))
        fields.lostReason = 'Unknown reason.';
      else data.lostReason = b.lostReason || null;
    }
    if ('stage' in b && STAGES.has(String(b.stage))) {
      data.stage = b.stage;
      if (STAGES_NEEDING_DATE.includes(stage) && !(data.dueAt ?? a.dueAt))
        fields.dueAt = 'Pick the follow-up / survey date.';
      if (stage === 'quoted' && !(data.quoteAmount ?? a.quoteAmount))
        fields.quoteAmount = 'Enter the quoted amount.';
      if (stage === 'lost' && !(data.lostReason ?? a.lostReason))
        fields.lostReason = 'Pick why it was lost.';
    }
    if (Object.keys(fields).length)
      return fail('validation', 'Please check the highlighted fields.', fields);
    await req.payload.update({
      collection: 'lead-allocations',
      id: Number(a.id),
      data: data as never,
      depth: 0,
      overrideAccess: true,
    });
    return ok(await leadOut(req, (await mine(req, partner))!, true));
  }),
};

const addNote: Endpoint = {
  path: `${BASE}/leads/:id/notes`,
  method: 'post',
  handler: withPartner(async (req, partner) => {
    const a = await mine(req, partner);
    if (!a) return fail('not-found', 'Lead not found.');
    const text = String((await body(req)).body ?? '').trim();
    if (!text || text.length > 2000)
      return fail('validation', 'Write a note (up to 2000 characters).', { body: 'Required.' });
    const notes = [
      ...((a.notes as Row[]) ?? []).map((n) => ({ body: n.body, at: n.at })),
      { body: text, at: new Date().toISOString() },
    ];
    await req.payload.update({
      collection: 'lead-allocations',
      id: Number(a.id),
      data: { notes } as never,
      depth: 0,
      overrideAccess: true,
    });
    return ok(await leadOut(req, (await mine(req, partner))!, true), 201);
  }),
};

const recordContact: Endpoint = {
  path: `${BASE}/leads/:id/contact`,
  method: 'post',
  handler: withPartner(async (req, partner) => {
    const a = await mine(req, partner);
    if (!a) return fail('not-found', 'Lead not found.');
    // An attempt counts at most once every 15 minutes, so "3 attempts" (which credits a
    // wrong-number report automatically) means calls spread over at least half an hour,
    // not three quick taps.
    await db(req).execute(sql`
      UPDATE lead_allocations SET
        contact_count = CASE WHEN last_contact_at IS NULL OR last_contact_at < now() - interval '15 minutes'
                             THEN COALESCE(contact_count, 0) + 1 ELSE COALESCE(contact_count, 0) END,
        last_contact_at = CASE WHEN last_contact_at IS NULL OR last_contact_at < now() - interval '15 minutes'
                               THEN now() ELSE last_contact_at END,
        first_contact_at = COALESCE(first_contact_at, now()),
        stage = CASE WHEN stage = 'new' THEN 'contacted'::enum_lead_allocations_stage ELSE stage END
      WHERE id = ${Number(a.id)}`);
    return ok(await leadOut(req, (await mine(req, partner))!, true));
  }),
};

const reportLead: Endpoint = {
  path: `${BASE}/leads/:id/report`,
  method: 'post',
  handler: withPartner(async (req, partner) => {
    const a = await mine(req, partner);
    if (!a) return fail('not-found', 'Lead not found.');
    if ((a.badLead as Row)?.reason)
      return fail('already-reported', 'You have already reported this lead.');
    const s = await marketSettings(req.payload);
    if (new Date(String(a.deliveredAt)).getTime() + s.badLeadReportHours * 3600000 < Date.now()) {
      return fail(
        'report-window-closed',
        `Leads can be reported within ${s.badLeadReportHours} hours of receiving them.`,
      );
    }
    const b = await body(req);
    const reason = BAD_LEAD_REASONS.find((r) => r.value === b.reason);
    if (!reason) return fail('validation', 'Pick a reason.', { reason: 'Required.' });
    const note = String(b.note ?? '')
      .trim()
      .slice(0, 1000);
    if (!reason.auto && note.length < 5)
      return fail('validation', 'Tell us briefly what happened.', {
        note: 'Required for this reason.',
      });

    // Clear cases are credited automatically, within the package's allowance.
    let decision: 'pending' | 'credited' = 'pending';
    let decisionNote: string | null = null;
    const subId = idOf(a.subscription);
    let withinAllowance = Boolean(subId);
    if (subId) {
      const sub = (await req.payload.findByID({
        collection: 'partner-subscriptions',
        id: subId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as Row;
      const cap = Math.floor(
        (Number(sub.leadsTotal ?? 0) * Number(sub.badLeadAllowancePct ?? 0)) / 100,
      );
      withinAllowance = Number(sub.leadsCredited ?? 0) < cap;
    }
    if (reason.value === 'duplicate') {
      const dup = await db(req).execute(sql`
        SELECT 1 FROM lead_allocations WHERE partner_id = ${Number(partner.id)} AND id <> ${Number(a.id)}
          AND customer_phone = ${String(a.customerPhone ?? '')} AND delivered_at < ${String(a.deliveredAt)} LIMIT 1`);
      if ((dup.rows ?? []).length && withinAllowance) {
        decision = 'credited';
        decisionNote =
          'Checked: you had already received this customer. The lead is returned to your package.';
      }
    }
    if (reason.value === 'wrong-number' && Number(a.contactCount ?? 0) >= 3 && withinAllowance) {
      decision = 'credited';
      decisionNote =
        'Three call attempts recorded over at least 30 minutes. The lead is returned to your package.';
    }
    await req.payload.update({
      collection: 'lead-allocations',
      id: Number(a.id),
      data: {
        badLead: {
          reason: reason.value,
          note: note || null,
          reportedAt: new Date().toISOString(),
          decision,
          decisionNote,
          autoDecided: decision === 'credited',
          decidedAt: decision === 'credited' ? new Date().toISOString() : null,
        },
      } as never,
      depth: 0,
      overrideAccess: true,
    });
    if (decision === 'pending') {
      alertStaff(req.payload, partner.id, {
        title: `Bad-lead report: ${partner.businessName}`,
        body: `${reason.label}${note ? `: ${note}` : ''}`,
        url: adminUrl('lead-allocations', Number(a.id)),
        tag: `badlead-${a.id}`,
      });
    }
    // Notifying, the ledger and the package's counts follow from the allocation's own hook.
    return ok(await leadOut(req, (await mine(req, partner))!, true), 201);
  }),
};

export const leadEndpoints: Endpoint[] = [
  listLeads,
  getLead,
  updateLead,
  addNote,
  recordContact,
  reportLead,
];
