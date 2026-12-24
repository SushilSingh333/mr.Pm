import type { Endpoint, PayloadRequest } from 'payload';
import type { PartnerDoc } from '../auth.js';
import { MOVE_KINDS, ORDER_STATUS } from '../constants.js';
import { placeIndex } from '../../lib/lead-classify.js';
import { liveCities } from '../cities.js';
import { marketSettings, paymentsReady } from '../settings.js';
import { ledger } from '../ledger.js';
import { priceOf } from '../pricing.js';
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
  query,
  withPartner,
} from './http.js';
import { adminUrl, alertStaff } from '../staff-alerts.js';

/**
 * Packages and orders: what a partner can buy, buying (QR payment, approved by our team),
 * sending the payment proof, and their orders/packages with leads used and left.
 */

type Row = Record<string, unknown>;
const rupees = (n: number) => Math.round(n);

const KINDS = MOVE_KINDS.filter((k) => k.value !== 'other').map((k) => k.value as string);

async function packageOut(req: PayloadRequest, p: Row) {
  const leads = Number(p.leadCount ?? 0);
  const money = priceOf(p);
  const cities = (
    await Promise.all(((p.cities as unknown[]) ?? []).map((c) => cityRef(req, c)))
  ).filter(Boolean) as { id: number; name: string }[];
  const kinds = (p.moveKinds as string[]) ?? [];
  return {
    id: Number(p.id),
    name: String(p.name),
    tier: (p.tier as string) ?? null,
    description: (p.description as string) ?? null,
    // What the partner picks when buying: from these, or from all when `any…` is true.
    cities,
    anyCity: cities.length === 0,
    maxCities: (p.maxCities as number) ?? null,
    moveKinds: kinds.length ? kinds : KINDS,
    anyMoveKind: kinds.length === 0,
    leadCount: leads,
    validityDays: Number(p.validityDays ?? 0),
    ...money,
    priceIncludesGst: Boolean(p.priceIncludesGst),
    // Per lead, on what the partner pays, GST included (₹7,080 / 60 leads = ₹118).
    pricePerLead: leads ? rupees(money.total / leads) : null,
    maxPerDay: (p.maxPerDay as number) ?? null,
    dailyLeadMin: (p.dailyLeadMin as number) || null,
    badLeadAllowancePct: Number(p.badLeadAllowancePct ?? 0),
    highlights: ((p.highlights as { text: string }[]) ?? []).map((h) => h.text),
  };
}

/** Packages this partner can buy: active, and (when set) for their cities and kinds of move. */
async function packagesFor(req: PayloadRequest, partner: PartnerDoc): Promise<Row[]> {
  const all = (
    await req.payload.find({
      collection: 'lead-packages',
      where: { active: { equals: true } } as never,
      sort: 'sortOrder',
      depth: 0,
      limit: 200,
      pagination: false,
      overrideAccess: true,
    })
  ).docs as unknown as Row[];
  const cities = ((partner.serviceCities as unknown[]) ?? []).map(idOf);
  const kinds = (partner.moveKinds as string[]) ?? [];
  // A package with no city/kind list is for everyone; a partner who has not set their own
  // cities/kinds yet sees every package.
  return all.filter((p) => {
    const pc = ((p.cities as unknown[]) ?? []).map(idOf);
    const pk = (p.moveKinds as string[]) ?? [];
    return (
      (!cities.length || !pc.length || pc.some((c) => cities.includes(c))) &&
      (!kinds.length || !pk.length || pk.some((k) => kinds.includes(k)))
    );
  });
}

