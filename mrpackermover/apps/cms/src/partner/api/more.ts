import { createHash, timingSafeEqual } from 'node:crypto';
import type { Endpoint, PayloadRequest } from 'payload';
import { isRole } from '../../access/index.js';
import { placeIndex } from '../../lib/lead-classify.js';
import type { PartnerDoc } from '../auth.js';
import {
  AGREEMENT_VERSION,
  ALLOCATION_STAGES,
  BAD_LEAD_REASONS,
  COMPLAINT_CATEGORIES,
  COMPLAINT_STATUS,
  DEVICE_PLATFORMS,
  FILE_KINDS,
  LOST_REASONS,
  MOVE_KINDS,
  ORDER_STATUS,
  TICKET_CATEGORIES,
  TICKET_STATUS,
} from '../constants.js';
import { dailyMinimums, istDayStart, simulate, sweep } from '../engine.js';
import { liveCities } from '../cities.js';
import { marketSettings, paymentsReady } from '../settings.js';
import { orderOut } from './commerce.js';
import { mimeTypes, partnerOut } from './account.js';
import { BASE, body, fail, idOf, iso, ok, paging, param, query, withPartner } from './http.js';
import { adminUrl, alertStaff } from '../staff-alerts.js';

type Row = Record<string, unknown>;

/* ── Home ─────────────────────────────────────────────────────────────────── */

const home: Endpoint = {
  path: `${BASE}/home`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const p = req.payload;
      const profile = await partnerOut(req, partner);
      const active = (
        await p.find({
          collection: 'partner-subscriptions',
          where: {
            and: [{ partner: { equals: partner.id } }, { status: { in: ['active', 'exhausted'] } }],
          } as never,
          sort: 'endsAt',
          depth: 0,
          limit: 20,
          overrideAccess: true,
        })
      ).docs as unknown as Row[];
      const pending = await p.count({
        collection: 'partner-subscriptions',
        where: {
          and: [
            { partner: { equals: partner.id } },
            { status: { in: ['awaiting-payment', 'payment-submitted'] } },
          ],
        } as never,
        overrideAccess: true,
      });
      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);
      const count = async (extra: Row) =>
        (
          await p.count({
            collection: 'lead-allocations',
            where: {
              and: [{ partner: { equals: partner.id } }, { status: { equals: 'active' } }, extra],
            } as never,
            overrideAccess: true,
          })
        ).totalDocs;
      const endToday = new Date();
      endToday.setUTCHours(18, 29, 59, 999);
      if (endToday.getTime() < Date.now()) endToday.setUTCDate(endToday.getUTCDate() + 1);
      const [fresh, dueToday, thisMonth, wonThisMonth, today, todayMinimum] = await Promise.all([
        count({ stage: { equals: 'new' } }),
        count({
          and: [
            { dueAt: { less_than_equal: endToday.toISOString() } },
            { stage: { in: ['follow-up', 'scheduled', 'quoted'] } },
          ],
        }),
        count({ deliveredAt: { greater_than_equal: monthStart.toISOString() } }),
        count({
          and: [
            { stage: { equals: 'won' } },
            { deliveredAt: { greater_than_equal: monthStart.toISOString() } },
          ],
        }),
        count({ deliveredAt: { greater_than_equal: istDayStart().toISOString() } }),
        dailyMinimums(p, [partner.id]).then((m) => m.get(Number(partner.id)) ?? 0),
      ]);
      const unread = await p.count({
        collection: 'partner-notifications',
        where: {
          and: [{ partner: { equals: partner.id } }, { readAt: { exists: false } }],
        } as never,
        overrideAccess: true,
      });
      const complaints = await p.count({
        collection: 'partner-complaints',
        where: {
          and: [{ partner: { equals: partner.id } }, { status: { equals: 'open' } }],
        } as never,
        overrideAccess: true,
      });
      const packages = await Promise.all(active.map((o) => orderOut(req, o)));
      const alerts: { type: string; message: string }[] = [];
      if (partner.status === 'pending')
        alerts.push({ type: 'documents', message: 'Upload your documents to get verified.' });
      if (partner.status === 'under-review')
        alerts.push({ type: 'review', message: 'We are checking your documents.' });
      if (partner.status === 'rejected' || partner.status === 'suspended')
        alerts.push({
          type: 'account',
          message: String(
            partner.rejectionReason || 'Your account is not active. Please contact support.',
          ),
        });
      // The ID number comes first: without it they cannot buy a package.
      if (!profile.buying.ready)
        alerts.push({
          type: 'profile',
          message:
            'Add your GST, PAN or Aadhaar number in your profile. You need it to buy a package.',
        });
      else if (profile.profileCompletion.missing.length)
        alerts.push({
          type: 'profile',
          message: `Complete your profile: ${profile.profileCompletion.missing.slice(0, 3).join(', ')}.`,
        });
      // Without a verified email they cannot reset a forgotten password themselves.
      if (!profile.email)
        alerts.push({
          type: 'email',
          message: 'Add your email so you can reset your password yourself.',
        });
      else if (!profile.emailVerified)
        alerts.push({
          type: 'email',
          message: 'Verify your email: enter the code we sent you, or ask for a new one.',
        });
      if (partner.status === 'verified' && !packages.some((x) => x.status === 'active'))
        alerts.push({ type: 'package', message: 'Buy a package to start receiving leads.' });
      for (const x of packages)
        if (x.status === 'active' && (x.daysLeft ?? 99) <= 7)
          alerts.push({
            type: 'package-ending',
            message: `${x.packageName} ends in ${x.daysLeft} days.`,
          });
      // Orders waiting for payment are `pendingOrders` (the app shows its own card for them),
      // so they are not repeated here.
      if (complaints.totalDocs)
        alerts.unshift({
          type: 'complaint',
          message: `${complaints.totalDocs} customer complaint(s) need your reply.`,
        });
      if (partner.paused)
        alerts.push({
          type: 'paused',
          message: 'New leads are paused. Turn them back on in your profile.',
        });
      return ok({
        partner: {
          id: profile.id,
          businessName: profile.businessName,
          ownerName: profile.ownerName,
          status: profile.status,
        },
        profileCompletion: profile.profileCompletion,
        packages,
        leads: {
          new: fresh,
          dueToday,
          thisMonth,
          wonThisMonth,
          today,
          todayMinimum,
        },
        unreadNotifications: unread.totalDocs,
        pendingOrders: pending.totalDocs,
        complaintsToAnswer: complaints.totalDocs,
        alerts,
        relationshipManager: profile.relationshipManager,
      });
    },
    { needs: 'any' },
  ),
};

