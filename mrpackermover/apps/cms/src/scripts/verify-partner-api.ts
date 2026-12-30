/**
 * The partner marketplace, end to end, through the real HTTP API the partner app uses.
 *
 * Signs three test movers up, verifies two of them, sells them a package through the QR /
 * screenshot / approval flow, switches selling on with a test rule, submits a REAL quote
 * through the website's /api/quote, and checks the lead reaches exactly two partners, never
 * a third; then works the lead, reports it, takes it back, gives it free, holds another
 * lead, refuses a repeat customer, runs the sweep, and checks every partner sees only their
 * own data. Restores the marketplace settings and removes everything it created.
 *
 *   PARTNER_PUSH_DISABLED=1 PARTNER_TICK_SECRET=test-tick npx next start -p 3111 -H 127.0.0.1
 *   PARTNER_TICK_SECRET=test-tick CMS_URL=http://127.0.0.1:3111 npx tsx src/scripts/verify-partner-api.ts
 */
import fs from 'node:fs';

const envFile = fs.existsSync('.env') ? fs.readFileSync('.env', 'utf8') : '';
for (const rawLine of envFile.split('\n')) {
  const line = rawLine.trim();
  const eq = line.indexOf('=');
  if (!line || line.startsWith('#') || eq < 1) continue;
  const key = line.slice(0, eq).trim();
  if (!/^[A-Z0-9_]+$/.test(key) || process.env[key] !== undefined) continue;
  process.env[key] = line
    .slice(eq + 1)
    .trim()
    .replace(/^["']|["']$/g, '');
}

const BASE = process.env.CMS_URL ?? 'http://localhost:3000';
const API = `${BASE}/api/partner/v1`;
const TICK = process.env.PARTNER_TICK_SECRET ?? '';
const PHONES = ['9900000101', '9900000102', '9900000103', '9900000104'];
const CUSTOMER = 'Partner Test Customer';
const DESK_ADMIN = 'partner-desk.admin@example.test';
const PKG = 'Test Package (verify-partner-api)';

const { FEEDBACK_QUESTIONS_DEFAULT } = await import('../partner/constants.js');
const { getPayload } = await import('payload');
const { default: config } = await import('../payload.config.js');
const payload = await getPayload({ config });

let pass = 0;
let fail = 0;
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) pass += 1;
  else fail += 1;
  console.info(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Emails the test server wrote instead of sending (start it with EMAIL_PROVIDER=outbox and
 * EMAIL_OUTBOX_DIR; give this script the same EMAIL_OUTBOX_DIR). Newest first.
 */
const OUTBOX = process.env.EMAIL_OUTBOX_DIR ?? '';
function mailsTo(to: string): { subject: string; text: string; at: string }[] {
  if (!OUTBOX || !fs.existsSync(OUTBOX)) return [];
  return fs
    .readdirSync(OUTBOX)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(`${OUTBOX}/${f}`, 'utf8')))
    .filter((m) => m.to === to)
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}
const lastCode = (to: string, kind: 'verification' | 'password reset'): string | null =>
  mailsTo(to)
    .find((m) => m.subject.includes(kind))
    ?.subject.match(/\d{6}/)?.[0] ?? null;
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(
  method: string,
  path: string,
  token?: string | null,
  json?: unknown,
): Promise<{ status: number; body: J }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as J };
}
// A 1x1 PNG, for document and payment-proof uploads.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
async function upload(
  path: string,
  token: string,
  fields: Record<string, unknown>,
): Promise<{ status: number; body: J }> {
  const form = new FormData();
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'doc.png');
  form.append('_payload', JSON.stringify(fields));
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as J };
}

/* ── Clean slate ─────────────────────────────────────────────────────────── */
async function sweepTestData(): Promise<void> {
  await sweepPartnerData();
  // The city the test picked on Google Maps (hidden, added from the partner app).
  for (const l of (
    await payload.find({
      collection: 'locations',
      where: {
        and: [{ name: { equals: 'Ballia' } }, { fromPartnerApp: { equals: true } }],
      } as never,
      limit: 5,
      depth: 0,
      draft: true,
      overrideAccess: true,
    })
  ).docs) {
    await payload
      .delete({
        collection: 'locations',
        id: l.id,
        overrideAccess: true,
        context: { skipBuild: true },
      })
      .catch(() => undefined);
  }
  const { clearPlaceIndex } = await import('../lib/lead-classify.js');
  clearPlaceIndex();
}

async function sweepPartnerData(): Promise<void> {
  const partners = (
    await payload.find({
      collection: 'partners',
      where: { phone: { in: PHONES } } as never,
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
  ).docs;
  const pids = partners.map((p) => p.id);
  const leads = (
    await payload.find({
      collection: 'leads',
      where: { name: { equals: CUSTOMER } } as never,
      limit: 50,
      depth: 0,
      overrideAccess: true,
    })
  ).docs;
  const lids = leads.map((l) => l.id);
  const db = (payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<unknown> } })
    .drizzle;
  const { sql } = await import('@payloadcms/db-postgres');
  if (pids.length || lids.length) {
    // The ledger is append-only through Payload; the test removes its own rows directly.
    if (pids.length) await db.execute(sql`DELETE FROM partner_ledger WHERE partner_id IN ${pids}`);
    if (lids.length) await db.execute(sql`DELETE FROM partner_ledger WHERE lead_id IN ${lids}`);
    if (pids.length) {
      await db.execute(
        sql`DELETE FROM partner_referrals WHERE referrer_id IN ${pids} OR referred_id IN ${pids}`,
      );
    }
  }
  for (const c of [
    'partner-complaints',
    'partner-feedback',
    'partner-lead-requests',
    'lead-allocations',
    'partner-tickets',
    'partner-notifications',
    'partner-devices',
    'partner-subscriptions',
    'partner-files',
  ] as const) {
    if (!pids.length) continue;
    const rows = (
      await payload.find({
        collection: c,
        where: { partner: { in: pids } } as never,
        limit: 500,
        depth: 0,
        overrideAccess: true,
      })
    ).docs;
    for (const r of rows) await payload.delete({ collection: c, id: r.id, overrideAccess: true });
  }
  for (const id of lids) {
    const a = (
      await payload.find({
        collection: 'lead-allocations',
        where: { lead: { equals: id } } as never,
        limit: 10,
        overrideAccess: true,
      })
    ).docs;
    for (const r of a)
      await payload.delete({ collection: 'lead-allocations', id: r.id, overrideAccess: true });
    await payload.delete({ collection: 'leads', id, overrideAccess: true });
  }
  for (const id of pids) await payload.delete({ collection: 'partners', id, overrideAccess: true });
  for (const p of (
    await payload.find({
      collection: 'lead-packages',
      where: { name: { equals: PKG } } as never,
      limit: 5,
      overrideAccess: true,
    })
  ).docs) {
    await payload.delete({ collection: 'lead-packages', id: p.id, overrideAccess: true });
  }
}

const originalSettings = await payload.findGlobal({
  slug: 'partner-marketplace',
  depth: 0,
  overrideAccess: true,
});
await sweepTestData();
// Partners can only buy once Payment details are set. The server keeps settings for 15 s.
await payload.updateGlobal({
  slug: 'partner-marketplace',
  data: { upiId: 'mrmoverpacker@testbank', payeeName: 'MrMoverPacker' } as never,
  overrideAccess: true,
});
await wait(16000);

