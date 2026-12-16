import type { Endpoint, PayloadRequest } from 'payload';
import type { PartnerDoc } from '../auth.js';
import { ORDER_STATUS } from '../constants.js';
import { marketSettings } from '../settings.js';
import { ledger } from '../ledger.js';
import { saveUpload } from './account.js';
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

async function packageOut(req: PayloadRequest, p: Row) {
  const price = Number(p.price ?? 0);
  const gstRate = Number(p.gstRate ?? 0);
  const gstAmount = rupees((price * gstRate) / 100);
  const leads = Number(p.leadCount ?? 0);
  return {
    id: Number(p.id),
    name: String(p.name),
    tier: (p.tier as string) ?? null,
    description: (p.description as string) ?? null,
    moveKinds: (p.moveKinds as string[]) ?? [],
    cities: await Promise.all(((p.cities as unknown[]) ?? []).map((c) => cityRef(req, c))),
    leadCount: leads,
    validityDays: Number(p.validityDays ?? 0),
    price,
    gstRate,
    gstAmount,
    total: price + gstAmount,
    pricePerLead: leads ? rupees(price / leads) : null,
    maxPerDay: (p.maxPerDay as number) ?? null,
    badLeadAllowancePct: Number(p.badLeadAllowancePct ?? 0),
    highlights: ((p.highlights as { text: string }[]) ?? []).map((h) => h.text),
  };
}

/** Packages this partner can buy: active, in their cities and kinds of move. */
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
  // A partner who has not set cities/kinds yet sees everything (and is reminded to set them).
  return all.filter(
    (p) =>
      (!cities.length ||
        ((p.cities as unknown[]) ?? []).map(idOf).some((c) => cities.includes(c))) &&
      (!kinds.length || ((p.moveKinds as string[]) ?? []).some((k) => kinds.includes(k))),
  );
}

/** How to pay, shown with an order that is waiting for payment. */
async function payInstructions(req: PayloadRequest, order: Row) {
  const s = await marketSettings(req.payload);
  const qr = s.qrImage as { url?: string } | number | null | undefined;
  const qrUrl = qr && typeof qr === 'object' ? (qr.url ?? null) : null;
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
  return {
    id: Number(o.id),
    orderNumber: String(o.orderNumber),
    status,
    statusLabel: ORDER_STATUS.find((s) => s.value === status)?.label ?? status,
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
      method: ((o.payment as Row)?.method as string) ?? null,
      utr: ((o.payment as Row)?.utr as string) ?? null,
      proofFileId: idOf((o.payment as Row)?.proof) ? Number(idOf((o.payment as Row)?.proof)) : null,
      submittedAt: iso((o.payment as Row)?.submittedAt),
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
      return fail('conflict', 'You already have 3 orders waiting. Pay or cancel one first.');
    const out = await packageOut(req, p);
    const order = (await req.payload.create({
      collection: 'partner-subscriptions',
      data: {
        partner: partner.id,
        package: out.id,
        packageName: out.name,
        tier: out.tier,
        moveKinds: out.moveKinds,
        cities: out.cities.filter(Boolean).map((c) => c!.id),
        leadCount: out.leadCount,
        validityDays: out.validityDays,
        maxPerDay: out.maxPerDay,
        badLeadAllowancePct: out.badLeadAllowancePct,
        price: out.price,
        gstRate: out.gstRate,
        gstAmount: out.gstAmount,
        total: out.total,
        status: 'awaiting-payment',
      } as never,
      overrideAccess: true,
    })) as unknown as Row;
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
    const paidAmount =
      Number.isFinite(Number(b.paidAmount)) && Number(b.paidAmount) > 0
        ? Number(b.paidAmount)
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
