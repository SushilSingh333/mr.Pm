/**
 * Lead alerts, proven at the far end: a real lead goes through the real CMS, and an
 * encrypted push arrives at a stand-in push service, decrypts with the device's own key,
 * and says the right thing to the right person.
 *
 * The stand-in is a local HTTPS server playing Google's push service. Its certificate is
 * made by this script on first run and kept in the temp folder; the CMS under test is
 * told to trust it with NODE_EXTRA_CA_CERTS (certificate checks stay ON):
 *
 *   npx tsx src/scripts/verify-lead-alerts.ts --cert      # prints the certificate path
 *   NODE_EXTRA_CA_CERTS=<that path> LEAD_ALERTS_TEST_PUSH_HOSTS=127.0.0.1:4443 \n *     npx next start -p 3111 -H 127.0.0.1
 *   CMS_URL=http://127.0.0.1:3111 npx tsx src/scripts/verify-lead-alerts.ts
 *
 * Needs VAPID keys in apps/cms/.env and `openssl` on the PATH. Creates its own test
 * users, leads and devices and removes them again.
 */
import { createECDH, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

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
const PORT = 4443;
const CUSTOMER = 'Alert Test Customer';
const EMAILS = ['alerts.handler@example.test', 'alerts.sales@example.test'];
const PASSWORD = 'AlertPass!2026x';
const PARTNER_PHONE = '9900000199'; // a test partner, for "partner needs us" alerts

// http_ece is web-push's own dependency: the same code that encrypts, used to decrypt.
const requireFromWebPush = createRequire(createRequire(import.meta.url).resolve('web-push'));
const ece = requireFromWebPush('http_ece') as {
  decrypt: (
    buf: Buffer,
    opts: { version: string; privateKey: ReturnType<typeof createECDH>; authSecret: Buffer },
  ) => Buffer;
};

const { getPayload } = await import('payload');
const { default: config } = await import('../payload.config.js');
const { DEVICE_KEY_PREFIX, isPushServiceUrl } = await import('../lib/lead-alerts.js');
const payload = await getPayload({ config });

let pass = 0;
let fail = 0;
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) {
    pass += 1;
    console.info(`  PASS  ${label}${detail ? ` - ${detail}` : ''}`);
  } else {
    fail += 1;
    console.error(`  FAIL  ${label}${detail ? ` - ${detail}` : ''}`);
  }
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ── A fake device: its own key pair, as a browser makes ─────────────────────── */
interface Device {
  name: string;
  ecdh: ReturnType<typeof createECDH>;
  auth: Buffer;
  endpoint: string;
  received: { title: string; body: string; url: string; vapid: boolean }[];
  gone: boolean;
}
function device(name: string): Device {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    name,
    ecdh,
    auth: randomBytes(16),
    endpoint: `https://127.0.0.1:${PORT}/push/${name}`,
    received: [],
    gone: false,
  };
}
const subscription = (d: Device) => ({
  endpoint: d.endpoint,
  keys: {
    p256dh: d.ecdh.getPublicKey().toString('base64url'),
    auth: d.auth.toString('base64url'),
  },
});
const devices = { handler: device('handler'), sales: device('sales'), stale: device('stale') };

/* ── The stand-in push service ───────────────────────────────────────────────── */
const dir = path.join(os.tmpdir(), 'mpm-lead-alerts-test');
const certPath = path.join(dir, 'cert.pem');
if (!fs.existsSync(certPath)) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-days',
    '30',
    '-keyout',
    path.join(dir, 'key.pem'),
    '-out',
    certPath,
  ]);
}
if (process.argv.includes('--cert')) {
  console.info(certPath);
  process.exit(0);
}
const server = https.createServer(
  {
    key: fs.readFileSync(path.join(dir, 'key.pem')),
    cert: fs.readFileSync(path.join(dir, 'cert.pem')),
  },
  (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const d = Object.values(devices).find((x) => req.url === `/push/${x.name}`);
      if (!d) return void res.writeHead(404).end();
      if (d.gone) return void res.writeHead(410).end();
      try {
        const plain = ece.decrypt(Buffer.concat(chunks), {
          version: 'aes128gcm',
          privateKey: d.ecdh,
          authSecret: d.auth,
        });
        const msg = JSON.parse(plain.toString('utf8')) as {
          title: string;
          body: string;
          url: string;
        };
        d.received.push({
          ...msg,
          vapid: /^vapid t=.+, k=.+/.test(String(req.headers.authorization ?? '')),
        });
        res.writeHead(201).end();
      } catch {
        res.writeHead(400).end();
      }
    });
  },
);
await new Promise<void>((r) => server.listen(PORT, '127.0.0.1', r));