/* ── Notifications & devices ──────────────────────────────────────────────── */

const listNotifications: Endpoint = {
  path: `${BASE}/notifications`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const { page, limit } = paging(req);
      const where: Row[] = [{ partner: { equals: partner.id } }];
      if (query(req, 'unread') === 'true') where.push({ readAt: { exists: false } });
      const res = await req.payload.find({
        collection: 'partner-notifications',
        where: { and: where } as never,
        sort: '-createdAt',
        page,
        limit,
        depth: 0,
        overrideAccess: true,
      });
      const unread = await req.payload.count({
        collection: 'partner-notifications',
        where: {
          and: [{ partner: { equals: partner.id } }, { readAt: { exists: false } }],
        } as never,
        overrideAccess: true,
      });
      return ok(
        (res.docs as unknown as Row[]).map((n) => ({
          id: Number(n.id),
          type: n.type,
          title: n.title,
          body: n.body ?? '',
          data: n.data ?? {},
          read: Boolean(n.readAt),
          createdAt: iso(n.createdAt),
        })),
        200,
        { page, limit, total: res.totalDocs, unread: unread.totalDocs },
      );
    },
    { needs: 'any' },
  ),
};

const readNotifications: Endpoint = {
  path: `${BASE}/notifications/read`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const b = await body(req);
      const where: Row[] = [{ partner: { equals: partner.id } }, { readAt: { exists: false } }];
      if (b.all !== true) {
        const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(Number.isFinite) : [];
        if (!ids.length) return fail('validation', 'Send "ids": [..] or "all": true.');
        where.push({ id: { in: ids } });
      }
      const res = await req.payload.update({
        collection: 'partner-notifications',
        where: { and: where } as never,
        data: { readAt: new Date().toISOString() } as never,
        overrideAccess: true,
      });
      return ok({ marked: res.docs.length });
    },
    { needs: 'any' },
  ),
};

