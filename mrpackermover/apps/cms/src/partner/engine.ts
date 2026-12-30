import { sql } from '@payloadcms/db-postgres';
import type { CollectionAfterChangeHook, CollectionBeforeChangeHook, Payload } from 'payload';
import { classifyLead } from '../fields/lead-classification.js';
import { ROUTING_STAGES } from '../components/dashboard/lead-status.js';
import { MAX_PARTNERS_PER_LEAD } from './constants.js';
import { demandByCity, minimumsToday, shortCities } from './desk.js';
import { ledger } from './ledger.js';
import { alertStaff } from './staff-alerts.js';
import { notifyPartner } from './notify.js';
import { keepRuleCities, marketSettings, type KeepRule, type MarketSettings } from './settings.js';
import { StaffError } from './staff-error.js';
import { ID_NOTICES } from './identity.js';

/**
 * The partner marketplace engine: which leads are sold, to whom, and the bookkeeping.
 *
 * SAFETY (the website and CRM must never be affected):
 *   - It only runs AFTER a lead is saved, on a timer, and inside try/catch: a failure here
 *     means "not sold yet", never a lost lead or a slow quote form.
 *   - It never re-saves a whole lead. Its own lead fields (marketStatus, marketReason…) are
 *     written with one targeted UPDATE, so it can never undo a change someone else made.
 *   - Giving leads is serialised in this process (one at a time), and the database refuses
 *     a third partner on a lead (unique lead+slot) or the same partner twice.
 *   - With the marketplace switched off it sells nothing (staff can still give by hand).
 */

type Id = number | string;
type Row = Record<string, unknown>;
const idOf = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'object')
    return (v as { id?: unknown }).id == null ? null : String((v as { id: unknown }).id);
  return String(v);
};
const db = (payload: Payload) =>
  (
    payload.db as unknown as {
      drizzle: { execute: (q: unknown) => Promise<{ rows?: Row[]; rowCount?: number | null }> };
    }
  ).drizzle;

/* ── One at a time ────────────────────────────────────────────────────────── */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work, work);
  chain = run.catch(() => undefined);
  return run;
}

/* ── Keep it, or give it to partners too? ─────────────────────────────────── */

export type Verdict =
  | { status: 'held' | 'not-sellable'; reason: string }
  | { status: 'kept'; reason: string; keep: string | null; rule: string }
  | { status: 'sellable'; reason: string; rule: string };

const ENGAGED_OK = new Set<string>(ROUTING_STAGES as readonly string[]);
const CLOSED_NEVER = new Set(['won', 'invalid', 'duplicate']);

/** Does a "Leads we keep" row cover this lead? Empty conditions mean "any". */
export function keepRuleFits(rule: KeepRule, lead: Row): boolean {
  if (rule.enabled === false) return false;
  const cities = keepRuleCities(rule.cities);
  if (cities.length && !cities.includes(String(idOf(lead.pickupCity)))) return false;
  // "Came from" and "connection" are alternatives: a lead matching either counts.
  const sources = rule.sources ?? [];
  const conn = rule.connection?.trim().toLowerCase() ?? '';
  if (sources.length || conn) {
    const bySource = sources.includes(String(lead.source));
    const byConn =
      conn !== '' &&
      String(lead.sourceDetail ?? '')
        .toLowerCase()
        .includes(conn);
    if (!bySource && !byConn) return false;
  }
  if (rule.moveKinds?.length && !rule.moveKinds.includes(String(lead.moveKind))) return false;
  return true;
}

/**
 * Pure: the decision for one lead, with a reason a person can read.
 *
 * `keptToday(ruleId)` is how many leads that keep rule has already kept today (not
 * counting this one), so "the first 20 Noida leads a day" keeps 20 and passes on the 21st.
 * A lead kept once stays kept (`lead.marketKeep`), whatever the count says later.
 */
