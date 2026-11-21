/**
 * Copy the city, locality and city × service page briefs into the CMS, so editors start
 * from the real text.
 *
 * The site already shows each brief (packages/shared/src/geo-pages) wherever the
 * Locations → "Page content" fields are blank, so this changes nothing a visitor sees. What
 * it changes is the admin: without it every section, table and FAQ field is empty, and an
 * editor who wanted to fix one word would face a blank form. After it, the brief is there
 * to edit.
 *
 * It also creates the record for a locality whose brief has no place in the CMS yet (a
 * brief with a `name`, under a city that exists): published and serviceable, with its page
 * content filled in. Its page goes live with its release batch, not before
 * (packages/shared/src/geo-pages/release.ts), so running this never releases 76 pages
 * at once.
 *
 * The city × service pages (packages/shared/src/city-service-pages, e.g. Home Shifting in
 * Noida) go to Geography → City service pages: one record per page, created if missing.
 *
 * Safe by design:
 *   - Matched by slug (a locality by its city's slug and its own); a place with no brief is
 *     left alone.
 *   - Fills only what is blank. A field or list an editor has filled is kept, unless you
 *     pass --force, which replaces the whole "Page content" group with the brief.
 *   - --only=<key>[,<key>…] touches just those pages (keys as in the briefs:
 *     "meerut/jagriti-vihar", "ghaziabad/indirapuram/vaibhav-khand", "noida/home-shifting"),
 *     so one corrected brief can be pushed with --force without overwriting every other
 *     page an editor may have changed.
 *   - Written through Payload, so versions and the build trigger behave as for a hand edit.
 *
 * Usage (from apps/cms):
 *   npx tsx src/scripts/import-geo-pages.ts --dry-run
 *   npx tsx src/scripts/import-geo-pages.ts
 *   npx tsx src/scripts/import-geo-pages.ts --force
 *   npx tsx src/scripts/import-geo-pages.ts --force --only=meerut/jagriti-vihar
 */
import fs from 'node:fs';
import type { GeoPage } from '@mpm/shared';
import { CITY_PAGES, CITY_SERVICE_PAGES, LOCALITY_PAGES } from '@mpm/shared';
import { blank, toCmsBlock } from '../lib/brief-blocks.js';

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

const dryRun = process.argv.includes('--dry-run');
const force = process.argv.includes('--force');
/** --only=a,b: the brief keys to touch; every other page is left alone. */
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg
  ? new Set(
      onlyArg
        .slice('--only='.length)
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
    )
  : null;
const inScope = (key: string): boolean => !only || only.has(key);
if (only) {
  const known = new Set([
    ...Object.keys(CITY_PAGES),
    ...Object.keys(LOCALITY_PAGES),
    ...Object.keys(CITY_SERVICE_PAGES),
  ]);
  const unknown = [...only].filter((k) => !known.has(k));
  if (unknown.length) {
    console.error(`--only: no brief for ${unknown.join(', ')}`);
    process.exit(1);
  }
}

/** The whole "Page content" group, filled from the brief. */
function fromBrief(p: GeoPage): Record<string, unknown> {
  return {
    subhead: p.subhead,
    trust: p.trust.map((item) => ({ item })),
    sections: p.sections.map((s) => ({ heading: s.heading, blocks: s.blocks.map(toCmsBlock) })),
    faqHeading: p.faqHeading,
    faqs: p.faqs.map((f) => ({ question: f.question, answer: f.answer })),
    servicesHeading: p.servicesHeading,
    nearbyHeading: p.nearbyHeading,
    nearbyIntro: p.nearbyIntro,
    routes: p.routes.map((text) => ({ text })),
    societies: (p.societies ?? []).map((name) => ({ name })),
    ctaHeading: p.ctaHeading,
    ctaText: p.ctaText,
  };
}

const payload = await getPayload({ config });
const found = await payload.find({
  collection: 'locations',
  where: { type: { in: ['city', 'locality'] } },
  limit: 5000,
  depth: 0,
  draft: true,
  overrideAccess: true,
  pagination: false,
});