const registerDevice: Endpoint = {
  path: `${BASE}/devices`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const b = await body(req);
      const token = String(b.token ?? '').trim();
      const platform = String(b.platform ?? 'expo');
      if (!token || token.length > 500)
        return fail('validation', 'Send the push token.', { token: 'Required.' });
      if (!DEVICE_PLATFORMS.some((d) => d.value === platform))
        return fail('validation', 'platform must be "expo" or "fcm".', { platform: 'Unknown.' });
      if (platform === 'expo' && !/^Expo(nent)?PushToken\[.+\]$/.test(token))
        return fail('validation', 'Not an Expo push token.', { token: 'Invalid.' });
      const data = {
        partner: partner.id,
        platform,
        token,
        deviceName: String(b.deviceName ?? '').slice(0, 80) || null,
        appVersion: String(b.appVersion ?? '').slice(0, 20) || null,
        lastSeenAt: new Date().toISOString(),
      };
      const existing = (
        await req.payload.find({
          collection: 'partner-devices',
          where: { token: { equals: token } } as never,
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
      ).docs[0];
      // One phone, one partner: a phone that changes hands follows whoever signed in.
      if (existing)
        await req.payload.update({
          collection: 'partner-devices',
          id: existing.id,
          data: data as never,
          overrideAccess: true,
        });
      else
        await req.payload.create({
          collection: 'partner-devices',
          data: data as never,
          overrideAccess: true,
        });
      return ok({ registered: true });
    },
    { needs: 'any' },
  ),
};

const removeDevice: Endpoint = {
  path: `${BASE}/devices/remove`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const token = String((await body(req)).token ?? '');
      const found = await req.payload.find({
        collection: 'partner-devices',
        where: {
          and: [{ token: { equals: token } }, { partner: { equals: partner.id } }],
        } as never,
        limit: 1,
        overrideAccess: true,
      });
      for (const d of found.docs)
        await req.payload.delete({ collection: 'partner-devices', id: d.id, overrideAccess: true });
      return ok({ removed: found.docs.length });
    },
    { needs: 'any' },
  ),
};

/* ── Support ──────────────────────────────────────────────────────────────── */

const support: Endpoint = {
  path: `${BASE}/support`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const s = await marketSettings(req.payload);
      const org = (await req.payload
        .findGlobal({ slug: 'org-profile' as never, depth: 0, overrideAccess: true })
        .catch(() => ({}))) as Row;
      const profile = await partnerOut(req, partner);
      return ok({
        relationshipManager: profile.relationshipManager,
        phone: s.supportPhone || (org.phone as string) || null,
        whatsapp: s.supportWhatsapp || (org.whatsapp as string) || null,
        email: s.supportEmail || null,
        hours: s.supportHours || null,
        ticketCategories: TICKET_CATEGORIES,
      });
    },
    { needs: 'any' },
  ),
};

function ticketOut(t: Row, full: boolean, mimes: Map<number, string> = new Map()) {
  const msgs = (t.messages as Row[]) ?? [];
  const base = {
    id: Number(t.id),
    subject: String(t.subject),
    category: String(t.category),
    status: String(t.status),
    statusLabel: TICKET_STATUS.find((s) => s.value === t.status)?.label ?? String(t.status),
    lastMessageAt: iso(msgs[msgs.length - 1]?.at ?? t.updatedAt),
    lastFromStaff: msgs[msgs.length - 1]?.from === 'staff',
    createdAt: iso(t.createdAt),
  };
  return full
    ? {
        ...base,
        relatedOrderId: idOf(t.relatedSubscription) ? Number(idOf(t.relatedSubscription)) : null,
        relatedLeadId: idOf(t.relatedAllocation) ? Number(idOf(t.relatedAllocation)) : null,
        messages: msgs.map((m) => ({
          from: String(m.from),
          authorName: m.from === 'staff' ? String(m.authorName ?? 'MrMoverPacker') : null,
          body: String(m.body),
          attachmentFileId: idOf(m.attachment) ? Number(idOf(m.attachment)) : null,
          attachmentMimeType: mimes.get(Number(idOf(m.attachment))) ?? null,
          at: iso(m.at),
        })),
      }
    : base;
}

/** A ticket with its attachments' file types, for the app. */
const fullTicket = async (req: PayloadRequest, t: Row) =>
  ticketOut(
    t,
    true,
    await mimeTypes(
      req,
      ((t.messages as Row[]) ?? []).map((m) => m.attachment),
    ),
  );