/* ── Clean slate ─────────────────────────────────────────────────────────────── */
async function sweep(): Promise<void> {
  // The test partner: its tickets and ledger rows first (a partner with history is kept).
  const partners = await payload.find({
    collection: 'partners',
    where: { phone: { equals: PARTNER_PHONE } } as never,
    overrideAccess: true,
  });
  for (const p of partners.docs) {
    const tickets = await payload.find({
      collection: 'partner-tickets',
      where: { partner: { equals: p.id } } as never,
      overrideAccess: true,
    });
    for (const t of tickets.docs)
      await payload.delete({ collection: 'partner-tickets', id: t.id, overrideAccess: true });
    const { sql } = await import('@payloadcms/db-postgres');
    await (
      payload.db as unknown as { drizzle: { execute: (q: unknown) => Promise<unknown> } }
    ).drizzle.execute(sql`DELETE FROM partner_ledger WHERE partner_id = ${p.id}`);
    await payload.delete({ collection: 'partners', id: p.id, overrideAccess: true });
  }
  const leads = await payload.find({
    collection: 'leads',
    where: { name: { equals: CUSTOMER } } as never,
    overrideAccess: true,
    limit: 100,
  });
  for (const l of leads.docs)
    await payload.delete({ collection: 'leads', id: l.id, overrideAccess: true });
  const users = await payload.find({
    collection: 'users',
    where: { email: { in: EMAILS } } as never,
    overrideAccess: true,
  });
  for (const u of users.docs) {
    const prefs = await payload.find({
      collection: 'payload-preferences',
      where: { 'user.value': { equals: u.id } } as never,
      overrideAccess: true,
      limit: 100,
    });
    for (const p of prefs.docs)
      await payload.delete({ collection: 'payload-preferences', id: p.id, overrideAccess: true });
    const events = await payload.find({
      collection: 'login-events',
      where: { user: { equals: u.id } } as never,
      overrideAccess: true,
      limit: 100,
    });
    for (const e of events.docs)
      await payload.delete({ collection: 'login-events', id: e.id, overrideAccess: true });
    await payload.delete({ collection: 'users', id: u.id, overrideAccess: true });
  }
}