type Doc = {
  id: string | number;
  slug?: string;
  type?: string;
  parent?: string | number | { id: string | number } | null;
  /** Locations → "Page content". */
  body?: Record<string, unknown> | null;
};
const docs = found.docs as Doc[];
const slugById = new Map(docs.map((d) => [String(d.id), d.slug ?? '']));
const docById = new Map(docs.map((d) => [String(d.id), d]));
const parentId = (d: Doc): string | null =>
  d.parent == null ? null : String(typeof d.parent === 'object' ? d.parent.id : d.parent);
/**
 * A place's key in the briefs: "city" for a city, "city/area" for an area, and
 * "city/area/sub-area" for a part of an area (a Khand of Indirapuram).
 */
const keyOf = (d: Doc): string => {
  if (d.type === 'city') return d.slug ?? '';
  const parent = docById.get(parentId(d) ?? '');
  if (parent?.type === 'locality')
    return `${slugById.get(parentId(parent) ?? '') ?? ''}/${parent.slug}/${d.slug}`;
  return `${slugById.get(parentId(d) ?? '') ?? ''}/${d.slug}`;
};

let changed = 0;
const matched = new Set<string>();
for (const doc of docs) {
  const key = keyOf(doc);
  const brief = doc.type === 'city' ? CITY_PAGES[key] : LOCALITY_PAGES[key];
  if (!brief) continue;
  matched.add(`${doc.type}:${key}`);
  if (!inScope(key)) continue;

  const current = doc.body ?? {};
  const wanted = fromBrief(brief);
  const body: Record<string, unknown> = { ...current };
  const filled: string[] = [];
  for (const [field, value] of Object.entries(wanted)) {
    // Nothing to copy (a locality has no routes of its own): leave the field alone.
    if (blank(value) && !force) continue;
    if (force || blank(current[field])) {
      body[field] = value;
      filled.push(field);
    }
  }
  if (!filled.length) {
    console.info(`${doc.type} = ${key}: already filled, nothing to do`);
    continue;
  }
  changed += 1;
  console.info(`${doc.type} ~ ${key}: fill ${filled.join(', ')}`);
  if (dryRun) continue;
  await payload.update({
    collection: 'locations',
    id: doc.id,
    overrideAccess: true,
    data: { body } as never,
  });
}

// A locality brief with no record: create the place under its city, so its page exists
// once its release batch comes round.
const cityIdBySlug = new Map(
  docs.filter((d) => d.type === 'city').map((d) => [d.slug ?? '', d.id] as const),
);
const createdIds = new Map<string, string | number>();
let created = 0;
// Areas before their sub-areas (a Khand is created under its area, which must exist first).
const missing = Object.entries(LOCALITY_PAGES)
  .filter(([key]) => !matched.has(`locality:${key}`) && inScope(key))
  .sort(([a], [b]) => a.split('/').length - b.split('/').length);