async function myTicket(req: PayloadRequest, partner: PartnerDoc): Promise<Row | null> {
  const t = (await req.payload
    .findByID({
      collection: 'partner-tickets',
      id: param(req, 'id'),
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)) as unknown as Row | null;
  return t && idOf(t.partner) === String(partner.id) ? t : null;
}

const listTickets: Endpoint = {
  path: `${BASE}/tickets`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const { page, limit } = paging(req);
      const res = await req.payload.find({
        collection: 'partner-tickets',
        where: { partner: { equals: partner.id } } as never,
        sort: '-updatedAt',
        page,
        limit,
        depth: 0,
        overrideAccess: true,
      });
      return ok(
        (res.docs as unknown as Row[]).map((t) => ticketOut(t, false)),
        200,
        { page, limit, total: res.totalDocs },
      );
    },
    { needs: 'any' },
  ),
};

const createTicket: Endpoint = {
  path: `${BASE}/tickets`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const b = await body(req);
      const fields: Record<string, string> = {};
      const category = String(b.category ?? '');
      const subject = String(b.subject ?? '').trim();
      const message = String(b.message ?? '').trim();
      if (!TICKET_CATEGORIES.some((c) => c.value === category))
        fields.category = 'Pick a category.';
      if (subject.length < 3 || subject.length > 150) fields.subject = 'Write a short subject.';
      if (message.length < 5 || message.length > 4000) fields.message = 'Describe the problem.';
      if (Object.keys(fields).length)
        return fail('validation', 'Please check the highlighted fields.', fields);
      const open = await req.payload.count({
        collection: 'partner-tickets',
        where: {
          and: [
            { partner: { equals: partner.id } },
            { status: { in: ['open', 'in-progress', 'waiting-on-partner'] } },
          ],
        } as never,
        overrideAccess: true,
      });
      if (open.totalDocs >= 10)
        return fail('too-many-tickets', 'You have 10 open tickets. Please wait for replies.');
      const related = async (
        collection: 'partner-subscriptions' | 'lead-allocations',
        v: unknown,
      ) => {
        if (!idOf(v)) return null;
        const d = (await req.payload
          .findByID({ collection, id: idOf(v)!, depth: 0, overrideAccess: true })
          .catch(() => null)) as Row | null;
        return d && idOf(d.partner) === String(partner.id) ? Number(d.id) : null;
      };
      const t = (await req.payload.create({
        collection: 'partner-tickets',
        data: {
          partner: partner.id,
          category,
          subject,
          status: 'open',
          relatedSubscription: await related('partner-subscriptions', b.relatedOrderId),
          relatedAllocation: await related('lead-allocations', b.relatedLeadId),
          messages: [
            {
              body: message,
              from: 'partner',
              authorName: partner.ownerName,
              at: new Date().toISOString(),
            },
          ],
        } as never,
        overrideAccess: true,
      })) as unknown as Row;
      alertStaff(req.payload, partner.id, {
        title: `Partner support: ${subject}`,
        body: `${partner.businessName}: ${message}`,
        url: adminUrl('partner-tickets', Number(t.id)),
        tag: `ticket-${t.id}`,
      });
      return ok(await fullTicket(req, t), 201);
    },
    { needs: 'any' },
  ),
};

const getTicket: Endpoint = {
  path: `${BASE}/tickets/:id`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const t = await myTicket(req, partner);
      return t ? ok(await fullTicket(req, t)) : fail('not-found', 'Ticket not found.');
    },
    { needs: 'any' },
  ),
};

const replyTicket: Endpoint = {
  path: `${BASE}/tickets/:id/messages`,
  method: 'post',
  handler: withPartner(
    async (req, partner) => {
      const t = await myTicket(req, partner);
      if (!t) return fail('not-found', 'Ticket not found.');
      if (t.status === 'closed')
        return fail('closed', 'This ticket is closed. Please open a new one.');
      const text = String((await body(req)).body ?? '').trim();
      if (text.length < 1 || text.length > 4000)
        return fail('validation', 'Write a message.', { body: 'Required.' });
      const messages = [
        ...((t.messages as Row[]) ?? []).map((m) => ({
          body: m.body,
          from: m.from,
          authorName: m.authorName,
          at: m.at,
          attachment: idOf(m.attachment) ? Number(idOf(m.attachment)) : null,
        })),
        {
          body: text,
          from: 'partner',
          authorName: partner.ownerName,
          at: new Date().toISOString(),
        },
      ];
      const updated = (await req.payload.update({
        collection: 'partner-tickets',
        id: Number(t.id),
        data: {
          messages,
          status: 'open', // waiting for us again
        } as never,
        depth: 0,
        overrideAccess: true,
      })) as unknown as Row;
      alertStaff(req.payload, partner.id, {
        title: `Reply from ${partner.businessName}`,
        body: `${String(t.subject)}: ${text}`,
        url: adminUrl('partner-tickets', Number(t.id)),
        tag: `ticket-${t.id}`,
      });
      return ok(await fullTicket(req, updated), 201);
    },
    { needs: 'any' },
  ),
};

