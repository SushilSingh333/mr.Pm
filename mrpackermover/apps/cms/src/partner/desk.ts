import { sql } from '@payloadcms/db-postgres';
import type { Payload } from 'payload';
import type { MaterialIcon } from '../components/icons/material.js';

/**
 * The Partner desk's numbers: what partners are waiting on us for, and where they want
 * leads. Read by the desk page (components/partners/PartnerDesk) and, for the total, by
 * the sidebar row. Each to-do's count and its link run the SAME condition, so the number
 * always matches the list it opens.
 */

type Row = Record<string, unknown>;
const db = (payload: Payload) =>
  (payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<{ rows?: Row[] }> } })
    .drizzle;

export interface DeskTodo {
  key: string;
  label: string;
  hint: string;
  icon: MaterialIcon;
  count: number;
  href: string;
}

const list = (collection: string, query: string) => `/admin/collections/${collection}?${query}`;

const TODOS: (Omit<DeskTodo, 'count'> & { collection: string; where: Row })[] = [
  {
    key: 'payments',
    label: 'Payments to check',
    hint: 'Match the UTR in the bank, then set the order to Active.',
    icon: 'request_quote',
    collection: 'partner-subscriptions',
    where: { status: { equals: 'payment-submitted' } },
    href: list('partner-subscriptions', 'where[status][equals]=payment-submitted'),
  },
  {
    key: 'verify',
    label: 'Partners to verify',
    hint: 'All their documents are in. Check them, then set the partner to Verified.',
    icon: 'badge',
    collection: 'partners',
    where: { status: { equals: 'under-review' } },
    href: list('partners', 'where[status][equals]=under-review'),
  },
  {
    key: 'support',
    label: 'Support messages',
    hint: 'A partner wrote and is waiting for our reply.',
    icon: 'forum',
    collection: 'partner-tickets',
    where: { status: { equals: 'open' } },
    href: list('partner-tickets', 'where[status][equals]=open'),
  },
  {
    key: 'complaints',
    label: 'Complaint replies to read',
    hint: 'The partner gave their side. Close it with the outcome.',
    icon: 'reviews',
    collection: 'partner-complaints',
    where: { status: { equals: 'partner-replied' } },
    href: list('partner-complaints', 'where[status][equals]=partner-replied'),
  },
  {
    key: 'bad-leads',
    label: 'Bad-lead reports to decide',
    hint: 'Credit the lead back to their package, or not.',
    icon: 'assignment',
    collection: 'lead-allocations',
    where: {
      and: [{ 'badLead.reason': { exists: true } }, { 'badLead.decision': { equals: 'pending' } }],
    },
    href: list(
      'lead-allocations',
      'where[and][0][badLead.reason][exists]=true&where[and][1][badLead.decision][equals]=pending',
    ),
  },
  {
    key: 'lead-requests',
    label: 'Lead requests',
    hint: 'A partner wants (more) leads in some cities. Call them back.',
    icon: 'travel_explore',
    collection: 'partner-lead-requests',
    where: { status: { equals: 'new' } },
    href: list('partner-lead-requests', 'where[status][equals]=new'),
  },
  {
    key: 'feedback',
    label: 'App feedback to read',
    hint: 'Stars and answers from partners.',
    icon: 'campaign',
    collection: 'partner-feedback',
    where: { reviewed: { equals: false } },
    href: list('partner-feedback', 'where[reviewed][equals]=false'),
  },
];

/** Everything waiting on us, in the order to work it. Missing tables (before the migration) count 0. */
export async function deskTodos(payload: Payload): Promise<DeskTodo[]> {
  return Promise.all(
    TODOS.map(async ({ collection, where, ...t }) => {
      const count = await payload
        .count({ collection: collection as never, where: where as never, overrideAccess: true })
        .then((r) => r.totalDocs)
        .catch(() => 0);
      return { ...t, count };
    }),
  );
}