export function verdictFor(
  lead: Row,
  s: MarketSettings,
  now = new Date(),
  soldBefore = false,
  keptToday: (ruleId: string) => number = () => 0,
): Verdict {
  const mode = String(lead.marketMode ?? 'auto');
  if (mode === 'hold') return { status: 'held', reason: 'Staff chose "Keep for our team".' };
  if (lead.marketOptOut)
    return { status: 'not-sellable', reason: 'The customer asked not to be shared.' };
  if (!s.enabled && mode !== 'sell-now')
    return { status: 'not-sellable', reason: 'Giving leads to partners is switched off.' };
  const status = String(lead.status ?? 'new');
  if (CLOSED_NEVER.has(status)) return { status: 'not-sellable', reason: `The lead is ${status}.` };
  if (!lead.moveKind || lead.moveKind === 'other')
    return { status: 'not-sellable', reason: 'Kind of move unknown.' };
  if (!idOf(lead.pickupCity))
    return { status: 'not-sellable', reason: 'Pickup city not recognised.' };
  if (
    !/^[6-9]\d{9}$/.test(
      String(lead.phone ?? '')
        .replace(/\D/g, '')
        .slice(-10),
    )
  ) {
    return { status: 'not-sellable', reason: 'Phone number does not look valid.' };
  }
  if (lead.moveDate && new Date(String(lead.moveDate)).getTime() < now.getTime() - 86400000) {
    return { status: 'not-sellable', reason: 'The move date has passed.' };
  }
  if (s.neverSellAccountCustomers && idOf(lead.customer)) {
    return { status: 'not-sellable', reason: 'From a customer signed in to their account.' };
  }
  if (soldBefore)
    return {
      status: 'not-sellable',
      reason: 'This customer was already given to partners recently.',
    };

  if (mode === 'sell-now')
    return {
      status: 'sellable',
      reason: 'Staff chose "Give to partners now".',
      rule: 'Staff: give now',
    };

  const ageH = (now.getTime() - new Date(String(lead.createdAt)).getTime()) / 3600000;
  if (ageH > s.staleAfterHours)
    return { status: 'not-sellable', reason: `Older than ${s.staleAfterHours} hours.` };

  // Is it one of the leads we keep?
  const fits = s.keepRules.filter((r) => keepRuleFits(r, lead));
  let kept: { rule: KeepRule | null; reason: string } | null = null;
  const already = fits.find((r) => r.id === lead.marketKeep);
  if (already) kept = { rule: already, reason: `Kept for our team: ${already.label}.` };
  else {
    for (const r of fits) {
      const n = keptToday(r.id);
      if (!r.dailyLimit) {
        kept = { rule: r, reason: `Kept for our team: ${r.label}.` };
        break;
      }
      if (n < r.dailyLimit) {
        kept = {
          rule: r,
          reason: `Kept for our team: ${r.label} (${n + 1} of ${r.dailyLimit} today).`,
        };
        break;
      }
    }
  }
  if (!kept && !fits.length && s.otherLeads === 'keep') {
    kept = { rule: null, reason: 'Kept for our team ("All other leads" is set to keep).' };
  }

  if (kept) {
    if (status === 'lost' && s.sellLostKept) {
      return { status: 'sellable', reason: 'Our team marked it Lost.', rule: 'Lost by our team' };
    }
    return {
      status: 'kept',
      reason: kept.reason,
      keep: kept.rule?.id ?? null,
      rule: kept.rule?.label ?? 'All other leads',
    };
  }

  // For partners - unless our team is already working on it (it found no partner when it
  // came in, and someone has picked it up since).
  if (status !== 'lost' && !ENGAGED_OK.has(status)) {
    return { status: 'not-sellable', reason: 'Our team is already working on it.' };
  }
  const full = fits[0];
  return full
    ? {
        status: 'sellable',
        reason: `${full.label}: we already kept ${full.dailyLimit} today.`,
        rule: full.label,
      }
    : {
        status: 'sellable',
        reason: status === 'lost' ? 'Our team marked it Lost.' : 'Not one of the leads we keep.',
        rule: 'All other leads',
      };
}

/* ── Who can take it ──────────────────────────────────────────────────────── */

interface Candidate {
  partnerId: number;
  subscriptionId: number;
  why: string;
  deficit: number;
  lastAt: number;
  /** The package has a daily minimum and has not reached it today: served first. */
  belowMin: boolean;
}

export const istDayStart = (now = new Date()): Date => {
  const ist = new Date(now.getTime() + 5.5 * 3600000);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 3600000);
};

/**
 * Each partner's daily minimum right now: the "Minimum leads a day" of every package they
 * have running, added up, and never more than the leads those packages have left. While it
 * is above 0 the partner cannot pause leads or set their own daily limit below it.
 */
export async function dailyMinimums(
  payload: Payload,
  partnerIds: (number | string)[],
): Promise<Map<number, number>> {
  const ids = [...new Set(partnerIds.map(Number).filter(Number.isFinite))];
  if (!ids.length) return new Map();
  const res = await db(payload)
    .execute(
      sql`
    SELECT s.partner_id AS pid,
           SUM(LEAST(COALESCE(s.daily_lead_min, 0),
                     GREATEST(0, COALESCE(s.leads_total, 0) + COALESCE(s.leads_credited, 0)
                                 + COALESCE(s.extra_leads, 0) - COALESCE(s.leads_delivered, 0)))) AS min
      FROM partner_subscriptions s
     WHERE s.partner_id IN ${ids} AND s.status = 'active' AND s.ends_at > now()
       AND COALESCE(s.daily_lead_min, 0) > 0
     GROUP BY s.partner_id`,
    )
    .catch(() => ({ rows: [] as Row[] }));
  return new Map((res.rows ?? []).map((r) => [Number(r.pid), Number(r.min ?? 0)]));
}

/**
 * Partners who can take this lead now, best first: packages below today's minimum first,
 * then the package furthest behind its pace, then whoever waited longest.
 */