for (const [key, brief] of missing) {
  const parts = key.split('/');
  const [citySlug = ''] = parts;
  const slug = parts[parts.length - 1] ?? '';
  const cityId = cityIdBySlug.get(citySlug);
  // A sub-area's parent is its area ("ghaziabad/indirapuram"), found or just created.
  let parent: string | number | undefined = cityId;
  if (parts.length === 3) {
    const areaKey = parts.slice(0, 2).join('/');
    parent =
      docs.find((d) => d.type === 'locality' && keyOf(d) === areaKey)?.id ??
      createdIds.get(areaKey);
  }
  if (!brief.name || parent == null) {
    console.warn(
      `no locality record for brief "${key}"` +
        (brief.name ? ` (no parent for it)` : ' (the brief has no name)'),
    );
    continue;
  }
  created += 1;
  console.info(`locality + ${key}: create "${brief.name}"`);
  if (dryRun) continue;
  const doc = await payload.create({
    collection: 'locations',
    overrideAccess: true,
    draft: false,
    data: {
      name: brief.name,
      slug,
      type: 'locality',
      parent,
      isServiceable: true,
      _status: 'published',
      body: fromBrief(brief),
    } as never,
  });
  createdIds.set(key, doc.id);
}
// City × service pages: one "City service pages" record each, filled the same way (blanks
// only, or everything with --force). Societies belong to area pages, so they are left out.
const services = (
  await payload.find({
    collection: 'services',
    limit: 500,
    depth: 0,
    draft: true,
    overrideAccess: true,
    pagination: false,
  })
).docs as { id: string | number; slug?: string }[];
const serviceIdBySlug = new Map(services.map((s) => [s.slug ?? '', s.id] as const));
const csDocs = (
  await payload.find({
    collection: 'city-service-pages',
    limit: 5000,
    depth: 0,
    draft: true,
    overrideAccess: true,
    pagination: false,
  })
).docs as (Doc & { city?: Doc['parent']; service?: Doc['parent']; h1?: string | null })[];
const ref = (r: Doc['parent'] | undefined): string =>
  r == null ? '' : String(typeof r === 'object' ? r.id : r);
let csChanged = 0;
let csCreated = 0;
for (const [key, brief] of Object.entries(CITY_SERVICE_PAGES)) {
  if (!inScope(key)) continue;
  const [citySlug = '', serviceSlug = ''] = key.split('/');
  const cityId = cityIdBySlug.get(citySlug);
  const serviceId = serviceIdBySlug.get(serviceSlug);
  if (cityId == null || serviceId == null) {
    console.warn(
      `no ${cityId == null ? `city "${citySlug}"` : `service "${serviceSlug}"`} for "${key}"`,
    );
    continue;
  }
  const { societies: _societies, ...wanted } = fromBrief(brief);
  const doc = csDocs.find(
    (d) => ref(d.city) === String(cityId) && ref(d.service) === String(serviceId),
  );
  if (!doc) {
    csCreated += 1;
    console.info(`city-service + ${key}: create`);
    if (dryRun) continue;
    await payload.create({
      collection: 'city-service-pages',
      overrideAccess: true,
      draft: false,
      data: {
        city: cityId,
        service: serviceId,
        h1: brief.h1,
        _status: 'published',
        body: wanted,
      } as never,
    });
    continue;
  }
  const current = doc.body ?? {};
  const body: Record<string, unknown> = { ...current };
  const filled: string[] = [];
  for (const [field, value] of Object.entries(wanted)) {
    if (blank(value) && !force) continue;
    if (force || blank(current[field])) {
      body[field] = value;
      filled.push(field);
    }
  }
  const h1 = force || !doc.h1?.trim() ? brief.h1 : doc.h1;
  if (h1 !== doc.h1) filled.push('h1');
  if (!filled.length) {
    console.info(`city-service = ${key}: already filled, nothing to do`);
    continue;
  }
  csChanged += 1;
  console.info(`city-service ~ ${key}: fill ${filled.join(', ')}`);
  if (dryRun) continue;
  await payload.update({
    collection: 'city-service-pages',
    id: doc.id,
    overrideAccess: true,
    draft: false,
    data: { h1, body, _status: 'published' } as never,
  });
}

// A city brief with no record is worth knowing about: its page shows only once the city
// exists in the CMS (and is live).
for (const key of Object.keys(CITY_PAGES))
  if (!matched.has(`city:${key}`)) console.warn(`no city record for brief "${key}"`);

console.info(
  `\n${dryRun ? 'DRY RUN. Nothing written. Would update' : 'Updated'}: ${changed} place(s); ` +
    `${dryRun ? 'would create' : 'created'} ${created} new localit${created === 1 ? 'y' : 'ies'}.
` +
    `City service pages: ${dryRun ? 'would update' : 'updated'} ${csChanged}, ` +
    `${dryRun ? 'would create' : 'created'} ${csCreated}.`,
);
process.exit(0);
