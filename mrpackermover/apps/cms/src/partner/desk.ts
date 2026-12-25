import { sql } from '@payloadcms/db-postgres';
import type { Payload } from 'payload';
import type { MaterialIcon } from '../components/icons/material.js';
import { emailStatus } from './email.js';
import { roadDistanceStatus } from '../lib/road-distance.js';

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
       WHERE q.created_at >= now() - interval '30 days' AND q.status <> 'cancelled'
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

export interface MinimumRow {
  subscriptionId: number;
  orderNumber: string;
  packageName: string;
  partnerId: number;
  partner: string;
  /** Leads given today (IST) from this package. */
  today: number;
  /** Today's minimum: the package's "Minimum leads a day", or the leads left if fewer. */
  minimum: number;
  left: number;
  paused: boolean;
  behind: boolean;
}

/** Running packages with a daily minimum and how today is going, the furthest behind first. */
export async function minimumsToday(payload: Payload): Promise<MinimumRow[]> {
  const ist = new Date(Date.now() + 5.5 * 3600000);
  ist.setUTCHours(0, 0, 0, 0);
  const dayStart = new Date(ist.getTime() - 5.5 * 3600000).toISOString();
  const rows = await db(payload)
    .execute(
      sql`
      SELECT s.id, s.order_number, s.package_name, s.partner_id, p.business_name, p.paused,
             COALESCE(s.daily_lead_min, 0) AS min,
             GREATEST(0, COALESCE(s.leads_total, 0) + COALESCE(s.leads_credited, 0)
                         + COALESCE(s.extra_leads, 0) - COALESCE(s.leads_delivered, 0)) AS left_n,
             (SELECT COUNT(*) FROM lead_allocations a
               WHERE a.subscription_id = s.id AND a.status = 'active' AND a.source <> 'free'
                 AND a.delivered_at >= ${dayStart}) AS today
        FROM partner_subscriptions s
        JOIN partners p ON p.id = s.partner_id
       WHERE s.status = 'active' AND s.ends_at > now() AND COALESCE(s.daily_lead_min, 0) > 0`,
    )
    .then((r) => r.rows ?? [])
    .catch(() => [] as Row[]);
  return rows
    .map((r) => {
      const left = Number(r.left_n ?? 0);
      const minimum = Math.min(Number(r.min ?? 0), left);
      const today = Number(r.today ?? 0);
      return {
        subscriptionId: Number(r.id),
        orderNumber: String(r.order_number ?? r.id),
        packageName: String(r.package_name ?? ''),
        partnerId: Number(r.partner_id),
        partner: String(r.business_name ?? ''),
        today,
        minimum,
        left,
        paused: Boolean(r.paused),
        behind: !r.paused && minimum > 0 && today < minimum,
      };
    })
    .filter((r) => r.minimum > 0)
    .sort(
      (a, b) => b.minimum - b.today - (a.minimum - a.today) || a.partner.localeCompare(b.partner),
    );
}

export interface SetupItem {
  key: string;
  label: string;
  hint: string;
  href: string;
  done: boolean;
  /** Needed before partners can buy (the rest are recommended). */
  required: boolean;
}

/** What still has to be set up before partners can use the app properly. */
export async function setupChecklist(payload: Payload): Promise<SetupItem[]> {
  const g = (await payload
    .findGlobal({ slug: 'partner-marketplace', depth: 0, overrideAccess: true })
    .catch(() => ({}))) as Row;
  const packages = await payload
    .count({
      collection: 'lead-packages',
      where: { active: { equals: true } } as never,
      overrideAccess: true,
    })
    .then((r) => r.totalDocs)
    .catch(() => 0);
  const has = (v: unknown) => Boolean(String(v ?? '').trim());
  const settings = '/admin/globals/partner-marketplace';
  const mail = emailStatus();
  const road = roadDistanceStatus();
  return [
    {
      key: 'payments',
      label: 'Payment details',
      hint: 'A UPI ID or QR code (or bank details), so partners can pay. Partner marketplace → Payment details.',
      href: settings,
      done: has(g.upiId) || Boolean(g.qrImage) || has(g.bankDetails),
      required: true,
    },
    {
      key: 'packages',
      label: 'At least one active package',
      hint: 'Partners → Lead packages.',
      href: '/admin/collections/lead-packages',
      done: packages > 0,
      required: true,
    },
    {
      key: 'agreement',
      label: 'Partner agreement',
      hint: 'The text partners accept at sign-up. Partner marketplace → Support.',
      href: settings,
      done: has(g.agreementText),
      required: true,
    },
    {
      key: 'email',
      label: 'Emails to partners (verification codes)',
      hint: !mail.configured
        ? 'Not set up: add the Brevo key to the CMS .env (EMAIL_PROVIDER, BREVO_API_KEY). Partners cannot verify their email or reset a password.'
        : mail.last && !mail.last.ok
          ? `The last email failed (${mail.last.error}). Check Brevo: the API key, and the server IP under Security → Authorized IPs.`
          : 'Working. Codes are sent from noreply@mrmoverpacker.com through Brevo.',
      href: 'https://app.brevo.com/settings/keys/api',
      done: mail.configured && (!mail.last || mail.last.ok),
      required: false,
    },
    {
      key: 'distance',
      label: 'Local or intercity, measured by Google Maps',
      hint: !road.configured
        ? 'No Google Maps key in the CMS .env (GOOGLE_MAPS_API_KEY): moves are judged from the addresses only.'
        : road.last && !road.last.ok
          ? `Google refused the last request (${road.last.error}). The CMS needs its own SERVER key (restricted to the server's IP, Distance Matrix API on), not the website's browser key.`
          : 'Working. A move with no distance from the form is measured by road.',
      href: 'https://console.cloud.google.com/google/maps-apis/credentials',
      done: road.configured && (!road.last || road.last.ok),
      required: false,
    },
    {
      key: 'support',
      label: 'Support phone or WhatsApp',
      hint: 'Shown on the app’s Help screen. Partner marketplace → Support.',
      href: settings,
      done: has(g.supportPhone) || has(g.supportWhatsapp),
      required: false,
    },
    {
      key: 'selling',
      label: 'Leads go to partners automatically',
      hint: 'Switch on when partners have packages. Partner marketplace → Selling.',
      href: settings,
      done: Boolean(g.enabled),
      required: false,
    },
  ];
}

/** Leads a day given in the last 7 days, to one decimal. */
export const givenADay = (r: DemandRow): number => Math.round((r.given7 / 7) * 10) / 10;

/**
 * Cities where partners get fewer leads a day than their packages need to be used up on
 * time: we have to bring in more enquiries there (or keep fewer for ourselves). Same rule as
 * the "Short" tag on the Partner desk, so the alert and the page always agree.
 */
export function shortCities(rows: DemandRow[]): (DemandRow & { givenADay: number })[] {
  return rows
    .map((r) => ({ ...r, givenADay: givenADay(r) }))
    .filter((r) => r.perDay > 0 && r.givenADay < r.perDay)
    .sort((a, b) => b.perDay - b.givenADay - (a.perDay - a.givenADay));
}