export async function candidatesFor(
  payload: Payload,
  lead: Row,
  exclude: Set<string>,
): Promise<Candidate[]> {
  const city = Number(idOf(lead.pickupCity));
  const kind = String(lead.moveKind);
  const phone = String(lead.phone ?? '')
    .replace(/\D/g, '')
    .slice(-10);
  const now = new Date();
  const dayStart = istDayStart(now);

  const subs = (
    await payload.find({
      collection: 'partner-subscriptions',
      where: {
        and: [
          { status: { equals: 'active' } },
          { startsAt: { less_than_equal: now.toISOString() } },
          { endsAt: { greater_than: now.toISOString() } },
          { moveKinds: { in: [kind] } },
          { cities: { in: [city] } },
        ],
      } as never,
      depth: 0,
      limit: 1000,
      pagination: false,
      overrideAccess: true,
    })
  ).docs as unknown as Row[];
  if (!subs.length) return [];

  const partnerIds = [...new Set(subs.map((s) => Number(idOf(s.partner))))];
  const partners = (
    await payload.find({
      collection: 'partners',
      where: { and: [{ id: { in: partnerIds } }, { status: { equals: 'verified' } }] } as never,
      depth: 0,
      limit: 1000,
      pagination: false,
      overrideAccess: true,
    })
  ).docs as unknown as Row[];
  const okPartner = new Map(
    partners
      // The package they paid for decides the city and kind (checked in the query above);
      // their profile's cities only decide which packages the app offers them.
      .filter((p) => !p.paused)
      .map((p) => [Number(p.id), p]),
  );

  // Counts: per subscription (delivered, credited, today) and per partner (today, last,
  // this customer's phone in the last 30 days).
  const subIds = subs.map((s) => Number(s.id));
  const stats = await db(payload).execute(sql`
    SELECT subscription_id AS sid,
           COUNT(*) FILTER (WHERE status = 'active' AND source <> 'free') AS delivered,
           COUNT(*) FILTER (WHERE bad_lead_decision = 'credited') AS credited,
           COUNT(*) FILTER (WHERE status = 'active' AND delivered_at >= ${dayStart.toISOString()}) AS today
      FROM lead_allocations WHERE subscription_id IN ${subIds} GROUP BY subscription_id`);
  const bySub = new Map((stats.rows ?? []).map((r) => [Number(r.sid), r]));
  if (!okPartner.size) return [];
  const pstats = await db(payload).execute(sql`
    SELECT partner_id AS pid,
           COUNT(*) FILTER (WHERE status = 'active' AND delivered_at >= ${dayStart.toISOString()}) AS today,
           MAX(delivered_at) AS last,
           BOOL_OR(customer_phone = ${phone} AND delivered_at >= ${new Date(now.getTime() - 30 * 86400000).toISOString()}) AS seen
      FROM lead_allocations WHERE partner_id IN ${[...okPartner.keys()]} GROUP BY partner_id`);
  const byPartner = new Map((pstats.rows ?? []).map((r) => [Number(r.pid), r]));
  const minimums = await dailyMinimums(payload, [...okPartner.keys()]);

  const best = new Map<number, Candidate>();
  for (const s of subs) {
    const pid = Number(idOf(s.partner));
    const p = okPartner.get(pid);
    if (!p || exclude.has(String(pid))) continue;
    const ps = byPartner.get(pid);
    if (ps?.seen) continue;
    // Their own daily limit, but never below what their packages promise a day.
    const cap = p.dailyLeadCap ? Math.max(Number(p.dailyLeadCap), minimums.get(pid) ?? 0) : 0;
    if (cap && Number(ps?.today ?? 0) >= cap) continue;
    const st = bySub.get(Number(s.id));
    const delivered = Number(st?.delivered ?? 0);
    const credited = Number(st?.credited ?? 0);
    const remaining = Number(s.leadsTotal ?? 0) + credited + Number(s.extraLeads ?? 0) - delivered;
    if (remaining <= 0) continue;
    if (s.maxPerDay && Number(st?.today ?? 0) >= Number(s.maxPerDay)) continue;
    // Pace: how far behind the package is, so a package bought weeks ago is not starved.
    const start = new Date(String(s.startsAt)).getTime();
    const end = new Date(String(s.endsAt)).getTime();
    const share = Math.min(1, Math.max(0, (now.getTime() - start) / Math.max(1, end - start)));
    const deficit = (Number(s.leadsTotal ?? 0) + credited) * share - delivered;
    const lastAt = ps?.last ? new Date(String(ps.last)).getTime() : 0;
    const todayMin = Math.min(Number(s.dailyLeadMin ?? 0), remaining);
    const todayGot = Number(st?.today ?? 0);
    const belowMin = todayMin > 0 && todayGot < todayMin;
    const cand: Candidate = {
      partnerId: pid,
      subscriptionId: Number(s.id),
      deficit,
      lastAt,
      belowMin,
      why: `Package ${s.orderNumber ?? s.id}: ${remaining} leads left, ${belowMin ? `below today's minimum (${todayGot} of ${todayMin}), ` : ''}${deficit >= 0 ? `${deficit.toFixed(1)} behind pace` : 'ahead of pace'}; last lead ${lastAt ? new Date(lastAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'never'}.`,
    };
    // A partner with several packages: one below today's minimum first, else the one
    // ending soonest.
    const prev = best.get(pid);
    if (!prev) best.set(pid, cand);
    else if (cand.belowMin !== prev.belowMin) {
      if (cand.belowMin) best.set(pid, cand);
    } else {
      const prevEnd = new Date(
        String(subs.find((x) => Number(x.id) === prev.subscriptionId)?.endsAt),
      ).getTime();
      if (end < prevEnd) best.set(pid, { ...cand, deficit: Math.max(cand.deficit, prev.deficit) });
    }
  }
  return [...best.values()].sort(
    (a, b) =>
      Number(b.belowMin) - Number(a.belowMin) || b.deficit - a.deficit || a.lastAt - b.lastAt,
  );
}

