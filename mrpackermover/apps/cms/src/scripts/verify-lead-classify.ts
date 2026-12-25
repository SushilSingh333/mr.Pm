/**
 * Lead classification against our real cities and localities: city found from the kinds of
 * address people and Google actually send, and the right kind of move.
 *   npx tsx src/scripts/verify-lead-classify.ts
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
const { getPayload } = await import('payload');
const { default: config } = await import('../payload.config.js');
const { classify, placeIndex } = await import('../lib/lead-classify.js');
const payload = await getPayload({ config });
const index = await placeIndex(payload, true);
const nameOf = (id: unknown) => (id == null ? null : (index.byId.get(String(id))?.name ?? '?'));

let pass = 0;
let fail = 0;
const check = (label: string, ok: boolean, detail = ''): void => {
  if (ok) pass += 1;
  else fail += 1;
  console.info(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` - ${detail}` : ''}`);
};

const cases: [string, Record<string, unknown>, string | null, string | null, string][] = [
  [
    'Google address, Greater Noida (not Noida)',
    { pickup: 'Plot 1, Yamuna Expy, Sector 17A, Greater Noida, Uttar Pradesh 203201, India' },
    'Greater Noida',
    null,
    'local-household',
  ],
  [
    'short form',
    { pickup: 'Sector 74, Noida', dropLocation: 'Whitefield, Bengaluru' },
    'Noida',
    'Bengaluru',
    'intercity-household',
  ],
  [
    'other spelling: Bangalore, Gurugram',
    { pickup: 'DLF Phase 2, Gurugram, Haryana', dropLocation: 'Whitefield, Bangalore' },
    'Gurgaon',
    'Bengaluru',
    'intercity-household',
  ],
  ['locality only', { pickup: 'Indirapuram' }, 'Ghaziabad', null, 'local-household'],
  ['city written last wins', { pickup: 'Delhi Road, Meerut' }, 'Meerut', null, 'local-household'],
  [
    'Noida Extension means Greater Noida',
    { pickup: 'Gaur City 2, Noida Extension' },
    'Greater Noida',
    null,
    'local-household',
  ],
  [
    'NCR neighbours are a local move',
    { pickup: 'Sector 62, Noida', dropLocation: 'Indirapuram, Ghaziabad' },
    'Noida',
    'Ghaziabad',
    'local-household',
  ],
  [
    'Delhi to Meerut is intercity',
    { pickup: 'Laxmi Nagar, Delhi', dropLocation: 'Shastri Nagar, Meerut' },
    'Delhi',
    'Meerut',
    'intercity-household',
  ],
  [
    'a place we have no record of',
    {
      pickup: 'Harpur, Ballia, Uttar Pradesh 277001, India',
      dropLocation: 'Noida, Uttar Pradesh, India',
      distanceKm: 874,
    },
    null,
    'Noida',
    'intercity-household',
  ],
  [
    'unknown town to a city we know: intercity',
    { pickup: 'Ballia, Uttar Pradesh, India', dropLocation: 'Noida, Uttar Pradesh, India' },
    null,
    'Noida',
    'intercity-household',
  ],
  [
    'a city we know to a town we do not: intercity',
    { pickup: 'Sector 62, Noida', dropLocation: 'Ballia, Uttar Pradesh' },
    'Noida',
    null,
    'intercity-household',
  ],
  [
    'no real destination ("NA") is a move within the city',
    { pickup: 'Sector 62, Noida', dropLocation: 'NA' },
    'Noida',
    null,
    'local-household',
  ],
  [
    'measured distance decides',
    { pickup: 'Sector 15, Faridabad', dropLocation: 'Sector 62, Noida', distanceKm: 31 },
    'Faridabad',
    'Noida',
    'local-household',
  ],
  ['office', { pickup: 'Okhla, Delhi', service: 'Office Shifting' }, 'Delhi', null, 'office'],
  ['bike', { pickup: 'Noida', service: 'Bike Transport' }, 'Noida', null, 'vehicle'],
  [
    'packing only',
    { pickup: 'Noida', service: 'Packing & Unpacking' },
    'Noida',
    null,
    'labour-only',
  ],
  [
    'international',
    { pickup: 'Delhi', service: 'International Relocation' },
    'Delhi',
    null,
    'international',
  ],
  ['nothing to go on', { pickup: '', service: '' }, null, null, 'other'],
];

for (const [label, lead, pickup, drop, kind] of cases) {
  const c = classify(lead as never, index);
  const got = `${nameOf(c.pickupCity)} -> ${nameOf(c.dropCity)} : ${c.moveKind}`;
  check(
    label,
    nameOf(c.pickupCity) === pickup && nameOf(c.dropCity) === drop && c.moveKind === kind,
    got,
  );
}
/* Road distance from Google Maps when the form gave none. A fake Google answers, so the test
   needs no key and no network: a server key gets distances, a browser key is refused. */
{
  const { roadDistanceKm, roadDistanceStatus } = await import('../lib/road-distance.js');
  const realFetch = globalThis.fetch;
  const realKey = process.env.GOOGLE_MAPS_API_KEY;
  const roadKm: Record<string, number> = { ballia: 912, indirapuram: 14 };
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith('https://maps.googleapis.com/')) return realFetch(url as never, init);
    const q = new URL(u).searchParams;
    if (q.get('key') === 'browser-key') {
      return new Response(
        JSON.stringify({
          status: 'REQUEST_DENIED',
          error_message: 'API keys with referer restrictions cannot be used with this API.',
        }),
      );
    }
    const to = (q.get('destinations') ?? '').toLowerCase();
    const hit = Object.entries(roadKm).find(([place]) => to.includes(place));
    return new Response(
      JSON.stringify({
        status: 'OK',
        rows: [
          {
            elements: [
              hit
                ? { status: 'OK', distance: { value: hit[1] * 1000 } }
                : { status: 'ZERO_RESULTS' },
            ],
          },
        ],
      }),
    );
  }) as typeof fetch;
  const made: (string | number)[] = [];
  try {
    process.env.GOOGLE_MAPS_API_KEY = 'browser-key';
    const refused = await roadDistanceKm('Sector 1, Noida', 'Ballia, UP');
    check(
      'a browser key is refused by Google: no distance, and the reason is kept for the desk',
      refused === null && /referer/.test(roadDistanceStatus().last?.error ?? ''),
    );
    process.env.GOOGLE_MAPS_API_KEY = 'server-key';
    check(
      'Google road distance with a server key',
      (await roadDistanceKm('Sector 62, Noida', 'Ballia, Uttar Pradesh')) === 912 &&
        roadDistanceStatus().last?.ok === true,
    );
    const saved = async (pickup: string, dropLocation: string) => {
      const lead = (await payload.create({
        collection: 'leads',
        data: {
          name: 'Classify Test Customer',
          phone: `97${String(Date.now()).slice(-8)}`,
          pickup,
          dropLocation,
          service: 'Home Shifting',
        } as never,
        overrideAccess: true,
      })) as unknown as { id: string | number };
      made.push(lead.id);
      let row: Record<string, unknown> = {};
      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 300));
        row = (await payload.findByID({
          collection: 'leads',
          id: lead.id,
          depth: 0,
          overrideAccess: true,
        })) as unknown as Record<string, unknown>;
        if (row.moveKind) break;
      }
      return row;
    };
    const far = await saved('Hisar, Haryana', 'Ballia, Uttar Pradesh');
    check(
      'an enquiry with no distance is measured by road: Hisar to Ballia is intercity, and the km are kept',
      far.moveKind === 'intercity-household' && far.distanceKm === 912,
      `${String(far.moveKind)} / ${String(far.distanceKm)} km`,
    );
    const near = await saved('Sector 62, Noida', 'Indirapuram, Ghaziabad');
    check(
      'and a short road distance is a local move',
      near.moveKind === 'local-household' && near.distanceKm === 14,
      `${String(near.moveKind)} / ${String(near.distanceKm)} km`,
    );
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = realKey;
    for (const id of made)
      await payload
        .delete({ collection: 'leads', id, overrideAccess: true })
        .catch(() => undefined);
  }
}