async function login(email: string): Promise<string> {
  const res = await fetch(`${BASE}/api/users/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const data = (await res.json()) as { token?: string };
  return data.token ?? '';
}
const as = (token: string) => ({
  'content-type': 'application/json',
  authorization: `JWT ${token}`,
});

async function rowsFor(userId: string | number): Promise<number> {
  const res = await payload.find({
    collection: 'payload-preferences',
    where: {
      and: [{ key: { contains: DEVICE_KEY_PREFIX } }, { 'user.value': { equals: userId } }],
    } as never,
    overrideAccess: true,
  });
  return res.totalDocs;
}

await sweep();
try {
  const handler = await payload.create({
    collection: 'users',
    overrideAccess: true,
    data: { name: 'Alert Handler', email: EMAILS[0], password: PASSWORD, role: 'handler' } as never,
  });
  const sales = await payload.create({
    collection: 'users',
    overrideAccess: true,
    data: { name: 'Alert Sales', email: EMAILS[1], password: PASSWORD, role: 'sales' } as never,
  });
  const hToken = await login(EMAILS[0]!);
  const sToken = await login(EMAILS[1]!);
  check('both test users can sign in', Boolean(hToken && sToken));

  /* 1. Turning alerts on */
  const key = await (await fetch(`${BASE}/api/lead-alerts/key`, { headers: as(sToken) })).json();
  check('the server hands out its public key', typeof key.publicKey === 'string' && key.allowed);
  const anon = await fetch(`${BASE}/api/lead-alerts/subscribe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(subscription(devices.sales)),
  });
  check('nobody signed out can save a device', anon.status === 401, `status ${anon.status}`);
  const sneaky = await Promise.all(
    [
      'https://169.254.169.254/latest/meta-data/',
      'https://localhost/internal',
      'https://fcm.googleapis.com.evil.example/x',
      'http://fcm.googleapis.com/fcm/send/x',
    ].map((endpoint) =>
      fetch(`${BASE}/api/lead-alerts/subscribe`, {
        method: 'POST',
        headers: as(hToken),
        body: JSON.stringify({ ...subscription(devices.handler), endpoint }),
      }).then((r) => r.status),
    ),
  );
  check(
    'internal and look-alike addresses are refused',
    sneaky.every((st) => st === 400),
    sneaky.join(','),
  );
  check(
    'the real push services are accepted',
    [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/abc',
      'https://wns2-pn1p.notify.windows.com/w/?token=abc',
    ].every((u) => isPushServiceUrl(u)),
  );

  const on = await fetch(`${BASE}/api/lead-alerts/subscribe`, {
    method: 'POST',
    headers: as(hToken),
    body: JSON.stringify(subscription(devices.handler)),
  });
  const onBody = (await on.json()) as { delivered?: boolean };
  await wait(500);
  check('the handler turns alerts on', on.status === 200, `status ${on.status}`);
  check(
    'a confirmation arrives on that device, encrypted and signed',
    onBody.delivered === true &&
      devices.handler.received[0]?.title === 'Lead alerts are on' &&
      devices.handler.received[0]?.vapid === true,
  );
  await fetch(`${BASE}/api/lead-alerts/subscribe`, {
    method: 'POST',
    headers: as(sToken),
    body: JSON.stringify({ ...subscription(devices.sales), confirm: false }),
  });
  await fetch(`${BASE}/api/lead-alerts/subscribe`, {
    method: 'POST',
    headers: as(sToken),
    body: JSON.stringify({ ...subscription(devices.stale), confirm: false }),
  });
  check('the salesperson has two devices saved', (await rowsFor(sales.id)) === 2);
  devices.handler.received.length = 0;

  /* 2. A new lead from the website */
  const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const quote = await fetch(`${BASE}/api/quote`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.77' },
    body: JSON.stringify({
      name: CUSTOMER,
      phone,
      from: 'Sector 62, Noida',
      to: 'Koramangala, Bengaluru',
      service: 'Home Shifting',
      size: '17',
    }),
  });
  check('the quote form is accepted', quote.status === 200, `status ${quote.status}`);
  await wait(2500);
  const h = devices.handler.received;
  check(
    'the handler gets "New lead" for it',
    h.length === 1 && h[0]!.title === `New lead: ${CUSTOMER}`,
    h.map((m) => m.title).join(' | '),
  );
  check(
    'the alert says what and where, not the phone number',
    h[0]?.body.includes('Home Shifting') === true &&
      h[0]?.body.includes('Noida') === true &&
      !JSON.stringify(h[0]).includes(phone),
    h[0]?.body,
  );
  check('tapping it opens the lead', /^\/admin\/collections\/leads\/\d+$/.test(h[0]?.url ?? ''));
  check(
    'the salesperson is not told about a lead that is not theirs',
    devices.sales.received.length === 0,
  );

  /* 3. The handler gives it to the salesperson */
  const lead = (
    await payload.find({
      collection: 'leads',
      where: { name: { equals: CUSTOMER } } as never,
      overrideAccess: true,
    })
  ).docs[0]!;
  devices.stale.gone = true; // the push service has forgotten this one
  const patch = await fetch(`${BASE}/api/leads/${lead.id}`, {
    method: 'PATCH',
    headers: as(hToken),
    body: JSON.stringify({ assignedTo: sales.id }),
  });
  check('the handler assigns the lead', patch.status === 200, `status ${patch.status}`);
  await wait(2500);
  check(
    'the salesperson gets "Lead given to you"',
    devices.sales.received.length === 1 &&
      devices.sales.received[0]!.title === `Lead given to you: ${CUSTOMER}`,
    devices.sales.received.map((m) => m.title).join(' | '),
  );
  check('the handler is not told about their own action', devices.handler.received.length === 1);
  check('a device the push service has forgotten is removed', (await rowsFor(sales.id)) === 1);

  /* 3b. The salesperson works the lead; then the customer gets in touch again */
  await fetch(`${BASE}/api/leads/${lead.id}`, {
    method: 'PATCH',
    headers: as(sToken),
    body: JSON.stringify({ notes: 'Called, sending a quote.' }),
  });
  await wait(1500);
  const before = devices.sales.received.length;
  const again = await fetch(`${BASE}/api/quote`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.78' },
    body: JSON.stringify({
      name: CUSTOMER,
      phone,
      from: 'Sector 62, Noida',
      to: 'Koramangala, Bengaluru',
      service: 'Home Shifting',
      size: '17',
    }),
  });
  await wait(2500);
  const latest = devices.sales.received.slice(before);
  check(
    'a customer back in touch alerts the owner',
    again.status === 200 &&
      latest.length === 1 &&
      latest[0]!.title === `${CUSTOMER} got in touch again`,
    latest.map((m) => m.title).join(' | ') || `quote status ${again.status}`,
  );

  /* 3c. A partner needs us: support messages reach the team's phones too */
  const partnerApi = `${BASE}/api/partner/v1`;
  const heardBefore = devices.handler.received.length;
  const signedUp = await fetch(`${partnerApi}/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      businessName: 'Alert Test Movers',
      ownerName: 'Alert Owner',
      phone: PARTNER_PHONE,
      password: 'Partner!2026x',
      email: 'alert-partner@example.test',
      panNumber: 'ABCDE1234F',
      acceptAgreement: true,
    }),
  });
  const partnerToken = ((await signedUp.json()) as { data?: { token?: string } }).data?.token;
  await fetch(`${partnerApi}/tickets`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${partnerToken}` },
    body: JSON.stringify({
      category: 'payment',
      subject: 'Payment not showing',
      message: 'I paid at 2 pm, UTR 412345678901.',
    }),
  });
  await wait(2500);
  const heard = devices.handler.received.slice(heardBefore);
  check(
    'a new partner sign-up alerts the team',
    heard.some((m) => m.title === 'New partner: Alert Test Movers'),
    heard.map((m) => m.title).join(' | '),
  );
  const ticketAlert = heard.find((m) => m.title === 'Partner support: Payment not showing');
  check(
    "a partner's support message reaches the team's phones, and opens the ticket",
    Boolean(ticketAlert) &&
      /^\/admin\/collections\/partner-tickets\/\d+$/.test(ticketAlert?.url ?? '') &&
      (ticketAlert?.body ?? '').startsWith('Alert Test Movers: I paid at 2 pm'),
    heard.map((m) => `${m.title} -> ${m.url}`).join(' | '),
  );

  /* 4. Turning alerts off */
  const off = await fetch(`${BASE}/api/lead-alerts/unsubscribe`, {
    method: 'POST',
    headers: as(sToken),
    body: JSON.stringify({ endpoint: devices.sales.endpoint }),
  });
  check('the salesperson turns alerts off', off.status === 200 && (await rowsFor(sales.id)) === 0);

  /* 5. A shared laptop changes hands */
  await fetch(`${BASE}/api/lead-alerts/subscribe`, {
    method: 'POST',
    headers: as(sToken),
    body: JSON.stringify({ ...subscription(devices.handler), confirm: false }),
  });
  check(
    'a device signed into by someone else follows the new person',
    (await rowsFor(handler.id)) === 0 && (await rowsFor(sales.id)) === 1,
  );

  /* 6. The service worker and the iPhone manifest */
  const sw = await fetch(`${BASE}/api/lead-alerts/sw.js`);
  check(
    'the service worker is served for /admin, never cached',
    sw.status === 200 &&
      sw.headers.get('service-worker-allowed') === '/admin' &&
      (sw.headers.get('cache-control') ?? '').includes('no-store') &&
      (await sw.text()).includes("addEventListener('push'"),
  );
  const mf = await fetch(`${BASE}/api/lead-alerts/manifest.webmanifest`);
  const manifest = (await mf.json()) as { display?: string; start_url?: string };
  check(
    'the Home Screen manifest opens the admin as an app',
    manifest.display === 'standalone' && manifest.start_url === '/admin',
  );

  /* 7. With every admin tab closed: the service worker on its own */
  // The exact script the server serves, run the way a browser runs it in the background:
  // no page, just the worker, a push event and a tap on the notification.
  const swSource = await (await fetch(`${BASE}/api/lead-alerts/sw.js`)).text();
  const run = (openWindows: { url: string }[]) => {
    const listeners: Record<string, (e: unknown) => void> = {};
    const shown: { title: string; options: Record<string, unknown> }[] = [];
    const opened: string[] = [];
    const navigated: string[] = [];
    let focused = 0;
    const windows = openWindows.map((w) => ({
      ...w,
      navigate: async (u: string) => void navigated.push(u),
      focus: async () => void (focused += 1),
    }));
    const self = {
      location: { origin: 'https://mrmoverpacker.com' },
      addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
      skipWaiting: () => undefined,
      registration: {
        showNotification: async (title: string, options: Record<string, unknown>) =>
          void shown.push({ title, options }),
      },
      clients: {
        claim: async () => undefined,
        matchAll: async () => windows,
        openWindow: async (u: string) => void opened.push(u),
      },
    };
    new Function('self', swSource)(self);
    const fire = async (type: string, event: Record<string, unknown>) => {
      let done: Promise<unknown> = Promise.resolve();
      listeners[type]?.({ ...event, waitUntil: (p: Promise<unknown>) => (done = p) });
      await done;
    };
    return { fire, shown, opened, navigated, focused: () => focused };
  };
  const pushed = {
    title: `New lead: ${CUSTOMER}`,
    body: 'Home Shifting · Noida',
    url: '/admin/collections/leads/123',
    tag: 'lead-123',
  };

  const closed = run([]);
  await closed.fire('push', { data: { json: () => pushed } });
  const note = closed.shown[0];
  check(
    'tab closed: the alert still shows',
    note?.title === pushed.title &&
      note.options.body === pushed.body &&
      note.options.tag === 'lead-123' &&
      note.options.requireInteraction === true,
  );
  let closedNote = false;
  await closed.fire('notificationclick', {
    notification: { data: note?.options.data, close: () => (closedNote = true) },
  });
  check(
    'tab closed: tapping the alert opens the admin at that lead',
    closedNote && closed.opened[0] === 'https://mrmoverpacker.com/admin/collections/leads/123',
    closed.opened.join(','),
  );

  const open = run([{ url: 'https://mrmoverpacker.com/admin/collections/leads' }]);
  await open.fire('push', { data: { json: () => pushed } });
  await open.fire('notificationclick', {
    notification: { data: open.shown[0]?.options.data, close: () => undefined },
  });
  check(
    'admin already open: the tap reuses that tab instead of opening another',
    open.opened.length === 0 &&
      open.navigated[0] === 'https://mrmoverpacker.com/admin/collections/leads/123' &&
      open.focused() === 1,
  );

  const empty = run([]);
  await empty.fire('push', { data: null });
  check('an empty push still shows a "New lead" alert', empty.shown[0]?.title === 'New lead');
} finally {
  await sweep();
  server.close();
}

console.info(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