/* ── Giving a lead ────────────────────────────────────────────────────────── */

async function activeAllocations(payload: Payload, leadId: Id): Promise<Row[]> {
  return (
    await payload.find({
      collection: 'lead-allocations',
      where: { lead: { equals: leadId } } as never,
      depth: 0,
      limit: 20,
      pagination: false,
      overrideAccess: true,
    })
  ).docs as unknown as Row[];
}

/** Write the engine's own fields on a lead (targeted; never a whole-lead save). */
async function setLeadMarket(
  payload: Payload,
  leadId: Id,
  v: { status: string; reason: string; rule?: string | null; keep?: string | null },
) {
  // `market_keep` remembers which keep rule kept the lead (it counts towards that rule's
  // number for the day, and stays kept). Only ever set, never cleared here.
  await db(payload).execute(sql`
    UPDATE leads SET market_status = ${v.status}, market_reason = ${v.reason.slice(0, 500)},
      market_rule = ${v.rule ?? null}, market_checked_at = ${new Date().toISOString()}
      ${v.keep ? sql`, market_keep = ${v.keep}` : sql``}
    WHERE id = ${Number(leadId)}`);
}

/** How many leads each keep rule has kept today (IST), not counting `leadId`. */
async function keptTodayCounts(payload: Payload, leadId: Id): Promise<Map<string, number>> {
  const res = await db(payload).execute(sql`
    SELECT market_keep AS k, COUNT(*) AS n FROM leads
     WHERE market_keep IS NOT NULL AND created_at >= ${istDayStart().toISOString()}
       AND id <> ${Number(leadId)}
     GROUP BY market_keep`);
  return new Map((res.rows ?? []).map((r) => [String(r.k), Number(r.n)]));
}