/** How to pay, shown with an order that is waiting for payment. */
async function payInstructions(req: PayloadRequest, order: Row) {
  const s = await marketSettings(req.payload);
  const qr = s.qrImage as { url?: string } | number | null | undefined;
  const qrRaw = qr && typeof qr === 'object' ? (qr.url ?? null) : null;
  // Always a full public address (Cloudinary already is; a local file gets the CMS host).
  const qrUrl = qrRaw
    ? new URL(qrRaw, process.env.CMS_PUBLIC_URL || 'https://mrmoverpacker.com').toString()
    : null;
  const amount = Number(order.total ?? 0);
  const upiLink = s.upiId
    ? `upi://pay?pa=${encodeURIComponent(s.upiId)}&pn=${encodeURIComponent(s.payeeName ?? 'MrMoverPacker')}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(String(order.orderNumber))}`
    : null;
  return {
    amount,
    payeeName: s.payeeName ?? null,
    upiId: s.upiId ?? null,
    upiLink,
    qrImageUrl: qrUrl,
    bankDetails: s.bankDetails ?? null,
    instructions: s.instructions ?? null,
    reference: String(order.orderNumber),
  };
}

export async function orderOut(req: PayloadRequest, o: Row) {
  const status = String(o.status);
  // Before approval the package's own lead count; afterwards what was granted.
  const total = Number(o.leadsTotal || o.leadCount || 0);
  const credited = Number(o.leadsCredited ?? 0);
  const extra = Number(o.extraLeads ?? 0);
  const delivered = Number(o.leadsDelivered ?? 0);
  const endsAt = iso(o.endsAt);
  const pay = (o.payment ?? {}) as Row;
  const proofId = idOf(pay.proof) ? Number(idOf(pay.proof)) : null;
  return {
    id: Number(o.id),
    orderNumber: String(o.orderNumber),
    status,
    statusLabel: ORDER_STATUS.find((s) => s.value === status)?.label ?? status,
    dailyLeadMin: (o.dailyLeadMin as number) || null,
    packageId: idOf(o.package) ? Number(idOf(o.package)) : null,
    packageName: String(o.packageName),
    moveKinds: (o.moveKinds as string[]) ?? [],
    cities: await Promise.all(((o.cities as unknown[]) ?? []).map((c) => cityRef(req, c))),
    leadCount: Number(o.leadCount ?? 0),
    validityDays: Number(o.validityDays ?? 0),
    price: Number(o.price ?? 0),
    gstRate: Number(o.gstRate ?? 0),
    gstAmount: Number(o.gstAmount ?? 0),
    total: Number(o.total ?? 0),
    leads: {
      total: total + extra,
      delivered,
      credited,
      left: Math.max(0, total + extra + credited - delivered),
    },
    startsAt: iso(o.startsAt),
    endsAt,
    daysLeft:
      endsAt && status === 'active'
        ? Math.max(0, Math.ceil((new Date(endsAt).getTime() - Date.now()) / 86400000))
        : null,
    payment: {
      method: (pay.method as string) ?? null,
      utr: (pay.utr as string) ?? null,
      paidAmount: (pay.paidAmount as number) ?? null,
      proofFileId: proofId,
      proofMimeType: proofId ? ((await mimeTypes(req, [proofId])).get(proofId) ?? null) : null,
      submittedAt: iso(pay.submittedAt),
    },
    rejectionNote: (o.rejectionNote as string) ?? null,
    createdAt: iso(o.createdAt),
    ...(status === 'awaiting-payment' || status === 'rejected'
      ? { payWith: await payInstructions(req, o) }
      : {}),
  };
}