try {
  const noida = (
    await payload.find({
      collection: 'locations',
      where: { and: [{ name: { equals: 'Noida' } }, { type: { equals: 'city' } }] } as never,
      limit: 1,
      depth: 0,
      draft: true,
      overrideAccess: true,
    })
  ).docs[0];
  if (!noida) throw new Error('No Noida city in this database');
  const admin = (
    await payload.find({
      collection: 'users',
      where: { role: { equals: 'admin' } } as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0];

  /* 1. Sign-up and sign-in */
  const bad = await call('POST', '/auth/signup', null, {
    businessName: 'X',
    phone: '123',
    password: 'short',
  });
  check(
    'sign-up checks every field (email is required; the ID number is not asked yet)',
    bad.status === 422 &&
      Boolean(
        bad.body.error?.fields?.phone &&
        bad.body.error?.fields?.password &&
        bad.body.error?.fields?.email,
      ) &&
      !bad.body.error?.fields?.identity,
  );
  const wrongIds = await call('POST', '/auth/signup', null, {
    businessName: 'Wrong Ids Movers',
    ownerName: 'Owner',
    phone: '9900000105',
    password: 'Partner!2026x',
    email: 'wrong-ids@example.test',
    gstNumber: '29AAGCB7383J1Z5',
    aadhaarNumber: '2345 6789 0125',
    acceptAgreement: true,
  });
  check(
    'a mistyped GST or Aadhaar number is caught (check digits)',
    wrongIds.status === 422 &&
      Boolean(wrongIds.body.error?.fields?.gstNumber && wrongIds.body.error?.fields?.aadhaarNumber),
    JSON.stringify(wrongIds.body.error?.fields ?? {}),
  );
  // Partner 1 is a GST business, partner 2 gives a PAN, partner 3 an Aadhaar number.
  const IDS: Record<string, string>[] = [
    { gstNumber: '29aagcb7383j1z4' },
    { panNumber: 'ABCDE1234F' },
    { aadhaarNumber: '2345 6789 0124' },
  ];
  const tokens: string[] = [];
  for (const [i, phone] of PHONES.slice(0, 3).entries()) {
    const r = await call('POST', '/auth/signup', null, {
      businessName: `Test Movers ${i + 1}`,
      ownerName: `Owner ${i + 1}`,
      phone,
      password: 'Partner!2026x',
      email: `partner${i + 1}@example.test`,
      ...IDS[i],
      city: noida.id,
      acceptAgreement: true,
    });
    tokens.push(r.body.data?.token ?? '');
  }
  check(
    'three movers sign up and get a token',
    tokens.every((t) => t.length > 40),
  );
  {
    const [m1, m2, m3] = await Promise.all(
      tokens.map(async (t) => (await call('GET', '/me', t)).body.data),
    );
    const raw3 = JSON.stringify(m3);
    check(
      'GST, PAN and Aadhaar are kept as given; a GST number fills the PAN; Aadhaar keeps only the last 4',
      m1?.gstNumber === '29AAGCB7383J1Z4' &&
        m1?.panNumber === 'AAGCB7383J' &&
        m2?.panNumber === 'ABCDE1234F' &&
        m3?.aadhaarLast4 === '0124' &&
        !raw3.includes('234567890124') &&
        !m1?.profileCompletion?.missingKeys?.includes('identity'),
      JSON.stringify({ g: m1?.gstNumber, p1: m1?.panNumber, a: m3?.aadhaarLast4 }),
    );
    const noId = await call('PATCH', '/me', tokens[1]!, { panNumber: '' });
    check(
      'a partner cannot remove their only ID number',
      noId.status === 422 && Boolean(noId.body.error?.fields?.identity),
    );
  }

  /* 1b. Email verification: a code is emailed at sign-up */
  {
    const t1 = tokens[0]!;
    const code = lastCode('partner1@example.test', 'verification');
    const me0 = (await call('GET', '/me', t1)).body.data;
    check(
      'sign-up emails a 6-digit verification code; the email is not verified yet',
      Boolean(code) &&
        me0?.emailVerified === false &&
        me0?.profileCompletion?.missingKeys?.includes('emailVerified'),
      `code ${code ? 'found' : 'missing'} (EMAIL_OUTBOX_DIR set: ${Boolean(OUTBOX)})`,
    );
    const tooSoon = await call('POST', '/me/email/send-code', t1);
    check('a new code only after a minute (429)', tooSoon.status === 429, `${tooSoon.status}`);
    const wrong = await call('POST', '/me/email/verify', t1, {
      code: code === '000000' ? '111111' : '000000',
    });
    check(
      'a wrong code is refused, with the tries left',
      wrong.status === 422 && /4 tries left/.test(wrong.body.error?.fields?.code ?? ''),
      JSON.stringify(wrong.body.error ?? ''),
    );
    const right = await call('POST', '/me/email/verify', t1, { code });
    check(
      'the right code verifies the email',
      right.status === 200 && right.body.data?.emailVerified === true,
      `${right.status}`,
    );
    const again = await call('POST', '/me/email/send-code', t1);
    check(
      'a verified email needs no new code (409 already-verified)',
      again.status === 409 && again.body.error?.code === 'already-verified',
    );
    const noMail = await call('PATCH', '/me', t1, { email: '' });
    check(
      'the email cannot be removed from the profile',
      noMail.status === 422 && Boolean(noMail.body.error?.fields?.email),
    );
    // A code proves only the address it went to: changing the email (even within the
    // minute before a new code may be sent) makes the old code useless.
    const oldCode = lastCode('partner2@example.test', 'verification');
    const moved = await call('PATCH', '/me', tokens[1]!, { email: 'Partner2b@Example.test' });
    const stale = await call('POST', '/me/email/verify', tokens[1]!, { code: oldCode });
    check(
      'a code sent to an old address cannot verify a new one; the new address gets its own',
      moved.status === 200 &&
        moved.body.data?.email === 'partner2b@example.test' &&
        moved.body.data?.emailVerified === false &&
        stale.status === 422 &&
        Boolean(lastCode('partner2b@example.test', 'verification')),
      `${moved.status} ${stale.status}`,
    );
  }
  const dup = await call('POST', '/auth/signup', null, {
    businessName: 'Again',
    ownerName: 'Again',
    phone: PHONES[0],
    password: 'Partner!2026x',
    email: 'again@example.test',
    panNumber: 'ABCDE1234F',
    acceptAgreement: true,
  });
  check('the same phone cannot sign up twice', dup.status === 409);
  const login = await call('POST', '/auth/login', null, {
    phone: `+91 ${PHONES[0]}`,
    password: 'Partner!2026x',
  });
  check(
    'sign-in with phone + password (any format of the number)',
    login.status === 200 && Boolean(login.body.data?.token),
  );
  const [tA, tB, tC] = tokens as [string, string, string];
  check('no token: refused', (await call('GET', '/me')).status === 401);
  check(
    'a forged token: refused',
    (await call('GET', '/me', `${tA.split('.')[0]}.forged`)).status === 401,
  );
  const custLike = await fetch(`${BASE}/api/account/me`, {
    headers: { authorization: `Bearer ${tA}`, cookie: `mpm_session=${tA}` },
  });
  check('a partner token is not a website-customer session', custLike.status === 401);

  /* 2. Profile and documents */
  for (const t of tokens)
    await call('PATCH', '/me', t, {
      serviceCities: [noida.id],
      moveKinds: ['local-household', 'intercity-household'],
      address: 'Sector 62, Noida',
    });
  const me = await call('GET', '/me', tA);
  check(
    'profile shows cities, kinds and what is missing',
    me.body.data?.serviceCities?.[0]?.name === 'Noida' &&
      me.body.data?.profileCompletion?.missing?.includes('Aadhaar card'),
  );
  check(
    'what is missing also comes as stable keys (for the app to translate)',
    me.body.data?.profileCompletion?.missingKeys?.includes('aadhaar') &&
      me.body.data?.profileCompletion?.missingKeys?.length ===
        me.body.data?.profileCompletion?.missing?.length,
  );
  const tooLong = await call('PATCH', '/me', tA, { about: 'x'.repeat(1001) });
  check(
    'too much text is refused clearly (422 with the field), not a server error',
    tooLong.status === 422 && Boolean(tooLong.body.error?.fields?.about),
    `${tooLong.status}`,
  );
  for (const kind of ['aadhaar', 'pan', 'bank-proof']) await upload('/me/documents', tA, { kind });
  const docs = await call('GET', '/me/documents', tA);
  check(
    'each document says its file type',
    docs.body.data?.documents?.find((d: J) => d.kind === 'pan')?.mimeType === 'image/png',
  );
  check(
    'documents upload; all required in moves the account to review',
    docs.body.data?.allRequiredSubmitted === true &&
      (await call('GET', '/me', tA)).body.data?.status === 'under-review',
  );
  const qUpload = await (async () => {
    const form = new FormData();
    form.append('file', new Blob([PNG], { type: 'image/png' }), 'pan.png');
    const r = await fetch(`${API}/me/documents?kind=pan`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tB}` },
      body: form,
    });
    return r.status;
  })();
  check('a document kind can also be sent in the URL', qUpload === 201);
  const fileId = docs.body.data?.documents?.find((d: J) => d.kind === 'pan')?.fileId;
  const own = await fetch(`${API}/files/${fileId}`, { headers: { authorization: `Bearer ${tA}` } });
  const other = await fetch(`${API}/files/${fileId}`, {
    headers: { authorization: `Bearer ${tC}` },
  });
  check(
    "a partner can open their own file, not another partner's",
    own.status === 200 && other.status === 404,
  );

  /* Verify A and B (C stays unverified for now) */
  const pA = (
    await payload.find({
      collection: 'partners',
      where: { phone: { equals: PHONES[0] } } as never,
      limit: 1,
      overrideAccess: true,
    })
  ).docs[0]!;
  const pB = (
    await payload.find({
      collection: 'partners',
      where: { phone: { equals: PHONES[1] } } as never,
      limit: 1,
      overrideAccess: true,
    })
  ).docs[0]!;
  const pC = (
    await payload.find({
      collection: 'partners',
      where: { phone: { equals: PHONES[2] } } as never,
      limit: 1,
      overrideAccess: true,
    })
  ).docs[0]!;
  for (const p of [pA, pB])
    await payload.update({
      collection: 'partners',
      id: p.id,
      data: { status: 'verified' } as never,
      overrideAccess: true,
      user: admin as never,
    });
  check(
    'staff verify a partner (stamped who and when)',
    Boolean(
      ((await payload.findByID({ collection: 'partners', id: pA.id, overrideAccess: true })) as J)
        .verifiedAt,
    ),
  );
  await wait(800);
  check(
    'verifying the partner approves the documents they sent',
    ((await call('GET', '/me/documents', tA)).body.data?.documents ?? [])
      .filter((d: J) => d.required)
      .every((d: J) => d.status === 'approved'),
  );
  const sneaky = await payload.update({
    collection: 'partners',
    id: pA.id,
    data: { passwordHash: 'x', sessionVersion: 99 } as never,
    overrideAccess: true,
    depth: 0,
  });
  check(
    'nobody can overwrite the password or sessions by editing the record',
    (sneaky as J).sessionVersion !== 99 && (await call('GET', '/me', tA)).status === 200,
  );

  /* 3. Packages, buying, payment approval */
  const pkg = await payload.create({
    collection: 'lead-packages',
    data: {
      name: PKG,
      tier: 'starter',
      moveKinds: ['local-household', 'intercity-household'],
      cities: [noida.id],
      leadCount: 10,
      validityDays: 30,
      price: 5000,
      gstRate: 18,
      badLeadAllowancePct: 15,
      dailyLeadMin: 2,
      active: true,
      highlights: [{ text: 'Shared with at most 2 movers' }],
    } as never,
    overrideAccess: true,
  });
  const list = await call('GET', '/packages', tA);
  const mine = (list.body.data ?? []).find((p: J) => p.id === pkg.id);
  check(
    'packages show price, GST and total',
    mine?.gstAmount === 900 && mine?.total === 5900 && mine?.pricePerLead === 590,
  );
  const blocked = await call('GET', '/packages', tC);
  check('an unverified partner can still see packages', blocked.status === 200);
  // The app saves the partner's cities with PATCH /me and sends only the package: the
  // order uses the profile (reported by the app team, 17 Dec 2026).
  const fromProfile = await call('POST', '/orders', tA, { packageId: pkg.id });
  check(
    'an order without picks uses the cities and kinds saved on the profile',
    fromProfile.status === 201 &&
      fromProfile.body.data?.cities?.[0]?.name === 'Noida' &&
      fromProfile.body.data?.moveKinds?.length === 2,
    `${fromProfile.status} ${JSON.stringify(fromProfile.body.error ?? '')}`,
  );
  await call('POST', `/orders/${fromProfile.body.data?.id}/cancel`, tA);
  const byName = await call('POST', '/orders', tA, {
    packageId: pkg.id,
    cities: ['noida'],
    moveKinds: ['Home move, local'],
  });
  check(
    'cities and kinds can also be sent by name',
    byName.status === 201 && byName.body.data?.moveKinds?.join() === 'local-household',
    `${byName.status} ${JSON.stringify(byName.body.error ?? '')}`,
  );
  await call('POST', `/orders/${byName.body.data?.id}/cancel`, tA);
  await call('PATCH', '/me', tC, { serviceCities: [], moveKinds: [] });
  const noArea = await call('POST', '/orders', tC, { packageId: pkg.id });
  check(
    'no picks and an empty profile: 409 service-area-required (asks for the kinds of move)',
    noArea.status === 409 &&
      noArea.body.error?.code === 'service-area-required' &&
      Boolean(noArea.body.error?.fields?.moveKinds),
    `${noArea.status} ${JSON.stringify(noArea.body.error ?? '')}`,
  );
  await call('PATCH', '/me', tC, {
    serviceCities: [noida.id],
    moveKinds: ['local-household', 'intercity-household'],
  });
  const orders: J[] = [];
  for (const t of [tA, tB]) {
    const o = await call('POST', '/orders', t, {
      packageId: pkg.id,
      moveKinds: ['local-household', 'intercity-household'],
    });
    orders.push(o.body.data);
  }
  check(
    'buying creates an order waiting for payment, with how to pay',
    orders[0]?.status === 'awaiting-payment' &&
      orders[0]?.payWith?.amount === 5900 &&
      orders[0]?.payWith?.reference === orders[0]?.orderNumber,
  );
  const noUtr = await upload(`/orders/${orders[0]!.id}/payment`, tA, {});
  check('payment proof needs the UTR', noUtr.status === 422);
  for (const [i, t] of [tA, tB].entries())
    await upload(`/orders/${orders[i]!.id}/payment`, t, { utr: `UTR12345678${i}`, method: 'upi' });
  check(
    'the payment screenshot and UTR are sent',
    (await call('GET', `/orders/${orders[0]!.id}`, tA)).body.data?.status === 'payment-submitted',
  );
  check(
    "a partner cannot open another partner's order",
    (await call('GET', `/orders/${orders[0]!.id}`, tB)).status === 404,
  );
  for (const o of orders)
    await payload.update({
      collection: 'partner-subscriptions',
      id: o.id,
      data: { status: 'active' } as never,
      overrideAccess: true,
      user: admin as never,
    });
  const approved = (await call('GET', `/orders/${orders[0]!.id}`, tA)).body.data;
  check(
    'staff approve: the package starts, with its end date and leads',
    approved?.status === 'active' && approved?.leads?.left === 10 && approved?.daysLeft === 30,
  );
  /* 3a. A daily minimum: the package promises leads every day */
  const badMin = await payload
    .create({
      collection: 'lead-packages',
      data: {
        name: PKG,
        leadCount: 10,
        validityDays: 30,
        price: 100,
        gstRate: 18,
        maxPerDay: 2,
        dailyLeadMin: 3,
        active: false,
      } as never,
      overrideAccess: true,
    })
    .then(() => '')
    .catch((e: Error & { data?: unknown }) => `${e.message} ${JSON.stringify(e.data ?? '')}`);
  check(
    'a package minimum cannot be more than its "Max leads a day"',
    /Max leads a day/.test(badMin),
    badMin,
  );
  check(
    'the package and the order show the daily minimum',
    mine?.dailyLeadMin === 2 && approved?.dailyLeadMin === 2,
  );
  const meMin = (await call('GET', '/me', tA)).body.data;
  check(
    'the profile shows the daily minimum, and that leads cannot be paused',
    meMin?.dailyLeadMin === 2 && meMin?.canPause === false,
    JSON.stringify({ min: meMin?.dailyLeadMin, canPause: meMin?.canPause }),
  );
  const noPause = await call('PATCH', '/me', tA, { paused: true });
  check(
    'a partner cannot pause leads while the minimum runs (409 daily-minimum)',
    noPause.status === 409 && noPause.body.error?.code === 'daily-minimum',
    `${noPause.status} ${JSON.stringify(noPause.body.error ?? '')}`,
  );
  const lowCap = await call('PATCH', '/me', tA, { dailyLeadCap: 1 });
  const okCap = await call('PATCH', '/me', tA, { dailyLeadCap: 3 });
  check(
    'nor set their daily limit below it',
    lowCap.status === 422 &&
      Boolean(lowCap.body.error?.fields?.dailyLeadCap) &&
      okCap.status === 200 &&
      okCap.body.data?.dailyLeadCap === 3,
  );
  await call('PATCH', '/me', tA, { dailyLeadCap: null });
  check(
    'Home shows today against the minimum',
    (await call('GET', '/home', tA)).body.data?.leads?.todayMinimum === 2,
  );

  /* 3b. A package where the partner picks cities: ₹6,000 for 60 leads, GST included */
  const otherCity = (
    await payload.find({
      collection: 'locations',
      where: {
        and: [
          { type: { equals: 'city' } },
          { id: { not_equals: noida.id } },
          { _status: { equals: 'published' } },
        ],
      } as never,
      limit: 2,
      depth: 0,
      draft: true,
      overrideAccess: true,
    })
  ).docs as J[];
  const pick = await payload.create({
    collection: 'lead-packages',
    data: {
      name: PKG,
      tier: 'starter',
      leadCount: 60,
      validityDays: 60,
      price: 6000,
      priceIncludesGst: true,
      gstRate: 18,
      maxCities: 2,
      active: true,
    } as never,
    overrideAccess: true,
  });
  const pickOut = ((await call('GET', '/packages', tA)).body.data ?? []).find(
    (x: J) => x.id === pick.id,
  );
  check(
    'a "pick your cities" package: any city, any kind, GST inside the price',
    pickOut?.anyCity === true &&
      pickOut?.maxCities === 2 &&
      pickOut?.moveKinds?.length >= 6 &&
      pickOut?.total === 6000 &&
      pickOut?.gstAmount === 915 &&
      pickOut?.price === 5085 &&
      pickOut?.pricePerLead === 100,
    JSON.stringify(
      pickOut && { total: pickOut.total, gst: pickOut.gstAmount, per: pickOut.pricePerLead },
    ),
  );
  const tooMany = await call('POST', '/orders', tA, {
    packageId: pick.id,
    cities: [noida.id, ...otherCity.map((c) => c.id)],
    moveKinds: ['local-household'],
  });
  check(
    'no more cities than the package allows',
    tooMany.status === 422 && /up to 2/.test(tooMany.body.error?.fields?.cities ?? ''),
  );
  const picked = await call('POST', '/orders', tA, {
    packageId: pick.id,
    cities: [noida.id, otherCity[0]!.id],
    moveKinds: ['local-household', 'office'],
  });
  check(
    'the order keeps the cities and kinds the partner picked, and the price to pay',
    picked.status === 201 &&
      picked.body.data?.cities?.length === 2 &&
      picked.body.data?.moveKinds?.join(',') === 'local-household,office' &&
      picked.body.data?.total === 6000 &&
      picked.body.data?.payWith?.amount === 6000,
  );
  await call('POST', `/orders/${picked.body.data?.id}/cancel`, tA);
  const draftCity = (
    await payload.find({
      collection: 'locations',
      where: { and: [{ type: { equals: 'city' } }, { _status: { equals: 'draft' } }] } as never,
      limit: 1,
      depth: 0,
      draft: true,
      overrideAccess: true,
    })
  ).docs[0] as J | undefined;
  if (draftCity) {
    const notLive = await call('POST', '/orders', tA, {
      packageId: pick.id,
      cities: [draftCity.id],
      moveKinds: ['local-household'],
    });
    check(
      'a city not on our website can be bought too (partners pick any city)',
      notLive.status === 201,
      `${notLive.status} ${JSON.stringify(notLive.body.error ?? '')}`,
    );
    await call('POST', `/orders/${notLive.body.data?.id}/cancel`, tA);
  }
  {
    // Any city from Google Maps: a new one is added as a hidden city, a known one is reused.
    const google = await call('POST', '/orders', tA, {
      packageId: pick.id,
      cities: [{ name: 'Ballia', state: 'Uttar Pradesh', placeId: 'test', lat: 25.76, lng: 84.15 }],
      moveKinds: ['intercity-household'],
    });
    const ballia = (
      await payload.find({
        collection: 'locations',
        where: { name: { equals: 'Ballia' } } as never,
        limit: 1,
        depth: 0,
        draft: true,
        overrideAccess: true,
      })
    ).docs[0] as J | undefined;
    check(
      'a city picked on Google Maps is added as a hidden city and the order covers it',
      google.status === 201 &&
        google.body.data?.cities?.[0]?.name === 'Ballia' &&
        ballia?.fromPartnerApp === true &&
        ballia?._status === 'draft' &&
        ballia?.type === 'city',
      `${google.status} ${JSON.stringify(google.body.error ?? '')} ${ballia?._status}`,
    );
    await call('POST', `/orders/${google.body.data?.id}/cancel`, tA);
    const gurgaon = (
      await payload.find({
        collection: 'locations',
        where: { and: [{ name: { equals: 'Gurgaon' } }, { type: { equals: 'city' } }] } as never,
        limit: 1,
        depth: 0,
        draft: true,
        overrideAccess: true,
      })
    ).docs[0] as J | undefined;
    const known = await call('PATCH', '/me', tC, {
      serviceCities: [{ name: 'Gurugram', state: 'Haryana' }, noida.id],
    });
    check(
      'a Google city we already know (another spelling) is reused, not added again',
      known.status === 200 &&
        known.body.data?.serviceCities?.some((c: J) => c.id === gurgaon?.id) &&
        (
          await payload.count({
            collection: 'locations',
            where: { name: { equals: 'Gurugram' } } as never,
            overrideAccess: true,
          })
        ).totalDocs === 0,
      JSON.stringify(known.body.data?.serviceCities ?? known.body.error),
    );
    // Guards: a name containing one of our cities is that city (it must never take that
    // city's leads); unknown typed text and other scripts are refused.
    const delhi = (
      await payload.find({
        collection: 'locations',
        where: { and: [{ name: { equals: 'Delhi' } }, { type: { equals: 'city' } }] } as never,
        limit: 1,
        depth: 0,
        draft: true,
        overrideAccess: true,
      })
    ).docs[0] as J | undefined;
    const cantt = await call('PATCH', '/me', tC, {
      serviceCities: [{ name: 'Delhi Cantonment', state: 'Delhi', lat: 28.59, lng: 77.13 }],
    });
    const typed = await call('PATCH', '/me', tC, { serviceCities: [{ name: 'Siwan' }] });
    const hindi = await call('PATCH', '/me', tC, {
      serviceCities: [{ name: 'पटना', lat: 25.59, lng: 85.13 }],
    });
    check(
      'a city name containing one of ours is that city; typed or non-English names are refused',
      cantt.status === 200 &&
        cantt.body.data?.serviceCities?.[0]?.id === delhi?.id &&
        (
          await payload.count({
            collection: 'locations',
            where: { name: { in: ['Delhi Cantonment', 'Siwan'] } } as never,
            overrideAccess: true,
          })
        ).totalDocs === 0 &&
        typed.status === 422 &&
        /map search/.test(typed.body.error?.fields?.serviceCities ?? '') &&
        hindi.status === 422 &&
        /English/.test(hindi.body.error?.fields?.serviceCities ?? ''),
      `${cantt.status} ${JSON.stringify(cantt.body.data?.serviceCities)} ${typed.status} ${hindi.status}`,
    );
    await call('PATCH', '/me', tC, {
      serviceCities: [noida.id],
      moveKinds: ['local-household', 'intercity-household'],
    });
    // A lead from the new city is now recognised (the server's own city list is refreshed).
    const fromBallia = (await (
      await fetch(`${BASE}/api/leads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: CUSTOMER,
          phone: `95${String(Date.now()).slice(-8)}`,
          pickup: 'Harpur, Ballia, Uttar Pradesh',
          dropLocation: 'Sector 62, Noida',
          service: 'Home Shifting',
        }),
      })
    ).json()) as { doc?: { id?: number } };
    let ballLead: J = {};
    for (let i = 0; i < 20 && fromBallia.doc?.id; i += 1) {
      await wait(400);
      ballLead = (await payload.findByID({
        collection: 'leads',
        id: fromBallia.doc.id,
        depth: 0,
        overrideAccess: true,
      })) as J;
      if (ballLead.pickupCity) break;
    }
    check(
      'and a lead from that city is matched to it',
      Boolean(ballia) && String(ballLead.pickupCity) === String(ballia?.id),
      `${String(ballLead.pickupCity)} vs ${String(ballia?.id)}`,
    );
  }

  await wait(800);
  const n1 = await call('GET', '/notifications', tA);
  check(
    'the partner is told the payment was approved',
    (n1.body.data ?? []).some((n: J) => n.type === 'payment-approved'),
  );
  {
    const approved = (await call('GET', '/orders', tA)).body.data?.find(
      (o: J) => o.status === 'active',
    );
    check(
      'an order says how much was paid and the screenshot type',
      typeof approved?.payment?.paidAmount === 'number' &&
        'proofMimeType' in (approved?.payment ?? {}),
      JSON.stringify(approved?.payment),
    );
  }

  /* 4. Selling: switch on with a test rule; a real website quote */
  await payload.updateGlobal({
    slug: 'partner-marketplace',
    data: {
      enabled: true,
      maxPartnersPerLead: 2,
      staleAfterHours: 48,
      keepRules: [],
      otherLeads: 'partners',
      sellLostKept: true,
      neverSellAccountCustomers: true,
      agreementText: 'Test partner agreement.\n\nLeads are shared with up to 2 movers.',
      referralsEnabled: true,
      referralRewardLeads: 3,
      referralWelcomeLeads: 2,
      appLink: 'https://example.test/app',
      feedbackQuestions: FEEDBACK_QUESTIONS_DEFAULT.map(({ question, type, required }) => ({
        question,
        type,
        required,
      })),
    } as never,
    overrideAccess: true,
  });
  // The CMS server keeps these settings for 15 seconds; this test changes them from
  // another process, so give the server's copy time to expire.
  await wait(16000);
  // C verified too now, with no package: must never get the lead.
  await payload.update({
    collection: 'partners',
    id: pC.id,
    data: { status: 'verified' } as never,
    overrideAccess: true,
  });
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const q = await fetch(`${BASE}/api/quote`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.61' },
    body: JSON.stringify({
      name: CUSTOMER,
      phone,
      from: 'Sector 62, Noida',
      to: 'Sector 18, Noida',
      service: 'Home Shifting',
      moveDate: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
    }),
  });
  check('the website quote form works exactly as before', q.status === 200);
  let lead: J | undefined;
  for (let i = 0; i < 30; i += 1) {
    await wait(500);
    lead = (
      await payload.find({
        collection: 'leads',
        where: { name: { equals: CUSTOMER } } as never,
        depth: 0,
        limit: 1,
        overrideAccess: true,
      })
    ).docs[0] as J;
    if (lead?.marketStatus === 'offered') break;
  }
  const allocs = (
    await payload.find({
      collection: 'lead-allocations',
      where: { lead: { equals: lead?.id } } as never,
      depth: 0,
      overrideAccess: true,
    })
  ).docs as J[];
  check(
    'the lead is classified and sold to exactly 2 partners',
    allocs.length === 2 && lead?.marketStatus === 'offered',
    `${allocs.length} partners, ${lead?.marketStatus}: ${lead?.marketReason}`,
  );
  check(
    'never to the partner without a package',
    !allocs.some((a) => String(a.partner) === String(pC.id)),
  );
  check(
    'each in its own slot, with the reason recorded',
    new Set(allocs.map((a) => a.slot)).size === 2 && allocs.every((a) => a.ruleName && a.why),
  );
  await wait(800);
  check(
    'both partners get a "new lead" notification',
    (await call('GET', '/notifications', tA)).body.data?.some((n: J) => n.type === 'new-lead') &&
      (await call('GET', '/notifications', tB)).body.data?.some((n: J) => n.type === 'new-lead'),
  );

  /* 5. Working the lead */
  const leadList = (await call('GET', '/leads', tA)).body;
  const la = leadList.data?.[0];
  check(
    'the partner sees the lead in their list',
    Boolean(la?.id) && la?.customer?.phone === phone,
  );
  const wonTab = await call('GET', '/leads?stage=won', tA);
  check(
    'the list counts every tab (all and each stage), whichever tab is open',
    leadList.counts?.all === leadList.total &&
      leadList.counts?.new >= 1 &&
      wonTab.body.counts?.all === leadList.counts?.all &&
      wonTab.body.total === 0,
    JSON.stringify(leadList.counts),
  );
  const detail = (await call('GET', `/leads/${la.id}`, tA)).body.data;
  check(
    'lead detail: customer, move, shared with 2',
    detail?.customer?.name === CUSTOMER &&
      detail?.move?.pickupCity?.name === 'Noida' &&
      detail?.sharedWithPartners === 2,
  );
  const leaked = JSON.stringify(detail);
  check(
    'nothing internal leaks (our notes, staff, source, other partner)',
    !/noteLog|assignedTo|sourceIp|rawPayload|Test Movers 2/.test(leaked),
  );
  check(
    'another partner cannot open it',
    (await call('GET', `/leads/${la.id}`, tC)).status === 404,
  );
  const missingAmount = await call('PATCH', `/leads/${la.id}`, tA, { stage: 'quoted' });
  check(
    'quoting needs an amount',
    missingAmount.status === 422 && Boolean(missingAmount.body.error?.fields?.quoteAmount),
  );
  const quoted = await call('PATCH', `/leads/${la.id}`, tA, { stage: 'quoted', quoteAmount: 8500 });
  check(
    'the partner records their quote',
    quoted.body.data?.stage === 'quoted' && quoted.body.data?.quoteAmount === 8500,
  );
  const lb = (await call('GET', '/leads', tB)).body.data?.[0];
  const noDate = await call('PATCH', `/leads/${lb?.id}`, tB, { stage: 'follow-up' });
  check(
    'a follow-up needs a date',
    noDate.status === 422 && Boolean(noDate.body.error?.fields?.dueAt),
  );
  await call('PATCH', `/leads/${lb?.id}`, tB, {
    stage: 'follow-up',
    dueAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const dueB = (await call('GET', '/leads?due=today', tB)).body.data ?? [];
  const homeB = (await call('GET', '/home', tB)).body.data;
  check(
    '"due today" list matches the Home count',
    dueB.length === 1 && dueB[0]?.id === lb?.id && homeB?.leads?.dueToday === 1,
    `${dueB.length} vs ${homeB?.leads?.dueToday}`,
  );
  await call('POST', `/leads/${la.id}/notes`, tA, { body: 'Customer wants Sunday morning.' });
  for (let i = 0; i < 3; i += 1)
    await call('POST', `/leads/${la.id}/contact`, tA, { channel: 'call' });
  const quickTaps = (await call('GET', `/leads/${la.id}`, tA)).body.data;
  check(
    'three quick call taps count as one attempt',
    quickTaps?.contact?.count === 1,
    String(quickTaps?.contact?.count),
  );
  {
    // Two more attempts, each "16 minutes" after the last (moved back in time here).
    const { sql } = await import('@payloadcms/db-postgres');
    const db = (payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<unknown> } })
      .drizzle;
    for (let i = 0; i < 2; i += 1) {
      await db.execute(
        sql`UPDATE lead_allocations SET last_contact_at = now() - interval '16 minutes' WHERE id = ${Number(la.id)}`,
      );
      await call('POST', `/leads/${la.id}/contact`, tA, { channel: 'call' });
    }
  }
  const afterCalls = (await call('GET', `/leads/${la.id}`, tA)).body.data;
  check(
    'notes and spaced call attempts are kept',
    afterCalls?.notes?.length === 1 && afterCalls?.contact?.count === 3,
  );
  const rep = await call('POST', `/leads/${la.id}/report`, tA, { reason: 'wrong-number' });
  check(
    'a wrong number after 3 spaced attempts is credited automatically',
    rep.body.data?.badLead?.decision === 'credited',
  );
  check(
    'a lead can only be reported once',
    (await call('POST', `/leads/${la.id}/report`, tA, { reason: 'fake', note: 'again' })).status ===
      409,
  );
  await wait(1200);
  const pkgAfter = (await call('GET', `/orders/${orders[0]!.id}`, tA)).body.data;
  check(
    'the credit returns the lead to the package',
    pkgAfter?.leads?.delivered === 1 &&
      pkgAfter?.leads?.credited === 1 &&
      pkgAfter?.leads?.left === 10,
    JSON.stringify(pkgAfter?.leads),
  );

  /* 6. Admin control: a third partner, take back, free lead */
  let third = '';
  try {
    await payload.create({
      collection: 'lead-allocations',
      data: { lead: lead!.id, partner: pC.id, free: true } as never,
      overrideAccess: true,
      user: admin as never,
    });
  } catch (e) {
    third = (e as Error).message;
  }
  check(
    'staff cannot give a lead to a third partner',
    /already with 2 partners/i.test(third),
    third,
  );
  const allocB = allocs.find((a) => String(a.partner) === String(pB.id))!;
  await payload.update({
    collection: 'lead-allocations',
    id: allocB.id,
    data: { status: 'revoked', revokeReason: 'Test take-back' } as never,
    overrideAccess: true,
    user: admin as never,
  });
  await wait(1200);
  check(
    "taking a lead back removes the partner's access",
    (await call('GET', '/leads', tB)).body.data?.length === 0,
  );
  check(
    'and tells them',
    (await call('GET', '/notifications', tB)).body.data?.some(
      (n: J) => n.type === 'lead-taken-back',
    ),
  );
  const free = await payload.create({
    collection: 'lead-allocations',
    data: { lead: lead!.id, partner: pC.id, free: true } as never,
    overrideAccess: true,
    user: admin as never,
  });
  check(
    'staff can give a free lead to a partner with no package',
    (free as J).source === 'free' && (free as J).slot === 2,
  );

  /* 7. Hold, and a repeat customer */
  const held = await payload.create({
    collection: 'leads',
    data: {
      name: CUSTOMER,
      phone: `97${phone.slice(2)}`,
      pickup: 'Sector 50, Noida',
      service: 'Home Shifting',
      marketMode: 'hold',
    } as never,
    overrideAccess: true,
  });
  const repeat = await payload.create({
    collection: 'leads',
    data: {
      name: CUSTOMER,
      phone,
      pickup: 'Sector 15, Noida',
      service: 'Home Shifting',
      status: 'new',
    } as never,
    overrideAccess: true,
  });
  await wait(6000);
  const heldNow = (await payload.findByID({
    collection: 'leads',
    id: held.id,
    depth: 0,
    overrideAccess: true,
  })) as J;
  const repeatNow = (await payload.findByID({
    collection: 'leads',
    id: repeat.id,
    depth: 0,
    overrideAccess: true,
  })) as J;
  check('a held lead is never sold', heldNow.marketStatus === 'held', String(heldNow.marketStatus));
  check(
    'a customer already given to partners is not sold again',
    repeatNow.marketStatus === 'not-sellable' && /already/i.test(String(repeatNow.marketReason)),
    String(repeatNow.marketReason),
  );

  /* 8. The sweep */
  const noSecret = await fetch(`${BASE}/api/partner-admin/tick`, { method: 'POST' });
  const withSecret = await fetch(`${BASE}/api/partner-admin/tick`, {
    method: 'POST',
    headers: { 'x-tick-secret': TICK },
  });
  check(
    'the 5-minute sweep needs its secret',
    noSecret.status === 403 && withSecret.status === 200,
  );

  /* 8b. Leads we keep: a city's first N a day, a connection, Lost leads, the rest */
  // A partner who never ticked Noida in their profile still gets Noida leads: the package
  // they paid for decides.
  await call('PATCH', '/me', tA, { serviceCities: [] });
  await payload.updateGlobal({
    slug: 'partner-marketplace',
    data: {
      keepRules: [
        { cities: [noida.id], dailyLimit: 1, enabled: true },
        { connection: 'IVR', enabled: true },
      ],
    } as never,
    overrideAccess: true,
  });
  // The CMS server keeps these settings for 15 seconds; this test changes them from
  // another process, so give the server's copy time to expire.
  await wait(16000);
  const keepLead = async (suffix: string, extra: Record<string, unknown> = {}) => {
    const created = (await payload.create({
      collection: 'leads',
      data: {
        name: CUSTOMER,
        phone: `96${String(Date.now()).slice(-6)}${suffix}`,
        pickup: 'Sector 44, Noida',
        dropLocation: 'Sector 75, Noida',
        service: 'Home Shifting',
        ...extra,
      } as never,
      overrideAccess: true,
    })) as J;
    let row: J = created;
    for (let i = 0; i < 30; i += 1) {
      await wait(500);
      row = (await payload.findByID({
        collection: 'leads',
        id: created.id,
        depth: 0,
        overrideAccess: true,
      })) as J;
      if (row.marketStatus && row.marketStatus !== 'not-checked') break;
    }
    return row;
  };
  const k1 = await keepLead('11');
  check(
    'a city we keep: the first lead of the day stays with our team',
    k1.marketStatus === 'kept' && /1 of 1 today/.test(String(k1.marketReason)),
    `${k1.marketStatus}: ${k1.marketReason}`,
  );
  const k2 = await keepLead('12');
  check(
    'over the daily number, the next one goes to partners',
    k2.marketStatus === 'offered' && /already kept 1 today/.test(String(k2.marketReason)),
    `${k2.marketStatus}: ${k2.marketReason}`,
  );
  check(
    'even to a partner whose profile cities are empty (their package decides)',
    (
      await payload.find({
        collection: 'lead-allocations',
        where: { and: [{ lead: { equals: k2.id } }, { partner: { equals: pA.id } }] } as never,
        overrideAccess: true,
      })
    ).totalDocs === 1,
  );
  // Staff give the kept lead by hand, leaving the order empty: the partner's best package
  // pays for it.
  let byHand: J | null = null;
  let byHandError = '';
  try {
    byHand = (await payload.create({
      collection: 'lead-allocations',
      data: { lead: k1.id, partner: pA.id } as never,
      depth: 0,
      overrideAccess: true,
      user: admin as never,
    })) as J;
  } catch (e) {
    byHandError = (e as Error).message;
  }
  check(
    'staff can give a lead by hand, paid from the partner’s package',
    byHand?.source === 'admin' && typeof byHand?.subscription === 'number',
    byHandError || JSON.stringify({ source: byHand?.source, sub: byHand?.subscription }),
  );
  const k3 = await keepLead('13', { source: 'webhook', sourceDetail: 'CallerDesk IVR' });
  check(
    'a connection we keep (IVR) stays with us, even when the city is full for the day',
    k3.marketStatus === 'kept' && /IVR/.test(String(k3.marketReason)),
    `${k3.marketStatus}: ${k3.marketReason}`,
  );
  await payload.update({
    collection: 'leads',
    id: k1.id,
    data: { status: 'lost' } as never,
    overrideAccess: true,
    user: admin as never,
  });
  let k1Now: J = k1;
  for (let i = 0; i < 20; i += 1) {
    await wait(500);
    k1Now = (await payload.findByID({
      collection: 'leads',
      id: k1.id,
      depth: 0,
      overrideAccess: true,
    })) as J;
    if (k1Now.marketStatus === 'offered') break;
  }
  check(
    'a kept lead our team marks Lost goes to partners',
    k1Now.marketStatus === 'offered',
    `${k1Now.marketStatus}: ${k1Now.marketReason}`,
  );
  const sim = (await (await import('../partner/engine.js')).simulate(payload, 1)) as J;
  check(
    'the settings preview replays the day: kept, to partners, by rule',
    sim.leads >= 3 && sim.kept >= 1 && sim.toPartners >= 1 && sim.keptBy.length >= 1,
    JSON.stringify({ leads: sim.leads, kept: sim.kept, toPartners: sim.toPartners }),
  );
  /* 8c. Partners below today's minimum come first */
  {
    const { sql: q } = await import('@payloadcms/db-postgres');
    const dbx = (
      payload.db as unknown as { drizzle: { execute: (x: unknown) => Promise<unknown> } }
    ).drizzle;
    await dbx.execute(
      q`UPDATE partner_subscriptions SET daily_lead_min = 0 WHERE id = ${Number(orders[0]!.id)}`,
    );
    await dbx.execute(
      q`UPDATE partner_subscriptions SET daily_lead_min = 50 WHERE id = ${Number(orders[1]!.id)}`,
    );
    const { candidatesFor } = await import('../partner/engine.js');
    const cands = await candidatesFor(
      payload,
      { pickupCity: noida.id, moveKind: 'local-household', phone: '9811100000' },
      new Set(),
    );
    check(
      "a partner below today's minimum is served first",
      cands[0]?.partnerId === pB.id &&
        cands[0]?.belowMin === true &&
        cands.some((c) => c.partnerId === pA.id && !c.belowMin),
      JSON.stringify(cands.map((c) => [c.partnerId, c.belowMin])),
    );
    await payload.updateGlobal({
      slug: 'partner-marketplace',
      data: {
        keepRules: [{ cities: [noida.id], enabled: true }],
        fillDailyMinimums: true,
      } as never,
      overrideAccess: true,
    });
    await wait(16000);
    const k4 = await keepLead('14');
    const k4Given = (
      await payload.find({
        collection: 'lead-allocations',
        where: { lead: { equals: k4.id } } as never,
        depth: 0,
        overrideAccess: true,
      })
    ).docs as J[];
    check(
      'with "give them leads we would keep" on, a kept lead goes only to the partner below the minimum',
      k4.marketStatus === 'offered' &&
        k4Given.length === 1 &&
        String(k4Given[0]?.partner) === String(pB.id) &&
        /below today/.test(String(k4.marketReason)),
      `${k4.marketStatus}: ${k4.marketReason} -> ${k4Given.length}`,
    );
    await dbx.execute(
      q`UPDATE partner_subscriptions SET daily_lead_min = 2 WHERE id IN ${[Number(orders[0]!.id), Number(orders[1]!.id)]}`,
    );
  }
  await payload.updateGlobal({
    slug: 'partner-marketplace',
    data: { keepRules: [], fillDailyMinimums: false } as never,
    overrideAccess: true,
  });

  /* 9. Home, meta, support, devices */
  const home = (await call('GET', '/home', tA)).body.data;
  check(
    'home: packages, lead counts, unread, alerts',
    home?.packages?.length === 1 &&
      typeof home?.leads?.thisMonth === 'number' &&
      typeof home?.unreadNotifications === 'number',
  );
  const meta = (await call('GET', '/meta')).body.data;
  check(
    'meta: partners are offered only cities live on our website; every city for lead requests',
    meta?.cities?.length > 0 &&
      meta?.allCities?.length >= meta?.cities?.length &&
      !meta?.cities?.some((c: J) => c.id === draftCity?.id) &&
      meta?.allCities?.some((c: J) => c.name === 'Noida'),
    `${meta?.cities?.length} live of ${meta?.allCities?.length}`,
  );
  check(
    'meta: the support numbers (before sign-in too) and the privacy policy link',
    meta?.support &&
      'phone' in meta.support &&
      'whatsapp' in meta.support &&
      /\/privacy$/.test(meta?.privacyUrl ?? ''),
    JSON.stringify({ support: meta?.support, privacyUrl: meta?.privacyUrl }),
  );
  check(
    'meta: the partner agreement text from the CMS',
    /Test partner agreement/.test(meta?.agreement?.text ?? ''),
  );
  check(
    'meta: dropdown lists and cities for the app',
    meta?.moveKinds?.length > 3 &&
      meta?.cities?.some((c: J) => c.name === 'Noida') &&
      meta?.badLeadReasons?.length === 6,
  );
  check(
    'devices: an Expo push token registers',
    (
      await call('POST', '/devices', tA, {
        token: 'ExponentPushToken[verify-test-1]',
        platform: 'expo',
        appVersion: '1.0.0',
      })
    ).status === 200,
  );
  check(
    'devices: a junk token is refused',
    (await call('POST', '/devices', tA, { token: 'not-a-token', platform: 'expo' })).status === 422,
  );
  const t1 = await call('POST', '/tickets', tA, {
    category: 'payment',
    subject: 'Test ticket',
    message: 'Is my payment received?',
  });
  check('support: open a ticket', t1.status === 201 && t1.body.data?.messages?.length === 1);
  const tk = (await payload.findByID({
    collection: 'partner-tickets',
    id: t1.body.data.id,
    overrideAccess: true,
  })) as J;
  await payload.update({
    collection: 'partner-tickets',
    id: tk.id,
    data: { messages: [...tk.messages, { body: 'Yes, received. Thank you.' }] } as never,
    overrideAccess: true,
    user: admin as never,
  });
  const tview = (await call('GET', `/tickets/${tk.id}`, tA)).body.data;
  check(
    'support: staff reply arrives in the app, marked from staff',
    tview?.messages?.length === 2 &&
      tview?.messages?.[1]?.from === 'staff' &&
      tview?.lastFromStaff === true,
  );
  check(
    'support: contacts and categories',
    (await call('GET', '/support', tA)).body.data?.ticketCategories?.length > 3,
  );
  // The 5-minute sweep may hand this partner a lead (and a new notification) meanwhile, so
  // check that everything from before "mark all read" is read.
  const markedAt = Date.now();
  const rd = await call('POST', '/notifications/read', tA, { all: true });
  const stillUnread = ((await call('GET', '/notifications?unread=true&limit=50', tA)).body.data ??
    []) as J[];
  check(
    'notifications can be marked read',
    rd.status === 200 &&
      stillUnread.every((n) => new Date(n.createdAt).getTime() > markedAt - 1000),
    JSON.stringify(stillUnread.map((n) => [n.type, n.createdAt])),
  );

  /* 10. Profile photo */
  const ph = await upload('/me/photo', tA, {});
  const photoId = ph.body.data?.photo?.fileId;
  check('a profile photo uploads and shows on the profile', ph.status === 201 && photoId > 0);
  const phFile = await fetch(`${API}/files/${photoId}`, {
    headers: { authorization: `Bearer ${tA}` },
  });
  check(
    'the app can load the photo',
    phFile.status === 200 && (phFile.headers.get('content-type') ?? '').startsWith('image/'),
  );
  const pdfForm = new FormData();
  pdfForm.append(
    'file',
    new Blob([Buffer.from('%PDF-1.4 test')], { type: 'application/pdf' }),
    'a.pdf',
  );
  const pdf = await fetch(`${API}/me/photo`, {
    method: 'POST',
    headers: { authorization: `Bearer ${tA}` },
    body: pdfForm,
  });
  check('a PDF is not accepted as a profile photo', pdf.status === 422);
  const ph2 = await upload('/me/photo', tA, {});
  const oldGone = await payload
    .findByID({ collection: 'partner-files', id: photoId, overrideAccess: true })
    .then(() => false)
    .catch(() => true);
  check(
    'a new photo replaces the old one (old file deleted)',
    ph2.body.data?.photo?.fileId > photoId && oldGone,
  );
  const unphoto = await call('DELETE', '/me/photo', tA);
  check('the photo can be removed', unphoto.status === 200 && unphoto.body.data?.photo === null);

  /* 11. Customer complaints */
  const wrongLead = await payload
    .create({
      collection: 'partner-complaints',
      data: {
        partner: pC.id,
        allocation: la.id,
        category: 'late',
        summary: 'x',
        details: 'y',
      } as never,
      overrideAccess: true,
      user: admin as never,
    })
    .then(() => '')
    .catch((e: Error) => e.message);
  check(
    "a complaint can only be about one of that partner's leads",
    /not given to this partner/.test(wrongLead),
    wrongLead,
  );
  const comp = (await payload.create({
    collection: 'partner-complaints',
    data: {
      partner: pA.id,
      allocation: la.id,
      category: 'late',
      source: 'phone',
      summary: 'Came 3 hours late for the survey',
      details: 'The customer says the team came at 2 pm instead of 11 am and did not call.',
    } as never,
    overrideAccess: true,
    user: admin as never,
  })) as J;
  check(
    'staff log a complaint: customer filled in from the lead, reply-by set',
    comp.customerName === CUSTOMER && Boolean(comp.replyBy) && comp.status === 'open',
  );
  await wait(800);
  check(
    'the partner is notified, pointing at the complaint',
    (await call('GET', '/notifications', tA)).body.data?.some(
      (n: J) => n.type === 'complaint' && n.data?.complaintId === comp.id,
    ),
  );
  const cl = await call('GET', '/complaints', tA);
  check(
    'the partner sees it, waiting for their reply, linked to the lead',
    cl.body.data?.[0]?.id === comp.id &&
      cl.body.data?.[0]?.needsReply === true &&
      cl.body.needsReply === 1 &&
      cl.body.data?.[0]?.leadId === la.id,
  );
  check(
    'another partner cannot open it',
    (await call('GET', `/complaints/${comp.id}`, tC)).status === 404,
  );
  const homeA = (await call('GET', '/home', tA)).body.data;
  check(
    'Home shows the complaint first',
    homeA?.complaintsToAnswer === 1 && homeA?.alerts?.[0]?.type === 'complaint',
  );
  const reply = await upload(`/complaints/${comp.id}/reply`, tA, {
    body: 'Our truck was stuck in traffic; we called the customer at 10:30.',
  });
  check(
    'the partner replies, with a photo',
    reply.status === 201 &&
      reply.body.data?.status === 'partner-replied' &&
      reply.body.data?.messages?.[0]?.attachmentFileId > 0,
  );
  const noOutcome = await payload
    .update({
      collection: 'partner-complaints',
      id: comp.id,
      data: { status: 'resolved' } as never,
      overrideAccess: true,
      user: admin as never,
    })
    .then(() => '')
    .catch((e: Error) => e.message);
  check('closing a complaint needs the outcome', /Outcome/.test(noOutcome), noOutcome);
  await payload.update({
    collection: 'partner-complaints',
    id: comp.id,
    data: { status: 'resolved', resolution: 'The customer accepted the apology.' } as never,
    overrideAccess: true,
    user: admin as never,
  });
  await wait(800);
  const cv = (await call('GET', `/complaints/${comp.id}`, tA)).body.data;
  check(
    'the partner sees the outcome and is told',
    cv?.status === 'resolved' &&
      /apology/.test(cv?.resolution) &&
      (await call('GET', '/notifications', tA)).body.data?.some(
        (n: J) => n.type === 'complaint-update',
      ),
  );
  check(
    'a closed complaint cannot be replied to',
    (await call('POST', `/complaints/${comp.id}/reply`, tA, { body: 'One more thing here.' }))
      .status === 409,
  );

  /* 12. App feedback */
  const form = (await call('GET', '/feedback/form', tA)).body.data;
  check(
    'feedback form: the questions set in the CMS',
    form?.questions?.length === FEEDBACK_QUESTIONS_DEFAULT.length && form?.canSend === true,
  );
  const missing = await call('POST', '/feedback', tA, { rating: 4, answers: {} });
  const requiredCount = (form?.questions ?? []).filter((q: J) => q.required).length;
  check(
    'required answers are checked',
    missing.status === 422 &&
      Object.keys(missing.body.error?.fields ?? {}).length === requiredCount,
  );
  const answers = Object.fromEntries(
    (form?.questions ?? []).map((q: J) => [
      q.id,
      q.type === 'yes-no' ? 'yes' : q.type === 'rating' ? 4 : 'Faster payment approval',
    ]),
  );
  const fb = await call('POST', '/feedback', tA, {
    rating: 4,
    answers,
    comment: 'Good app',
    appVersion: '1.0.0',
    platform: 'android',
  });
  const savedFb = (
    await payload.find({
      collection: 'partner-feedback',
      where: { partner: { equals: pA.id } } as never,
      limit: 1,
      overrideAccess: true,
    })
  ).docs[0] as J | undefined;
  check(
    'feedback reaches our team with each question and answer',
    fb.status === 201 &&
      savedFb?.rating === 4 &&
      savedFb?.answers?.length === form?.questions?.length &&
      savedFb?.answers?.[0]?.question === form?.questions?.[0]?.question &&
      savedFb?.answers?.[0]?.answer === 'Yes',
  );
  check(
    'one feedback a day',
    (await call('POST', '/feedback', tA, { rating: 5, answers })).body.error?.code ===
      'feedback-sent-today',
  );

  /* 13. Refer a friend */
  const ref = (await call('GET', '/referrals', tA)).body.data;
  check(
    'refer a friend: a code and a ready-to-share message',
    /^MP[A-Z0-9]{6}$/.test(ref?.code) &&
      ref?.enabled === true &&
      ref?.shareMessage?.includes(ref?.code) &&
      ref?.shareMessage?.includes('https://example.test/app') &&
      ref?.headline === 'Get 3 free leads',
  );
  const codeOk = await call('GET', `/auth/referral-code/${String(ref?.code).toLowerCase()}`);
  check(
    'the sign-up screen can check a code (any case)',
    codeOk.body.data?.businessName === 'Test Movers 1' &&
      (await call('GET', '/auth/referral-code/MPXXXXXX')).status === 404,
  );
  const signupD = {
    businessName: 'Test Movers 4',
    ownerName: 'Owner 4',
    phone: PHONES[3],
    password: 'Partner!2026x',
    email: 'partner4@example.test',
    acceptAgreement: true,
  };
  const badCode = await call('POST', '/auth/signup', null, {
    ...signupD,
    referralCode: 'MPNOPE22',
  });
  check(
    'a wrong referral code is pointed out at sign-up',
    badCode.status === 422 && Boolean(badCode.body.error?.fields?.referralCode),
  );
  const signedD = await call('POST', '/auth/signup', null, { ...signupD, referralCode: ref?.code });
  const tD = signedD.body.data?.token as string;
  const firstForm = (await call('GET', '/feedback/form', tD)).body.data;
  check(
    'feedback: questions about leads wait until the partner has had a lead',
    firstForm?.questions?.length > 0 &&
      firstForm.questions.every((q: J) => q.topic === 'app') &&
      form?.questions?.some((q: J) => q.topic === 'leads'),
    JSON.stringify(firstForm?.questions?.map((q: J) => q.topic)),
  );
  const pD = (
    await payload.find({
      collection: 'partners',
      where: { phone: { equals: PHONES[3] } } as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as J;
  const refRow = (
    await payload.find({
      collection: 'partner-referrals',
      where: { referred: { equals: pD?.id } } as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as J | undefined;
  check(
    'signing up with a code records who referred them',
    refRow?.status === 'joined' &&
      String(refRow?.referrer) === String(pA.id) &&
      String(pD?.referredBy) === String(pA.id),
    `${signedD.status} ${JSON.stringify(signedD.body.error ?? '')}`,
  );
  await call('PATCH', '/me', tD, { serviceCities: [noida.id], moveKinds: ['local-household'] });

  /* 13a. Sign-up without an ID number: asked for it before the first purchase */
  {
    const told = ((await call('GET', '/notifications', tD)).body.data ?? []).some(
      (n: J) => n.title === 'One step before you buy a package' && n.data?.screen === 'profile',
    );
    const offer = (await call('GET', '/packages', tD)).body;
    const refused = await call('POST', '/orders', tD, {
      packageId: pkg.id,
      cities: [noida.id],
      moveKinds: ['local-household'],
    });
    check(
      'no ID number at sign-up: told right away, shown before Buy, and asked again at Buy',
      told &&
        offer.buying?.ready === false &&
        offer.buying?.missing?.includes('identity') &&
        refused.status === 409 &&
        refused.body.error?.code === 'profile-incomplete' &&
        Boolean(refused.body.error?.fields?.identity),
      `${refused.status} ${JSON.stringify(offer.buying)}`,
    );
    const home = (await call('GET', '/home', tD)).body.data;
    check(
      'Home asks for the ID number first',
      home?.alerts?.some(
        (a: J) => a.type === 'profile' && /GST, PAN or Aadhaar/.test(a.message ?? ''),
      ),
    );
    // A day later, still without it: one reminder from the sweep, and only one.
    const { sql } = await import('@payloadcms/db-postgres');
    await (
      payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<unknown> } }
    ).drizzle.execute(
      sql`UPDATE partners SET created_at = now() - interval '25 hours' WHERE id = ${pD.id}`,
    );
    for (let i = 0; i < 2; i += 1)
      await fetch(`${BASE}/api/partner-admin/tick`, {
        method: 'POST',
        headers: { 'x-tick-secret': TICK },
      });
    const reminders = ((await call('GET', '/notifications', tD)).body.data ?? []).filter(
      (n: J) => n.title === 'Complete your profile to buy a package',
    );
    check('a day later, one reminder (not one every 5 minutes)', reminders.length === 1);
    const added = await call('PATCH', '/me', tD, { panNumber: 'PQRST6789K' });
    check(
      'once the PAN is added, buying is open',
      added.body.data?.buying?.ready === true &&
        (await call('GET', '/packages', tD)).body.buying?.ready === true,
    );
  }
  await payload.update({
    collection: 'partners',
    id: pD.id,
    data: { status: 'verified' } as never,
    overrideAccess: true,
    user: admin as never,
  });
  const oD = (
    await call('POST', '/orders', tD, {
      packageId: pkg.id,
      cities: [noida.id],
      moveKinds: ['local-household'],
    })
  ).body.data;
  await upload(`/orders/${oD?.id}/payment`, tD, { utr: 'UTR998877665', method: 'upi' });
  // A payment cannot be approved before the partner is verified (their days would run
  // without leads).
  await payload.update({
    collection: 'partners',
    id: pD.id,
    data: { status: 'under-review' } as never,
    overrideAccess: true,
  });
  const tooEarly = await payload
    .update({
      collection: 'partner-subscriptions',
      id: oD.id,
      data: { status: 'active' } as never,
      overrideAccess: true,
      user: admin as never,
    })
    .then(() => '')
    .catch((e: Error) => e.message);
  check(
    'a payment cannot be approved before the partner is verified',
    /not verified yet/.test(tooEarly),
    tooEarly,
  );
  await payload.update({
    collection: 'partners',
    id: pD.id,
    data: { status: 'verified' } as never,
    overrideAccess: true,
    user: admin as never,
  });
  await call('PATCH', '/me', tD, { paused: true }); // allowed: no package running yet
  const beforeA = (await call('GET', `/orders/${orders[0]!.id}`, tA)).body.data?.leads?.total;
  await payload.update({
    collection: 'partner-subscriptions',
    id: oD.id,
    data: { status: 'active' } as never,
    overrideAccess: true,
    user: admin as never,
  });
  let meD: J = {};
  for (let i = 0; i < 20; i += 1) {
    await wait(500);
    meD = (await call('GET', '/me', tD)).body.data;
    if (meD?.paused === false) break;
  }
  await wait(1500); // the referral reward runs in the same background step
  check(
    'approving a package with a daily minimum switches paused leads back on, and says so',
    meD?.paused === false &&
      meD?.dailyLeadMin === 2 &&
      (await call('GET', '/notifications', tD)).body.data?.some(
        (n: J) => n.title === 'New leads are switched on',
      ),
    JSON.stringify({ paused: meD?.paused, min: meD?.dailyLeadMin }),
  );
  const afterA = (await call('GET', `/orders/${orders[0]!.id}`, tA)).body.data?.leads?.total;
  check(
    "the referrer gets 3 free leads when the new mover's first package is approved",
    afterA === beforeA + 3,
    `${beforeA} -> ${afterA}`,
  );
  check(
    'the new mover gets 2 welcome leads on that package',
    (await call('GET', `/orders/${oD.id}`, tD)).body.data?.leads?.total === 12,
  );
  const ref2 = (await call('GET', '/referrals', tA)).body.data;
  check(
    'the referrer sees the history and leads earned, and is told',
    ref2?.stats?.rewarded === 1 &&
      ref2?.stats?.leadsEarned === 3 &&
      ref2?.history?.[0]?.businessName === 'Test Movers 4' &&
      (await call('GET', '/notifications', tA)).body.data?.some((n: J) => n.type === 'referral'),
  );
  const stopReward = await payload
    .update({
      collection: 'partner-referrals',
      id: refRow!.id,
      data: { status: 'joined' } as never,
      overrideAccess: true,
      user: admin as never,
    })
    .then(() => '')
    .catch((e: Error) => e.message);
  check('a reward already given cannot be changed by hand', /Already rewarded/.test(stopReward));
  const meta2 = (await call('GET', '/meta')).body.data;
  check(
    'meta tells the app which menu items to show',
    meta2?.features?.referrals === true && meta2?.complaintCategories?.length > 3,
  );

  /* 13b. Ask for more leads */
  const longNote = await call('POST', '/lead-requests', tB, {
    cities: [noida.id],
    note: 'x'.repeat(1001),
  });
  check(
    'a lead request note is limited to 1000 characters',
    longNote.status === 422 && Boolean(longNote.body.error?.fields?.note),
  );
  const noCity = await call('POST', '/lead-requests', tB, { cities: [], leadsPerWeek: 10 });
  check(
    'a lead request needs at least one city',
    noCity.status === 422 && Boolean(noCity.body.error?.fields?.cities),
  );
  const askRes = await call('POST', '/lead-requests', tB, {
    cities: [noida.id],
    moveKinds: ['local-household'],
    leadsPerWeek: 15,
    note: 'We have two extra trucks this month.',
  });
  check(
    'a partner asks for more leads, and hears a package is on sale there',
    askRes.status === 201 &&
      askRes.body.data?.cities?.[0]?.name === 'Noida' &&
      askRes.body.data?.status === 'new' &&
      askRes.body.data?.matchingPackages >= 1,
  );
  check(
    'their requests are listed in the app',
    (await call('GET', '/lead-requests', tB)).body.data?.length === 1,
  );
  await payload.update({
    collection: 'partner-lead-requests',
    id: askRes.body.data.id,
    data: {
      status: 'in-touch',
      reply: 'We will keep fewer Noida leads for us from Monday.',
    } as never,
    overrideAccess: true,
    user: admin as never,
  });
  await wait(800);
  check(
    'our reply reaches the partner',
    (await call('GET', '/lead-requests', tB)).body.data?.[0]?.reply?.includes('Monday') &&
      (await call('GET', '/notifications', tB)).body.data?.some(
        (n: J) => n.type === 'lead-request',
      ),
  );

  /* 13c. The Partner desk */
  const { deskTodos, demandByCity } = await import('../partner/desk.js');
  await upload(
    `/orders/${(await call('POST', '/orders', tC, { packageId: pkg.id, moveKinds: ['local-household', 'intercity-household'] })).body.data?.id}/payment`,
    tC,
    {
      utr: 'UTR55554444333',
      method: 'upi',
    },
  );
  const todos = await deskTodos(payload);
  const todo = (key: string) => todos.find((t) => t.key === key)?.count ?? 0;
  check(
    'the desk counts what is waiting (a payment to check)',
    todo('payments') >= 1 && todos.length === 7,
    todos.map((t) => `${t.key}=${t.count}`).join(' '),
  );
  const noidaRow = (await demandByCity(payload)).find((r) => r.city === 'Noida');
  check(
    'where partners want leads: Noida with its packages, leads owed and the request',
    Boolean(noidaRow) &&
      (noidaRow?.partners ?? 0) >= 2 &&
      (noidaRow?.owed ?? 0) > 0 &&
      (noidaRow?.perDay ?? 0) > 0 &&
      (noidaRow?.asking ?? 0) >= 1,
    JSON.stringify(noidaRow),
  );
  await payload.create({
    collection: 'users',
    data: {
      name: 'Desk Admin',
      email: DESK_ADMIN,
      password: 'DeskPass!2026x',
      role: 'admin',
    } as never,
    overrideAccess: true,
  });
  const deskLogin = (await (
    await fetch(`${BASE}/api/users/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: DESK_ADMIN, password: 'DeskPass!2026x' }),
    })
  ).json()) as { token?: string };
  const deskPage = await fetch(`${BASE}/admin/partner-desk`, {
    headers: { cookie: `payload-token=${deskLogin.token}` },
  });
  const deskHtml = await deskPage.text();
  check(
    'the Partner desk page opens for an admin, with all three sections and the sidebar row',
    deskPage.status === 200 &&
      deskHtml.includes('Waiting for us') &&
      deskHtml.includes('Payments to check') &&
      deskHtml.includes('Where partners want leads') &&
      deskHtml.includes('What our sharing settings do') &&
      deskHtml.includes('lead minimums') &&
      deskHtml.includes('href="/admin/partner-desk"'),
    `status ${deskPage.status}`,
  );

  {
    const { shortCities } = await import('../partner/desk.js');
    const row = (city: string, perDay: number, given7: number) => ({
      cityId: 1,
      city,
      partners: 1,
      owed: 10,
      perDay,
      asking: 0,
      askedPerWeek: 0,
      leads7: given7,
      kept7: 0,
      given7,
      missed7: 0,
    });
    const short = shortCities([row('Noida', 2, 7), row('Delhi', 1, 14), row('Meerut', 3, 0)]);
    check(
      'cities short of leads: partners need more a day than they get (biggest gap first)',
      short.map((c) => c.city).join() === 'Meerut,Noida' && short[1]?.givenADay === 1,
      JSON.stringify(short.map((c) => [c.city, c.perDay, c.givenADay])),
    );
  }
  const mins = await (await import('../partner/desk.js')).minimumsToday(payload);
  check(
    "today's minimums list every running package that has one",
    mins.length >= 2 && mins.every((m) => m.minimum >= 1),
    JSON.stringify(mins.map((m) => [m.partner, m.today, m.minimum])),
  );
  const withdrawn = await call('POST', `/lead-requests/${askRes.body.data.id}/cancel`, tB);
  check(
    'a partner can withdraw their request; a closed one cannot be withdrawn again',
    withdrawn.body.data?.status === 'cancelled' &&
      (await call('POST', `/lead-requests/${askRes.body.data.id}/cancel`, tB)).status === 409,
  );

  /* 13d. A package whose leads are all delivered tells the partner */
  {
    const { sql } = await import('@payloadcms/db-postgres');
    const { refreshSubscription } = await import('../partner/engine.js');
    await (
      payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<unknown> } }
    ).drizzle.execute(
      sql`UPDATE partner_subscriptions SET extra_leads = -COALESCE(leads_total, 0) WHERE id = ${Number(oD.id)}`,
    );
    await refreshSubscription(payload, oD.id);
    await wait(500);
    check(
      'a package with every lead delivered is marked used up, and the partner is told',
      (await call('GET', `/orders/${oD.id}`, tD)).body.data?.status === 'exhausted' &&
        (await call('GET', '/notifications', tD)).body.data?.some(
          (n: J) => n.title === 'All leads delivered',
        ),
    );
  }

  /* 13e. No payment details yet: buying is refused with a clear message */
  {
    const { setupChecklist } = await import('../partner/desk.js');
    const before = await setupChecklist(payload);
    check(
      'the desk checklist shows what is set up (payment details done)',
      before.find((x) => x.key === 'payments')?.done === true && before.length === 7,
    );
    await payload.updateGlobal({
      slug: 'partner-marketplace',
      data: { upiId: '', qrImage: null, bankDetails: '' } as never,
      overrideAccess: true,
    });
    await wait(16000);
    const noPay = await call('POST', '/orders', tA, {
      packageId: pkg.id,
      moveKinds: ['local-household'],
    });
    const metaNoPay = (await call('GET', '/meta')).body.data;
    check(
      'without payment details: 409 payments-not-ready, and the app is told (features.payments)',
      noPay.status === 409 &&
        noPay.body.error?.code === 'payments-not-ready' &&
        metaNoPay?.features?.payments === false,
      `${noPay.status} ${JSON.stringify(noPay.body.error ?? '')}`,
    );
    check(
      'and the desk checklist flags it as required',
      (await setupChecklist(payload)).some((x) => x.key === 'payments' && !x.done && x.required),
    );
  }

  /* 13f. Sold on the phone: no payment details needed, staff create the order as Active */
  {
    const { priceOf } = await import('../partner/pricing.js');
    const sold = (await payload.create({
      collection: 'partner-subscriptions',
      data: {
        partner: pD.id,
        package: pkg.id,
        status: 'active',
        payment: { method: 'cash' },
      } as never,
      depth: 0,
      overrideAccess: true,
      user: admin as never,
    })) as J;
    await wait(1500);
    check(
      'staff can sell a package by hand: the package fills it in, and Active starts it now',
      sold.packageName === (pkg as J).name &&
        sold.total === priceOf(pkg as J).total &&
        sold.leadsTotal === (pkg as J).leadCount &&
        Boolean(sold.startsAt && sold.endsAt) &&
        (sold.cities as unknown[]).map(Number).includes(Number(noida.id)) &&
        (sold.moveKinds as string[]).includes('local-household'),
      JSON.stringify({
        name: sold.packageName,
        total: sold.total,
        cities: sold.cities,
        kinds: sold.moveKinds,
      }),
    );
    check(
      'and the partner is told it is active',
      ((await call('GET', '/notifications', tD)).body.data ?? []).filter(
        (n: J) => n.type === 'payment-approved',
      ).length >= 2,
    );
  }

  /* 14. Lockout and password */
  for (let i = 0; i < 5; i += 1)
    await call('POST', '/auth/login', null, { phone: PHONES[2], password: 'wrong-password' });
  const locked = await call('POST', '/auth/login', null, {
    phone: PHONES[2],
    password: 'Partner!2026x',
  });
  check('five wrong passwords lock the account for a while', locked.status === 423);
  const changed = await call('POST', '/auth/password', tB, {
    currentPassword: 'Partner!2026x',
    newPassword: 'Partner!2027y',
  });
  check(
    'changing the password signs other phones out',
    changed.status === 200 &&
      (await call('GET', '/me', tB)).status === 401 &&
      (await call('GET', '/me', changed.body.data?.token)).status === 200,
  );

  /* 14b. Forgot password: a code to the verified email, then a new password */
  {
    const { sql } = await import('@payloadcms/db-postgres');
    // Partner 3 verified their email earlier (their sign-up code went out long ago).
    await (
      payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<unknown> } }
    ).drizzle.execute(sql`UPDATE partners SET email_verified_at = now() WHERE id = ${pC.id}`);
    const unknown = await call('POST', '/auth/forgot-password', null, { phone: '9900000199' });
    const unverified = await call('POST', '/auth/forgot-password', null, { phone: PHONES[1] });
    const asked = await call('POST', '/auth/forgot-password', null, { phone: PHONES[2] });
    check(
      'forgot password answers the same for every number (nobody can test who is a partner)',
      unknown.status === 200 &&
        asked.status === 200 &&
        unknown.body.data?.message === asked.body.data?.message,
    );
    check(
      'no reset code goes to an email that was never verified',
      !lastCode('partner2@example.test', 'password reset') && unverified.status === 200,
    );
    const code = lastCode('partner3@example.test', 'password reset');
    const bad = await call('POST', '/auth/reset-password', null, {
      phone: PHONES[2],
      code: code === '000000' ? '111111' : '000000',
      password: 'Partner!2028z',
    });
    check(
      'a wrong reset code is refused',
      bad.status === 422 && Boolean(bad.body.error?.fields?.code),
    );
    const reset = await call('POST', '/auth/reset-password', null, {
      phone: PHONES[2],
      code,
      password: 'Partner!2028z',
    });
    const relogin = await call('POST', '/auth/login', null, {
      phone: PHONES[2],
      password: 'Partner!2028z',
    });
    check(
      'the reset code sets a new password, unlocks the account and signs in',
      Boolean(code) &&
        reset.status === 200 &&
        (reset.body.data?.token ?? '').length > 40 &&
        relogin.status === 200,
      `${reset.status} ${JSON.stringify(reset.body.error ?? '')}`,
    );
    check(
      'every other phone is signed out, and the email is told',
      (await call('GET', '/me', tC)).status === 401 &&
        mailsTo('partner3@example.test').some((m) => /password was changed/.test(m.subject)),
    );
    const reused = await call('POST', '/auth/reset-password', null, {
      phone: PHONES[2],
      code,
      password: 'Partner!2029q',
    });
    check('a reset code works only once', reused.status === 422);
  }
} finally {
  await payload
    .delete({
      collection: 'users',
      where: { email: { equals: DESK_ADMIN } } as never,
      overrideAccess: true,
    })
    .catch(() => undefined);
  await payload.updateGlobal({
    slug: 'partner-marketplace',
    data: originalSettings as never,
    overrideAccess: true,
  });
  await sweepTestData();
}

console.info(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