/** Look at one lead now: classify if needed, decide, and give it to partners if it is for sale. */
export function runForLead(payload: Payload, leadId: Id): Promise<string> {
  return serial(async () => {
    let lead = (await payload.findByID({
      collection: 'leads',
      id: leadId,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Row;
    if (!lead) return 'missing';
    if (!lead.moveKind) {
      await classifyLead(payload, lead as never);
      lead = (await payload.findByID({
        collection: 'leads',
        id: leadId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as Row;
    }
    const s = await marketSettings(payload);
    const allocs = await activeAllocations(payload, leadId);
    const active = allocs.filter((a) => a.status === 'active');
    const phone = String(lead.phone ?? '')
      .replace(/\D/g, '')
      .slice(-10);
    // A customer given to partners in the last 30 days (another lead) is not sold again.
    const prior = await db(payload).execute(sql`
      SELECT 1 FROM lead_allocations WHERE customer_phone = ${phone} AND lead_id <> ${Number(leadId)}
        AND delivered_at >= ${new Date(Date.now() - 30 * 86400000).toISOString()} LIMIT 1`);
    const kept = await keptTodayCounts(payload, leadId);
    let verdict = verdictFor(
      lead,
      s,
      new Date(),
      (prior.rows ?? []).length > 0,
      (id) => kept.get(id) ?? 0,
    );

    // A lead we would keep goes to partners still below today's package minimum, when staff
    // switched that on. Only a fresh lead nobody has worked yet, and only to those partners;
    // it does not count towards the keep rule's number for the day.
    let onlyBelowMin = false;
    if (
      verdict.status === 'kept' &&
      s.fillDailyMinimums &&
      !lead.marketKeep &&
      !active.length &&
      ENGAGED_OK.has(String(lead.status ?? 'new'))
    ) {
      const exclude = new Set(allocs.map((a) => String(idOf(a.partner))));
      if ((await candidatesFor(payload, lead, exclude)).some((c) => c.belowMin)) {
        onlyBelowMin = true;
        verdict = {
          status: 'sellable',
          reason: `${verdict.reason.replace(/\.$/, '')}, but a partner is below today's lead minimum.`,
          rule: 'Daily minimum',
        };
      }
    }

    if (verdict.status !== 'sellable') {
      // Already with partners: keep saying so, whatever the rules say now.
      if (active.length) {
        await setLeadMarket(payload, leadId, {
          status: 'offered',
          reason: `With ${active.length} partner(s).`,
          rule: String(lead.marketRule ?? '') || null,
        });
        return 'offered';
      }
      await setLeadMarket(payload, leadId, {
        status: verdict.status,
        reason: verdict.reason,
        rule: 'rule' in verdict ? verdict.rule : null,
        keep: verdict.status === 'kept' ? verdict.keep : null,
      });
      return verdict.status;
    }

    const need = s.maxPartnersPerLead - active.length;
    if (need <= 0) {
      await setLeadMarket(payload, leadId, {
        status: 'offered',
        reason: `With ${active.length} partner(s).`,
        rule: verdict.rule,
      });
      return 'offered';
    }
    const exclude = new Set(allocs.map((a) => String(idOf(a.partner))));
    const cands = (await candidatesFor(payload, lead, exclude))
      .filter((c) => !onlyBelowMin || c.belowMin)
      .slice(0, need);
    let given = 0;
    for (const c of cands) {
      try {
        await giveLead(payload, {
          lead,
          partnerId: c.partnerId,
          subscriptionId: c.subscriptionId,
          source: 'rule',
          ruleName: verdict.rule,
          why: c.why,
        });
        given += 1;
      } catch (error) {
        payload.logger.warn(
          { err: error, lead: leadId, partner: c.partnerId },
          'marketplace: could not give lead',
        );
      }
    }
    const total = active.length + given;
    await setLeadMarket(
      payload,
      leadId,
      total
        ? {
            status: 'offered',
            reason: `With ${total} partner(s). ${verdict.reason}`,
            rule: verdict.rule,
          }
        : {
            status: 'unsold',
            reason: `For partners (${verdict.reason}) but none has a package with leads left for this city and kind of move.`,
            rule: verdict.rule,
          },
    );
    return total ? 'offered' : 'unsold';
  });
}

/** Create the allocation (rule-made). Slot and limits are enforced by the database. */
async function giveLead(
  payload: Payload,
  a: {
    lead: Row;
    partnerId: number;
    subscriptionId: number | null;
    source: 'rule' | 'admin' | 'free';
    ruleName?: string | null;
    why?: string;
    givenBy?: Id | null;
  },
): Promise<void> {
  const taken = new Set(
    (await activeAllocations(payload, a.lead.id as Id)).map((x) => Number(x.slot)),
  );
  const slot = [1, 2].find((n) => !taken.has(n));
  if (!slot) throw new Error('This lead is already with 2 partners.');
  await payload.create({
    collection: 'lead-allocations',
    data: {
      lead: a.lead.id,
      partner: a.partnerId,
      subscription: a.subscriptionId,
      source: a.source,
      ruleName: a.ruleName ?? null,
      why: a.why ?? null,
      givenBy: a.givenBy ?? null,
      slot,
      status: 'active',
      stage: 'new',
      deliveredAt: new Date().toISOString(),
      customerPhone: String(a.lead.phone ?? '')
        .replace(/\D/g, '')
        .slice(-10),
    } as never,
    overrideAccess: true,
    context: { marketEngine: true },
  });
}

/**
 * Staff creating an allocation by hand ("give to partner"): check everything and fill in
 * the slot, package, source and delivery time, or explain why it can't be done.
 */
export const prepareManualAllocation: CollectionBeforeChangeHook = async ({
  data,
  originalDoc,
  operation,
  req,
}) => {
  if (!data) return data;
  if (operation === 'update') {
    // Taking back.
    if (data.status === 'revoked' && originalDoc?.status !== 'revoked') {
      data.slot = null;
      data.revokedAt = new Date().toISOString();
      data.revokedBy = req.user?.id ?? null;
    }
    // Deciding a bad-lead report.
    const dec = data.badLead?.decision;
    if (
      dec &&
      dec !== originalDoc?.badLead?.decision &&
      (dec === 'credited' || dec === 'rejected')
    ) {
      data.badLead.decidedAt = new Date().toISOString();
      data.badLead.decidedBy = req.user?.id ?? null;
      if (req.user) data.badLead.autoDecided = false;
    }
    return data;
  }
  if (req.context?.marketEngine) return data;
  // Hand-made by staff.
  const payload = req.payload;
  const lead = (await payload.findByID({
    collection: 'leads',
    id: idOf(data.lead)!,
    depth: 0,
    overrideAccess: true,
  })) as unknown as Row;
  const partner = (await payload.findByID({
    collection: 'partners',
    id: idOf(data.partner)!,
    depth: 0,
    overrideAccess: true,
  })) as unknown as Row;
  if (!lead || !partner) throw new StaffError('Pick a lead and a partner.');
  if (partner.status !== 'verified')
    throw new StaffError(`${partner.businessName} is not verified (status: ${partner.status}).`);
  const allocs = await activeAllocations(payload, lead.id as Id);
  if (allocs.some((x) => idOf(x.partner) === String(partner.id)))
    throw new StaffError(`${partner.businessName} already has this lead.`);
  const taken = new Set(allocs.filter((x) => x.status === 'active').map((x) => Number(x.slot)));
  const slot = [1, 2].find((n) => !taken.has(n));
  if (!slot)
    throw new StaffError('This lead is already with 2 partners. Take it back from one first.');
  const free = Boolean(data.free);
  let subscriptionId = idOf(data.subscription);
  if (!free && !subscriptionId) {
    if (!lead.moveKind) await classifyLead(payload, lead as never);
    const fresh = (await payload.findByID({
      collection: 'leads',
      id: lead.id as Id,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Row;
    const cands = await candidatesFor(payload, fresh, new Set());
    const mine = cands.find((c) => c.partnerId === Number(partner.id));
    if (!mine) {
      throw new StaffError(
        `${partner.businessName} has no active package with leads left for this lead's city and kind of move. Tick "Free" to give it anyway.`,
      );
    }
    subscriptionId = String(mine.subscriptionId);
    data.why = `Given by staff. ${mine.why}`;
  }
  data.subscription = free ? null : Number(subscriptionId);
  data.source = free ? 'free' : 'admin';
  data.givenBy = req.user?.id ?? null;
  data.slot = slot;
  data.status = 'active';
  data.stage = data.stage ?? 'new';
  data.deliveredAt = new Date().toISOString();
  data.customerPhone = String(lead.phone ?? '')
    .replace(/\D/g, '')
    .slice(-10);
  return data;
};

/** Refresh a package's delivered/credited counts and active/exhausted status. */
export async function refreshSubscription(
  payload: Payload,
  subscriptionId: Id | null,
): Promise<void> {
  if (!subscriptionId) return;
  // `before` is read from the snapshot the UPDATE starts from, so the change is visible.
  const res = await db(payload).execute(sql`
    WITH before AS (SELECT status FROM partner_subscriptions WHERE id = ${Number(subscriptionId)})
    UPDATE partner_subscriptions s SET
      leads_delivered = c.delivered, leads_credited = c.credited,
      status = CASE
        WHEN s.status IN ('active', 'exhausted') AND s.ends_at > now() THEN
          (CASE WHEN COALESCE(s.leads_total,0) + c.credited + COALESCE(s.extra_leads,0) - c.delivered <= 0
                THEN 'exhausted' ELSE 'active' END)::enum_partner_subscriptions_status
        ELSE s.status END
    FROM (SELECT COUNT(*) FILTER (WHERE status = 'active' AND source <> 'free') AS delivered,
                 COUNT(*) FILTER (WHERE bad_lead_decision = 'credited') AS credited
            FROM lead_allocations WHERE subscription_id = ${Number(subscriptionId)}) c
    WHERE s.id = ${Number(subscriptionId)}
    RETURNING s.status, s.partner_id, s.package_name, (SELECT status FROM before) AS was`);
  const r = res.rows?.[0];
  if (r && r.was === 'active' && r.status === 'exhausted') {
    await notifyPartner(payload, r.partner_id as number, {
      type: 'package-ended',
      title: 'All leads delivered',
      body: `${r.package_name}: every lead has been delivered. Buy a new package to keep receiving leads.`,
      data: { orderId: Number(subscriptionId) },
    }).catch(() => undefined);
  }
}

/** After an allocation is created or changed: notify, record, recount. */
export const afterAllocationChange: CollectionAfterChangeHook = ({
  doc,
  previousDoc,
  operation,
  req,
}) => {
  const payload = req.payload;
  const by = req.user
    ? { id: req.user.id, name: String((req.user as { name?: string }).name ?? '') }
    : null;
  const partnerId = idOf(doc.partner);
  const leadId = idOf(doc.lead);
  const subId = idOf(doc.subscription);
  setImmediate(() => {
    void (async () => {
      if (operation === 'create') {
        const lead = (await payload.findByID({
          collection: 'leads',
          id: leadId!,
          depth: 0,
          overrideAccess: true,
        })) as unknown as Row;
        const from = String(lead?.pickup ?? '').split(',')[0];
        const to = lead?.dropLocation ? ` to ${String(lead.dropLocation).split(',')[0]}` : '';
        await notifyPartner(payload, partnerId, {
          type: 'new-lead',
          title: `New lead: ${String(lead?.service || 'Moving')}`,
          body: `${from}${to}${lead?.moveDate ? ` · ${new Date(String(lead.moveDate)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}`,
          data: { leadId: doc.id },
        });
        await ledger(payload, {
          partner: partnerId,
          lead: leadId,
          allocation: doc.id,
          subscription: subId,
          event: doc.source === 'free' ? 'lead-given-free' : 'lead-given',
          note: doc.why ?? doc.ruleName ?? null,
          by,
        });
        if (doc.source !== 'rule')
          await setLeadMarket(payload, leadId!, {
            status: 'offered',
            reason: 'Given to a partner by staff.',
            rule: null,
          });
      } else {
        if (doc.status === 'revoked' && previousDoc?.status !== 'revoked') {
          await notifyPartner(payload, partnerId, {
            type: 'lead-taken-back',
            title: 'A lead was taken back',
            body: String(doc.revokeReason || 'It has been returned to your package.'),
            data: { leadId: doc.id },
          });
          await ledger(payload, {
            partner: partnerId,
            lead: leadId,
            allocation: doc.id,
            subscription: subId,
            event: 'lead-taken-back',
            note: doc.revokeReason ?? null,
            by,
          });
          scheduleLead(payload, leadId!);
        }
        const dec = doc.badLead?.decision;
        if (
          dec &&
          dec !== previousDoc?.badLead?.decision &&
          (dec === 'credited' || dec === 'rejected')
        ) {
          await notifyPartner(payload, partnerId, {
            type: 'bad-lead-decided',
            title: dec === 'credited' ? 'Bad lead credited' : 'Bad-lead report not credited',
            body: String(
              doc.badLead?.decisionNote ||
                (dec === 'credited' ? 'The lead was returned to your package.' : ''),
            ),
            data: { leadId: doc.id },
          });
          await ledger(payload, {
            partner: partnerId,
            lead: leadId,
            allocation: doc.id,
            subscription: subId,
            event: dec === 'credited' ? 'bad-lead-credited' : 'bad-lead-rejected',
            note: doc.badLead?.decisionNote ?? null,
            by,
          });
        }
      }
      await refreshSubscription(payload, subId);
    })().catch((e) => payload.logger.warn({ err: e }, 'marketplace: allocation follow-up failed'));
  });
  return doc;
};

/* ── Scheduling ───────────────────────────────────────────────────────────── */

const pendingLeads = new Map<string, ReturnType<typeof setTimeout>>();
/** Look at a lead shortly (after its classification has run). De-duplicated. */
export function scheduleLead(payload: Payload, leadId: Id, delayMs = 2500): void {
  const key = String(leadId);
  const prev = pendingLeads.get(key);
  if (prev) clearTimeout(prev);
  pendingLeads.set(
    key,
    setTimeout(() => {
      pendingLeads.delete(key);
      runForLead(payload, leadId).catch((e) =>
        payload.logger.warn({ err: e, lead: leadId }, 'marketplace: run failed'),
      );
    }, delayMs),
  );
}

let kickTimer: ReturnType<typeof setTimeout> | null = null;
/** Run a sweep soon (e.g. a package just became active: unsold leads may now fit). */
export function kickEngine(payload: Payload, _why: string): void {
  if (kickTimer) return;
  kickTimer = setTimeout(() => {
    kickTimer = null;
    sweep(payload).catch((e) => payload.logger.warn({ err: e }, 'marketplace: sweep failed'));
  }, 1500);
}

/**
 * The regular sweep (every 5 minutes from the systemd timer, and after a package is
 * activated): leads waiting for their sell time or unsold, packages that ended, unpaid
 * orders, and "package ending" reminders.
 */
let minimumAlertDay = '';

export async function sweep(payload: Payload): Promise<Record<string, number>> {
  const out = {
    checked: 0,
    offered: 0,
    expired: 0,
    cancelled: 0,
    reminded: 0,
    profileReminders: 0,
  };
  const s = await marketSettings(payload, true);

  // Signed up a day ago (within the last week) and still no ID number: one reminder, since
  // they need it to buy a package. The notification itself marks it as sent.
  const noId = await db(payload).execute(sql`
    SELECT p.id FROM partners p
     WHERE p.created_at < now() - interval '24 hours' AND p.created_at > now() - interval '7 days'
       AND COALESCE(p.gst_number, '') = '' AND COALESCE(p.pan_number, '') = ''
       AND COALESCE(p.aadhaar_last4, '') = ''
       AND NOT EXISTS (SELECT 1 FROM partner_notifications n
                        WHERE n.partner_id = p.id AND n.title = ${ID_NOTICES.reminder.title})
     LIMIT 50`);
  for (const r of noId.rows ?? []) {
    await notifyPartner(payload, r.id as number, {
      type: 'account',
      ...ID_NOTICES.reminder,
      data: { screen: 'profile' },
    }).catch(() => undefined);
    out.profileReminders += 1;
  }

  // From 5 PM (IST), once a day: tell the team which packages are behind today's minimum,
  // so they can give leads by hand before the day ends. The list is on the Partner desk.
  const istNow = new Date(Date.now() + 5.5 * 3600000);
  const istDayKey = istNow.toISOString().slice(0, 10);
  if (istNow.getUTCHours() >= 17 && minimumAlertDay !== istDayKey) {
    minimumAlertDay = istDayKey;
    const behind = (await minimumsToday(payload).catch(() => [])).filter((m) => m.behind);
    if (behind.length) {
      alertStaff(payload, null, {
        title: `${behind.length} partner${behind.length === 1 ? ' is' : 's are'} behind today's lead minimum`,
        body: behind
          .slice(0, 4)
          .map((m) => `${m.partner}: ${m.today} of ${m.minimum}`)
          .join(' · '),
        url: '/admin/partner-desk',
        tag: `daily-minimum-${istDayKey}`,
      });
    }
    // Cities where partners get fewer leads than their packages need: bring in more
    // enquiries there (ads, keep fewer for us). The same list as the desk's "Short" tags.
    const short = shortCities(await demandByCity(payload).catch(() => []));
    if (short.length) {
      alertStaff(payload, null, {
        title: `Partners need more leads in ${short.length} cit${short.length === 1 ? 'y' : 'ies'}`,
        body: short
          .slice(0, 4)
          .map((c) => `${c.city}: need ${c.perDay} a day, getting ${c.givenADay}`)
          .join(' · '),
        url: '/admin/partner-desk',
        tag: `cities-short-${istDayKey}`,
      });
    }
  }
  const since = new Date(Date.now() - Math.max(s.staleAfterHours, 1) * 3600000).toISOString();

  // Recent leads the engine may still act on.
  const leads = await db(payload).execute(sql`
    SELECT id FROM leads
     WHERE created_at >= ${since}
       AND COALESCE(market_mode, 'auto') <> 'hold'
       AND (market_status IS NULL OR market_status IN ('not-checked', 'kept', 'unsold', 'not-sellable', 'offered'))
     ORDER BY created_at ASC LIMIT 500`);
  for (const r of leads.rows ?? []) {
    const res = await runForLead(payload, r.id as number);
    out.checked += 1;
    if (res === 'offered') out.offered += 1;
  }

  // Packages past their end date.
  const ended = await db(payload).execute(sql`
    UPDATE partner_subscriptions SET status = 'expired'
     WHERE status IN ('active', 'exhausted') AND ends_at <= now() RETURNING id, partner_id, package_name`);
  for (const r of ended.rows ?? []) {
    out.expired += 1;
    await notifyPartner(payload, r.partner_id as number, {
      type: 'package-ended',
      title: 'Your package has ended',
      body: `${r.package_name}: buy a new package to keep receiving leads.`,
      data: { orderId: r.id },
    }).catch(() => undefined);
  }

  // Unpaid orders.
  const cutoff = new Date(Date.now() - s.unpaidOrderDays * 86400000).toISOString();
  const cancelled = await db(payload).execute(sql`
    UPDATE partner_subscriptions SET status = 'cancelled'
     WHERE status = 'awaiting-payment' AND created_at < ${cutoff} RETURNING id`);
  out.cancelled = cancelled.rowCount ?? 0;

  // "Ending soon" reminders at 7 and 2 days, once each.
  for (const days of [7, 2] as const) {
    const tag = `${days}-days`;
    const soon = await db(payload).execute(sql`
      SELECT s.id, s.partner_id, s.package_name FROM partner_subscriptions s
       WHERE s.status = 'active' AND s.ends_at <= ${new Date(Date.now() + days * 86400000).toISOString()}
         AND NOT EXISTS (SELECT 1 FROM partner_subscriptions_reminded r WHERE r.parent_id = s.id AND r.value = ${tag})`);
    for (const r of soon.rows ?? []) {
      await notifyPartner(payload, r.partner_id as number, {
        type: 'package-ending',
        title: `Package ends in ${days} days`,
        body: `${r.package_name}: renew to keep receiving leads without a break.`,
        data: { orderId: r.id },
      }).catch(() => undefined);
      await db(payload).execute(
        sql`INSERT INTO partner_subscriptions_reminded (parent_id, value, "order") VALUES (${r.id}, ${tag}, 1)`,
      );
      out.reminded += 1;
    }
  }
  return out;
}

/* ── "What would these settings do?" ─────────────────────────────────────── */

export interface Simulation {
  days: number;
  leads: number;
  kept: number;
  toPartners: number;
  /** Of `toPartners`: no active package covers that city and kind of move right now. */
  noPartner: number;
  /** Of `kept`: our team has since marked them Lost, so they would go to partners then. */
  lostLater: number;
  notForPartners: number;
  keptBy: { label: string; n: number }[];
  reasons: { reason: string; n: number }[];
}

const istDay = (d: Date): string =>
  new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);

/**
 * Replays the last `days` days of leads in the order they came in, as if each were
 * arriving now with the CURRENT settings switched on. For the Partner desk, so a change to
 * "Leads we keep" can be judged before (and after) it is live.
 */
export async function simulate(payload: Payload, days = 7): Promise<Simulation> {
  const s = { ...(await marketSettings(payload, true)), enabled: true, staleAfterHours: 24 * 365 };
  const leads = (
    await payload.find({
      collection: 'leads',
      where: {
        createdAt: { greater_than_equal: new Date(Date.now() - days * 86400000).toISOString() },
      } as never,
      sort: 'createdAt',
      depth: 0,
      limit: 5000,
      pagination: false,
      overrideAccess: true,
    })
  ).docs as unknown as Row[];
  const pairs = await db(payload).execute(sql`
    SELECT DISTINCT r.locations_id AS city, k.value AS kind
      FROM partner_subscriptions s
      JOIN partner_subscriptions_rels r ON r.parent_id = s.id AND r.path = 'cities'
      JOIN partner_subscriptions_move_kinds k ON k.parent_id = s.id
     WHERE s.status = 'active' AND s.ends_at > now()`);
  const covered = new Set((pairs.rows ?? []).map((r) => `${r.city}|${r.kind}`));
  const counts = new Map<string, number>();
  const keptBy = new Map<string, number>();
  const reasons = new Map<string, number>();
  const out: Simulation = {
    days,
    leads: leads.length,
    kept: 0,
    toPartners: 0,
    noPartner: 0,
    lostLater: 0,
    notForPartners: 0,
    keptBy: [],
    reasons: [],
  };
  for (const lead of leads) {
    const at = new Date(String(lead.createdAt));
    const day = istDay(at);
    const v = verdictFor(
      { ...lead, status: 'new', marketKeep: null },
      s,
      at,
      false,
      (id) => counts.get(`${day}|${id}`) ?? 0,
    );
    if (v.status === 'kept') {
      out.kept += 1;
      if (v.keep) counts.set(`${day}|${v.keep}`, (counts.get(`${day}|${v.keep}`) ?? 0) + 1);
      keptBy.set(v.rule, (keptBy.get(v.rule) ?? 0) + 1);
      if (lead.status === 'lost' && s.sellLostKept) out.lostLater += 1;
    } else if (v.status === 'sellable') {
      out.toPartners += 1;
      if (!covered.has(`${idOf(lead.pickupCity)}|${lead.moveKind}`)) out.noPartner += 1;
    } else {
      out.notForPartners += 1;
      reasons.set(v.reason, (reasons.get(v.reason) ?? 0) + 1);
    }
  }
  const sorted = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]);
  out.keptBy = sorted(keptBy).map(([label, n]) => ({ label, n }));
  out.reasons = sorted(reasons).map(([reason, n]) => ({ reason, n }));
  return out;
}

export { MAX_PARTNERS_PER_LEAD };