async function myOrder(req: PayloadRequest, partner: PartnerDoc): Promise<Row | null> {
  const o = (await req.payload
    .findByID({
      collection: 'partner-subscriptions',
      id: param(req, 'id'),
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => null)) as unknown as Row | null;
  return o && idOf(o.partner) === String(partner.id) ? o : null;
}

const listPackages: Endpoint = {
  path: `${BASE}/packages`,
  method: 'get',
  handler: withPartner(async (req, partner) => {
    const list = await packagesFor(req, partner);
    return ok(await Promise.all(list.map((p) => packageOut(req, p))));
  }),
};

const getPackage: Endpoint = {
  path: `${BASE}/packages/:id`,
  method: 'get',
  handler: withPartner(async (req, partner) => {
    const p = (await packagesFor(req, partner)).find((x) => String(x.id) === param(req, 'id'));
    return p ? ok(await packageOut(req, p)) : fail('not-found', 'Package not found.');
  }),
};

const createOrder: Endpoint = {
  path: `${BASE}/orders`,
  method: 'post',
  handler: withPartner(async (req, partner) => {
    const b = await body(req);
    const p = (await packagesFor(req, partner)).find(
      (x) => String(x.id) === String(idOf(b.packageId)),
    );
    if (!p) return fail('package-not-available', 'This package is not available for you.');
    // No way to pay yet (Payment details empty): say so instead of an order nobody can pay.
    const settings = await marketSettings(req.payload);
    if (!paymentsReady(settings)) {
      // The same number the Help screen shows: the partner support phone, else the company's.
      const org = (await req.payload
        .findGlobal({ slug: 'org-profile' as never, depth: 0, overrideAccess: true })
        .catch(() => ({}))) as { phone?: string };
      const phone = settings.supportPhone || org.phone || '';
      return fail(
        'payments-not-ready',
        `Buying packages in the app opens soon.${phone ? ` Please call us on ${phone} to buy one now.` : ' Please contact support to buy one now.'}`,
      );
    }

    // The partner's picks: cities and kinds of move (several of each). Sent with the order
    // (`cities`, `moveKinds`); when the app does not send them, the cities and kinds saved on
    // the partner's profile (PATCH /me) are used, limited to what this package offers.
    const fields: Record<string, string> = {};
    const index = await placeIndex(req.payload);
    const allowedCities = ((p.cities as unknown[]) ?? []).map((c) => String(idOf(c)));
    const allowedKinds = ((p.moveKinds as string[]) ?? []).length
      ? (p.moveKinds as string[])
      : KINDS;
    const items = (v: unknown): unknown[] =>
      Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : v == null ? [] : [v];
    const cityByName = new Map(
      [...index.byId.values()]
        .filter((c) => c.type === 'city')
        .map((c) => [c.name.trim().toLowerCase(), String(c.id)]),
    );
    // Ids (12, "12", {id: 12}) or names ("Noida"), so any reasonable shape works.
    const cityList = (v: unknown): string[] => [
      ...new Set(
        items(v)
          .map((x) => {
            const id = idOf(x)?.trim() ?? '';
            if (/^\d+$/.test(id)) return id;
            const name = typeof x === 'object' && x ? (x as { name?: unknown }).name : x;
            return (
              cityByName.get(
                String(name ?? '')
                  .trim()
                  .toLowerCase(),
              ) ?? id
            );
          })
          .filter(Boolean),
      ),
    ];
    const kindList = (v: unknown): string[] => [
      ...new Set(
        items(v)
          .map((x) => {
            const raw = String(
              typeof x === 'object' && x ? ((x as { value?: unknown }).value ?? '') : (x ?? ''),
            ).trim();
            return (
              MOVE_KINDS.find((k) => k.value === raw || k.label.toLowerCase() === raw.toLowerCase())
                ?.value ?? raw
            );
          })
          .filter(Boolean),
      ),
    ];
    const sentCities = cityList(b.cities ?? b.cityIds ?? b.serviceCities);
    const sentKinds = kindList(b.moveKinds ?? b.kinds);
    const profileCities = ((partner.serviceCities as unknown[]) ?? []).map((c) => String(idOf(c)));
    // A package with no city list offers the cities live on our website (where leads come from).
    const live = allowedCities.length
      ? []
      : (await liveCities(req.payload)).map((c) => String(c.id));
    const offered = allowedCities.length ? allowedCities : live;
    const profileKinds = (partner.moveKinds as string[]) ?? [];
    let cities = sentCities.length ? sentCities : profileCities.filter((c) => offered.includes(c));
    let kinds = sentKinds.length ? sentKinds : profileKinds.filter((k) => allowedKinds.includes(k));
    if (!cities.length && allowedCities.length === 1) cities = allowedCities;
    if (!kinds.length && allowedKinds.length === 1) kinds = [...allowedKinds];

    if (!cities.length || !kinds.length) {
      // Nothing sent and nothing on the profile: we do not know where they work yet.
      // A package for any city takes only cities live on our website; a profile with none
      // of those is asked to pick again, with the cities that do get enquiries.
      const noCities = !cities.length && (!profileCities.length || !allowedCities.length);
      const noKinds = !kinds.length && !profileKinds.length;
      if (noCities || noKinds) {
        return fail('service-area-required', 'Choose the cities and kinds of move you work in.', {
          ...(noCities
            ? {
                cities: profileCities.length
                  ? `We do not get enquiries in your cities yet. Pick from: ${(await liveCities(req.payload)).map((c) => c.name).join(', ')}.`
                  : 'Pick at least one city.',
              }
            : {}),
          ...(noKinds ? { moveKinds: 'Pick at least one kind of move.' } : {}),
        });
      }
      // Their area is set, but this package covers none of it.
      return fail(
        'package-not-available',
        'This package does not cover your cities or kinds of move.',
      );
    }
    const maxCities = Number(p.maxCities) || 0;
    if (cities.some((c) => index.byId.get(c)?.type !== 'city'))
      fields.cities = 'Pick cities from the list.';
    else if (allowedCities.length && cities.some((c) => !allowedCities.includes(c)))
      fields.cities = 'This package is not sold in one of those cities.';
    else if (!allowedCities.length && cities.some((c) => !live.includes(c)))
      fields.cities =
        'We do not get enquiries in one of those cities yet. Ask for leads there instead (Lead requests).';
    else if (maxCities && cities.length > maxCities)
      fields.cities = `This package covers up to ${maxCities} ${maxCities === 1 ? 'city' : 'cities'}. Pick which ones.`;
    if (kinds.some((k) => !allowedKinds.includes(k)))
      fields.moveKinds = 'This package does not cover one of those kinds of move.';
    if (Object.keys(fields).length) {
      return fail('validation', 'Please check your cities and kinds of move.', fields);
    }

    const open = await req.payload.count({
      collection: 'partner-subscriptions',
      where: {
        and: [
          { partner: { equals: partner.id } },
          { status: { in: ['awaiting-payment', 'payment-submitted'] } },
        ],
      } as never,
      overrideAccess: true,
    });
    if (open.totalDocs >= 3)
      return fail('too-many-orders', 'You already have 3 orders waiting. Pay or cancel one first.');
    const out = await packageOut(req, p);
    const order = (await req.payload.create({
      collection: 'partner-subscriptions',
      data: {
        partner: partner.id,
        package: out.id,
        packageName: out.name,
        tier: out.tier,
        moveKinds: kinds,
        cities: cities.map(Number),
        leadCount: out.leadCount,
        validityDays: out.validityDays,
        maxPerDay: out.maxPerDay,
        dailyLeadMin: out.dailyLeadMin,
        badLeadAllowancePct: out.badLeadAllowancePct,
        price: out.price,
        gstRate: out.gstRate,
        gstAmount: out.gstAmount,
        total: out.total,
        status: 'awaiting-payment',
      } as never,
      overrideAccess: true,
    })) as unknown as Row;
    // Their profile now includes the cities and kinds they bought for.
    const addCities = cities.filter((c) => !profileCities.includes(c));
    const addKinds = kinds.filter((k) => !profileKinds.includes(k));
    if (addCities.length || addKinds.length) {
      await req.payload
        .update({
          collection: 'partners',
          id: partner.id,
          data: {
            serviceCities: [...profileCities, ...addCities].map(Number),
            moveKinds: [...profileKinds, ...addKinds],
          } as never,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => undefined);
    }
    await ledger(req.payload, {
      partner: partner.id,
      subscription: order.id as number,
      event: 'order-placed',
      amount: out.total,
      note: out.name,
    });
    return ok(await orderOut(req, order), 201);
  }),
};

const listOrders: Endpoint = {
  path: `${BASE}/orders`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const { page, limit } = paging(req);
      const status = query(req, 'status');
      const where: Row[] = [{ partner: { equals: partner.id } }];
      if (status) where.push({ status: { in: status.split(',') } });
      const res = await req.payload.find({
        collection: 'partner-subscriptions',
        where: { and: where } as never,
        sort: '-createdAt',
        page,
        limit,
        depth: 0,
        overrideAccess: true,
      });
      return ok(
        await Promise.all((res.docs as unknown as Row[]).map((o) => orderOut(req, o))),
        200,
        { page, limit, total: res.totalDocs },
      );
    },
    { needs: 'any' },
  ),
};