/* End to end, when a CMS is running (CMS_URL): a real quote is classified after it is saved. */
if (process.env.CMS_URL) {
  const NAME = 'Classify Test Customer';
  const sweep = async () => {
    const old = await payload.find({
      collection: 'leads',
      where: { name: { equals: NAME } } as never,
      overrideAccess: true,
      limit: 50,
    });
    for (const l of old.docs)
      await payload.delete({ collection: 'leads', id: l.id, overrideAccess: true });
  };
  await sweep();
  const phone = `97${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const res = await fetch(`${process.env.CMS_URL}/api/quote`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.91' },
    body: JSON.stringify({
      name: NAME,
      phone,
      from: 'Sector 62, Noida',
      to: 'Whitefield, Bengaluru',
      service: 'Home Shifting',
    }),
  });
  check('the website quote is accepted as before', res.status === 200, `status ${res.status}`);
  let lead: Record<string, unknown> | undefined;
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    lead = (
      await payload.find({
        collection: 'leads',
        where: { name: { equals: NAME } } as never,
        overrideAccess: true,
        depth: 0,
      })
    ).docs[0] as unknown as Record<string, unknown> | undefined;
    if (lead?.moveKind) break;
  }
  check(
    'it is classified automatically after saving',
    nameOf(lead?.pickupCity) === 'Noida' &&
      nameOf(lead?.dropCity) === 'Bengaluru' &&
      lead?.moveKind === 'intercity-household' &&
      lead?.classifiedBy === 'auto',
    `${nameOf(lead?.pickupCity)} -> ${nameOf(lead?.dropCity)} : ${String(lead?.moveKind)}`,
  );
  // The open REST create must not let anyone set the classification.
  const anon = await fetch(`${process.env.CMS_URL}/api/leads`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: NAME, phone, moveKind: 'office', classifiedBy: 'staff' }),
  });
  const made = (await anon.json().catch(() => ({}))) as { doc?: { id?: number } };
  await new Promise((r) => setTimeout(r, 2000));
  const forged = made.doc?.id
    ? ((await payload.findByID({
        collection: 'leads',
        id: made.doc.id,
        overrideAccess: true,
        depth: 0,
      })) as unknown as Record<string, unknown>)
    : null;
  check(
    'nobody can set the classification when creating a lead through the open API',
    !forged || (forged.classifiedBy !== 'staff' && forged.moveKind !== 'office'),
    forged ? `${String(forged.moveKind)} / ${String(forged.classifiedBy)}` : 'not created',
  );
  await sweep();
}
console.info(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