/* ── Meta: the app's dropdowns ────────────────────────────────────────────── */

const meta: Endpoint = {
  path: `${BASE}/meta`,
  method: 'get',
  handler: async (req) => {
    const s = await marketSettings(req.payload);
    const index = await placeIndex(req.payload);
    const allCities = [...index.byId.values()]
      .filter((p) => p.type === 'city')
      .map((p) => ({ id: Number(p.id), name: p.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // Where leads come from: the cities live on our website.
    const cities = await liveCities(req.payload);
    // Before sign-in too ("Forgot password? Call us"): the same numbers as /support.
    const org = (await req.payload
      .findGlobal({ slug: 'org-profile' as never, depth: 0, overrideAccess: true })
      .catch(() => ({}))) as Row;
    const site = process.env.PUBLIC_SITE_URL || 'https://mrmoverpacker.com';
    return ok({
      moveKinds: MOVE_KINDS.filter((k) => k.value !== 'other'),
      leadStages: ALLOCATION_STAGES,
      lostReasons: LOST_REASONS,
      badLeadReasons: BAD_LEAD_REASONS.map(({ value, label }) => ({ value, label })),
      ticketCategories: TICKET_CATEGORIES,
      ticketStatuses: TICKET_STATUS,
      orderStatuses: ORDER_STATUS,
      documentKinds: FILE_KINDS.filter((k) => k.kyc).map(({ value, label, required }) => ({
        value,
        label,
        required,
      })),
      cities,
      // Every city, for "Ask for leads in a new city" (lead requests) only.
      allCities,
      maxPartnersPerLead: s.maxPartnersPerLead,
      badLeadReportHours: s.badLeadReportHours,
      minAppVersion: s.minAppVersion ?? null,
      agreement: {
        version: AGREEMENT_VERSION,
        url: s.agreementUrl || null,
        text: s.agreementText?.trim() || null,
      },
      support: {
        phone: s.supportPhone || (org.phone as string) || null,
        whatsapp: s.supportWhatsapp || (org.whatsapp as string) || null,
      },
      privacyUrl: new URL('/privacy', site).toString(),
      complaintCategories: COMPLAINT_CATEGORIES,
      complaintStatuses: COMPLAINT_STATUS,
      // Which optional menu items the app shows.
      features: {
        referrals: s.referralsEnabled,
        feedback: true,
        complaints: true,
        // Packages can be bought (a UPI ID, QR code or bank details are set).
        payments: paymentsReady(s),
      },
    });
  },
};

/* ── Staff: the sweep (timer) and the rules preview ───────────────────────── */

function tickAllowed(req: PayloadRequest): boolean {
  if (req.user && isRole(req, 'admin', 'handler')) return true;
  const want = process.env.PARTNER_TICK_SECRET ?? '';
  const got = req.headers.get('x-tick-secret') ?? '';
  if (!want || !got) return false;
  const a = createHash('sha256').update(want).digest();
  const b = createHash('sha256').update(got).digest();
  return timingSafeEqual(a, b);
}

const tick: Endpoint = {
  path: '/partner-admin/tick',
  method: 'post',
  handler: async (req) => {
    if (!tickAllowed(req)) return fail('forbidden', 'Not allowed.');
    const result = await sweep(req.payload);
    return ok(result);
  },
};

/** "What would the current settings do?" over the last N days of leads (staff). */
const preview: Endpoint = {
  path: '/partner-admin/preview',
  method: 'get',
  handler: async (req) => {
    if (!req.user || !isRole(req, 'admin', 'handler')) return fail('forbidden', 'Staff only.');
    const days = Math.min(60, Math.max(1, Number(query(req, 'days') || 7)));
    return ok(await simulate(req.payload, days));
  },
};

export const moreEndpoints: Endpoint[] = [
  home,
  listNotifications,
  readNotifications,
  registerDevice,
  removeDevice,
  support,
  listTickets,
  createTicket,
  getTicket,
  replyTicket,
  meta,
  tick,
  preview,
];