const getOrder: Endpoint = {
  path: `${BASE}/orders/:id`,
  method: 'get',
  handler: withPartner(
    async (req, partner) => {
      const o = await myOrder(req, partner);
      return o ? ok(await orderOut(req, o)) : fail('not-found', 'Order not found.');
    },
    { needs: 'any' },
  ),
};

const submitPayment: Endpoint = {
  path: `${BASE}/orders/:id/payment`,
  method: 'post',
  handler: withPartner(async (req, partner) => {
    const o = await myOrder(req, partner);
    if (!o) return fail('not-found', 'Order not found.');
    if (!['awaiting-payment', 'rejected'].includes(String(o.status))) {
      return fail('conflict', 'This order is not waiting for payment.');
    }
    const b = await body(req);
    const utr = String(b.utr ?? '').trim();
    if (utr.length < 6 || utr.length > 40)
      return fail('validation', 'Enter the UTR / reference number from your payment.', {
        utr: 'Required.',
      });
    const method = ['upi', 'bank-transfer', 'cash', 'other'].includes(String(b.method))
      ? String(b.method)
      : 'upi';
    let proof: number | null = null;
    if (req.file) {
      const saved = await saveUpload(req, partner.id, 'payment-proof');
      if (saved instanceof Response) return saved;
      proof = saved.id;
    }
    // Whole rupees, like every amount in the API.
    const paidAmount =
      Number.isFinite(Number(b.paidAmount)) && Number(b.paidAmount) > 0
        ? Math.round(Number(b.paidAmount))
        : Number(o.total);
    const updated = (await req.payload.update({
      collection: 'partner-subscriptions',
      id: Number(o.id),
      data: {
        status: 'payment-submitted',
        rejectionNote: null,
        payment: { method, utr, paidAmount, proof, submittedAt: new Date().toISOString() },
      } as never,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Row;
    alertStaff(req.payload, partner.id, {
      title: `Payment to check: ₹${paidAmount.toLocaleString('en-IN')}`,
      body: `${partner.businessName} · ${String(o.packageName)} · UTR ${utr}`,
      url: adminUrl('partner-subscriptions', Number(o.id)),
      tag: `order-${o.id}`,
    });
    await ledger(req.payload, {
      partner: partner.id,
      subscription: Number(o.id),
      event: 'payment-submitted',
      amount: paidAmount,
      note: `UTR ${utr}`,
    });
    return ok(await orderOut(req, updated));
  }),
};

const cancelOrder: Endpoint = {
  path: `${BASE}/orders/:id/cancel`,
  method: 'post',
  handler: withPartner(async (req, partner) => {
    const o = await myOrder(req, partner);
    if (!o) return fail('not-found', 'Order not found.');
    if (o.status !== 'awaiting-payment')
      return fail('conflict', 'Only an unpaid order can be cancelled.');
    const updated = (await req.payload.update({
      collection: 'partner-subscriptions',
      id: Number(o.id),
      data: { status: 'cancelled' } as never,
      depth: 0,
      overrideAccess: true,
    })) as unknown as Row;
    return ok(await orderOut(req, updated));
  }),
};

export const commerceEndpoints: Endpoint[] = [
  listPackages,
  getPackage,
  createOrder,
  listOrders,
  getOrder,
  submitPayment,
  cancelOrder,
];