export interface DemandRow {
  cityId: number;
  city: string;
  /** Partners with a running package that covers the city. */
  partners: number;
  /** Leads still owed on those packages. */
  owed: number;
  /** Leads a day those packages need to be used up on time. */
  perDay: number;
  /** Partners who asked for leads here in the last 30 days, and how many a week in total. */
  asking: number;
  askedPerWeek: number;
  /** Last 7 days: leads from this city, kept by us, given to partners, and lost to no partner. */
  leads7: number;
  kept7: number;
  given7: number;
  missed7: number;
}

/** Where partners want leads, city by city, busiest demand first. */
export async function demandByCity(payload: Payload): Promise<DemandRow[]> {
  const run = (q: unknown) =>
    db(payload)
      .execute(q)
      .then((r) => r.rows ?? [])
      .catch(() => [] as Row[]);
  const [owed, asked, leads] = await Promise.all([
    run(sql`
      SELECT r.locations_id AS city, COUNT(DISTINCT s.partner_id) AS partners,
             SUM(GREATEST(0, COALESCE(s.leads_total,0) + COALESCE(s.leads_credited,0)
                 + COALESCE(s.extra_leads,0) - COALESCE(s.leads_delivered,0))) AS owed,
             SUM(GREATEST(0, COALESCE(s.leads_total,0) + COALESCE(s.leads_credited,0)
                 + COALESCE(s.extra_leads,0) - COALESCE(s.leads_delivered,0))
                 / GREATEST(1, CEIL(EXTRACT(EPOCH FROM (s.ends_at - now())) / 86400))) AS per_day
        FROM partner_subscriptions s
        JOIN partner_subscriptions_rels r ON r.parent_id = s.id AND r.path = 'cities'
       WHERE s.status = 'active' AND s.ends_at > now()
       GROUP BY r.locations_id`),
    run(sql`
      SELECT r.locations_id AS city, COUNT(DISTINCT q.partner_id) AS asking,
             SUM(COALESCE(q.leads_per_week, 0)) AS per_week
        FROM partner_lead_requests q
        JOIN partner_lead_requests_rels r ON r.parent_id = q.id AND r.path = 'cities'
       WHERE q.created_at >= now() - interval '30 days'
       GROUP BY r.locations_id`),
    run(sql`
      SELECT l.pickup_city_id AS city, COUNT(*) AS leads,
             COUNT(*) FILTER (WHERE l.market_keep IS NOT NULL OR l.market_status IN ('kept', 'held')) AS kept,
             COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM lead_allocations a WHERE a.lead_id = l.id)) AS given,
             COUNT(*) FILTER (WHERE l.market_status = 'unsold') AS missed
        FROM leads l
       WHERE l.created_at >= now() - interval '7 days' AND l.pickup_city_id IS NOT NULL
       GROUP BY l.pickup_city_id`),
  ]);
  const ids = new Set<number>(
    [...owed, ...asked, ...leads].map((r) => Number(r.city)).filter(Number.isFinite),
  );
  if (!ids.size) return [];
  const names = await run(sql`SELECT id, name FROM locations WHERE id IN ${[...ids]}`);
  const name = new Map(names.map((r) => [Number(r.id), String(r.name)]));
  const by = (rows: Row[]) => new Map(rows.map((r) => [Number(r.city), r]));
  const o = by(owed);
  const a = by(asked);
  const l = by(leads);
  const n = (v: unknown) => Number(v ?? 0) || 0;
  return [...ids]
    .map((id) => ({
      cityId: id,
      city: name.get(id) ?? `City ${id}`,
      partners: n(o.get(id)?.partners),
      owed: n(o.get(id)?.owed),
      perDay: Math.round(n(o.get(id)?.per_day) * 10) / 10,
      asking: n(a.get(id)?.asking),
      askedPerWeek: n(a.get(id)?.per_week),
      leads7: n(l.get(id)?.leads),
      kept7: n(l.get(id)?.kept),
      given7: n(l.get(id)?.given),
      missed7: n(l.get(id)?.missed),
    }))
    .filter((r) => r.partners || r.asking || r.leads7)
    .sort(
      (x, y) =>
        y.perDay - x.perDay ||
        y.asking - x.asking ||
        y.leads7 - x.leads7 ||
        x.city.localeCompare(y.city),
    );
}
