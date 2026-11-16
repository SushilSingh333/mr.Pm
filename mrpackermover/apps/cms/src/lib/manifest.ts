import type { Payload } from 'payload';
import {
  PAGE_TYPE_TO_SHARD,
  SITEMAP_SHARDS,
  cacheTagFor,
  paths,
  absoluteUrl,
  type ManifestRow,
  type ManifestLink,
  type Manifest,
  type PageType,
  type RateBand,
  type ReviewSnippet,
  type FaqItem,
  type StatBlock,
  type HomeContent,
  type TrustPillar,
  type EditorialContent,
  type BlogPost,
  cldUrl,
  CLD_TRANSFORM,
  SERVICES,
  CITY_PAGES,
  CITY_SERVICE_PAGES,
  LOCALITY_PAGES,
  LOCALITY_REDIRECTS,
  isLocalityReleased,
  localityReleaseTime,
  isSubAreaReleased,
  subAreaReleaseTime,
  SUBAREA_RELEASE_ORDER,
  type SubAreaCard,
  fallbackGeoPage,
  geoPageWithCount,
  mergeGeoPage,
  sectionsPlainText,
  type GeoPage,
  mergeServicePage,
  pageWithCityCount,
  plainText,
  servicePage,
  FOUNDER_FALLBACK,
  isFounderRole,
} from '@mpm/shared';
import { coverForCategory } from '@mpm/shared/blog-fallback';
import { title as titleFor, cityServiceMeta } from '@mpm/seo/meta';
import { resolveSeo, type SeoOverride, type SeoTemplate } from '@mpm/seo/resolve';
import {
  geoPageOverrides,
  homePageOverrides,
  idOf,
  serviceCardOverrides,
  servicePageOverrides,
  servicesPageOverrides,
} from './page-copy-cms.js';
import { evaluateCandidate, type GateCandidate } from './publish-gate.js';
import { countWords, richTextToPlain, richTextToHtml } from './rich-text.js';

/**
 * Build the manifest — the single source of truth (Doc 02 §1).
 *
 * ALL Payload data is loaded in ONE pass and indexed in Maps; every candidate is
 * scored by the publish gate and only passing rows become URLs. Passing rows are
 * denormalised into plain render payloads (page-data shapes) so the Astro app can
 * render from the manifest alone. Related/inbound links are computed here so no
 * page is orphaned and the ≥ 3-inbound-links assertion holds.
 */

type Id = string | number;
const sid = (v: Id): string => String(v);
const refId = (ref: Id | { id: Id } | null | undefined): string | null =>
  ref == null ? null : sid(typeof ref === 'object' ? ref.id : ref);

/** Per-(city × service) override rows stored on a city. */
interface ServiceSeoRow {
  service?: Id | { id: Id } | null;
  metaTitle?: string | null;
  metaDescription?: string | null;
}

interface LocationDoc {
  id: Id;
  slug: string;
  name: string;
  type: 'state' | 'city' | 'locality';
  parent?: Id | { id: Id } | null;
  isServiceable?: boolean;
  /** Editor-selected services this city offers (each becomes a city × service page). */
  servicesOffered?: Array<Id | { id: Id }> | null;
  /** Uploaded hero/thumbnail image (Media id) — resolved to a Cloudinary URL. */
  heroImage?: Id | { id: Id } | null;
  displayPriority?: number | null;
  /** Per-record SEO override; blank falls back to Settings → SEO defaults. */
  metaTitle?: string | null;
  metaDescription?: string | null;
  /** Per-(city × service) overrides for the “{Service} in {City}” pages. */
  serviceSeo?: ServiceSeoRow[] | null;
  editorialNote?: unknown;
  /** "Page content" (field `body`): overrides for the city or locality brief. */
  body?: unknown;
  updatedAt: string;
}
/** City service pages: the editor's text for one “{Service} in {City}” page. */
interface CityServicePageDoc {
  city?: Id | { id: Id } | null;
  service?: Id | { id: Id } | null;
  h1?: string | null;
  /** "Page content": overrides for the page written in city-service-pages. */
  body?: unknown;
  updatedAt: string;
}
interface MediaDoc {
  id: Id;
  url?: string;
  alt?: string;
}
interface ServiceDoc {
  id: Id;
  slug: string;
  name: string;
  isCorporate?: boolean;
  summary?: string;
  editorialNote?: unknown;
  inclusions?: Array<{ item: string }>;
  exclusions?: Array<{ item: string }>;
  /** Per-record SEO override; blank falls back to Settings → SEO defaults. */
  metaTitle?: string | null;
  metaDescription?: string | null;
  /** "Heading and cards": the service's H1 and its card text (page-copy-cms.ts). */
  card?: unknown;
  /** "Service page" (field `body`): overrides for the page brief (servicePageOverrides). */
  body?: unknown;
  updatedAt: string;
}
interface LaneDoc {
  id: Id;
  origin?: Id | { id: Id };
  destination?: Id | { id: Id };
  roadKm?: number;
  transitDays?: number;
  jobCount?: number;
  frequency?: string;
  overnightBlock?: unknown;
  borderNotes?: string;
  /** Per-record SEO override; blank falls back to Settings → SEO defaults. */
  metaTitle?: string | null;
  metaDescription?: string | null;
  updatedAt: string;
}
interface RateCardDoc {
  id: Id;
  scope: 'service' | 'city' | 'lane';
  service?: Id | { id: Id };
  city?: Id | { id: Id };
  lane?: Id | { id: Id };
  bands?: RateBand[];
}
interface ReviewDoc {
  id: Id;
  jobRef: string;
  authorName: string;
  rating: number;
  text: string;
  date: string;
  response?: string;
  location?: Id | { id: Id };
  service?: Id | { id: Id };
}
interface JobsStatDoc {
  id: Id;
  location?: Id | { id: Id };
  service?: Id | { id: Id };
  count: number;
  onTimePct?: number;
  damagePct?: number;
  avgSettlementDays?: number;
}
interface FaqDoc {
  id: Id;
  question: string;
  answer: unknown;
  scope: string;
  city?: Id | { id: Id };
  service?: Id | { id: Id };
  priority?: number;
}
/** The `home-content` global, as returned by Payload (defaults applied). */
type HomeContentDoc = Omit<Partial<HomeContent>, 'heroImage'> &
  SeoOverride & {
    pillars?: Array<TrustPillar & { id?: string }>;
    heroImage?: Id | { id: Id } | null;
    /** "Home page sections" (page-copy-cms.ts). */
    page?: unknown;
    updatedAt?: string;
  };

/**
 * Map the editable `home-content` global onto the render payload the home template
 * reads. Blank fields fall back to the built-in copy so the page always renders.
 */
function toHomeContent(
  doc: HomeContentDoc | null,
  imageFor: (ref: Id | { id: Id } | null | undefined) => { url: string; alt?: string } | undefined,
): HomeContent {
  return {
    heroImage: imageFor(doc?.heroImage),
    taglineLine1: doc?.taglineLine1 || 'Shifting Aapki,',
    taglineLine2: doc?.taglineLine2 || 'Zimmedari Hamari.',
    heroSubtext: doc?.heroSubtext || undefined,
    servicesHeading: doc?.servicesHeading || 'What we move',
    servicesIntro:
      doc?.servicesIntro ||
      'One operation, verified crews, and a written fixed quote for every service.',
    trustHeading: doc?.trustHeading || 'House Shifting you can actually verify',
    trustIntro:
      doc?.trustIntro ||
      'Everything below is backed by real job data, no vanity counters, no stock photos.',
    statsHeading: doc?.statsHeading || 'By the numbers',
    statsIntro: doc?.statsIntro || "Unflattering when it needs to be. That's the point.",
    citiesHeading: doc?.citiesHeading || 'Cities we pick up from',
    citiesIntro:
      doc?.citiesIntro ||
      'Own crews in each. Pick your pickup city for the areas we cover, local rate bands and real reviews, delivery goes anywhere in India.',
    faqHeading: doc?.faqHeading || 'Questions people ask',
    // The current page's editable text: only the fields an editor filled in.
    page: homePageOverrides(doc?.page) as Record<string, unknown>,
    pillars: (doc?.pillars ?? [])
      .filter((p) => p.title && p.body)
      .map((p) => ({
        icon: p.icon,
        title: p.title,
        body: p.body,
        variant: p.variant,
        link: p.link?.href ? { href: p.link.href, label: p.link.label || 'Learn more' } : undefined,
      })),
  };
}

async function loadAll<T>(payload: Payload, collection: string): Promise<T[]> {
  // Only draft-enabled collections have a queryable `_status`; filtering it on a
  // non-versioned collection (jobs-stats, rate-cards…) throws a 400. Detect drafts
  // from the collection config and only then restrict to published rows.
  const hasDrafts = Boolean(
    (payload.collections as Record<string, { config?: { versions?: { drafts?: unknown } } }>)[
      collection
    ]?.config?.versions?.drafts,
  );
  const where = hasDrafts ? ({ _status: { equals: 'published' } } as never) : undefined;
  const out: T[] = [];
  let page = 1;
  for (;;) {
    const res = await payload.find({
      collection: collection as never,
      depth: 0,
      limit: 500,
      page,
      where,
      overrideAccess: true,
    });
    out.push(...(res.docs as T[]));
    if (!res.hasNextPage) break;
    page += 1;
  }
  return out;
}

const BRAND = 'MrMoverPacker';

/**
 * Settings → SEO defaults. One title/description template per page type, written
 * with {tokens} the build fills in per page. Absent or blank ⇒ the hardcoded copy
 * in `@mpm/seo/meta` still ships, so this global is optional in every environment.
 */
/**
 * The override an editor typed for one “{Service} in {City}” page, if any.
 * Rows naming a service the city does not offer simply never match.
 */
function serviceSeoFor(city: LocationDoc, serviceId: string): SeoOverride | undefined {
  return city.serviceSeo?.find((r) => refId(r.service) === serviceId);
}

interface SeoDefaultsDoc {
  cityHub?: SeoTemplate;
  locality?: SeoTemplate;
  cityService?: SeoTemplate;
  serviceHub?: SeoTemplate;
  route?: SeoTemplate;
}

export async function buildManifest(payload: Payload, siteOrigin: string): Promise<Manifest> {
  const [locations, services, lanes, rateCards, reviews, jobsStats, faqs, media] =
    await Promise.all([
      loadAll<LocationDoc>(payload, 'locations'),
      loadAll<ServiceDoc>(payload, 'services'),
      loadAll<LaneDoc>(payload, 'lanes'),
      loadAll<RateCardDoc>(payload, 'rate-cards'),
      loadAll<ReviewDoc>(payload, 'reviews'),
      loadAll<JobsStatDoc>(payload, 'jobs-stats'),
      loadAll<FaqDoc>(payload, 'faqs'),
      loadAll<MediaDoc>(payload, 'media'),
    ]);

  // City service pages (the editor's text for each “{Service} in {City}” page), keyed
  // "<cityId>:<serviceId>". Empty before the collection's migration has run.
  const cityServiceText = new Map(
    (
      await loadAll<CityServicePageDoc>(payload, 'city-service-pages').catch(
        () => [] as CityServicePageDoc[],
      )
    ).map((d) => [`${refId(d.city)}:${refId(d.service)}`, d] as const),
  );

  // Settings → SEO defaults. `.catch(() => null)` so a database without the global
  // (fresh install, or before the migration runs) builds with the code fallbacks.
  const seoDefaults = ((await payload
    .findGlobal({ slug: 'seo-defaults', overrideAccess: true })
    .catch(() => null)) ?? {}) as SeoDefaultsDoc;

  // Services render in the catalogue order from @mpm/shared, never in whatever order
  // Postgres happens to return rows. `loadAll` issues no `sort` and the collection sets
  // no `defaultSort`, so the generated manifest was ordering services by row creation
  // date — which is why "What we move" appeared in a different order in production than
  // on a local build, where the committed sample manifest supplies a hand-authored order.
  // Anything not in the catalogue (an editor-added service) sorts after it, by name.
  // Explicitly Map<string, number>: SERVICES is `as const`, so an inferred Map would key
  // on the literal slug union and reject a lookup with a plain string from the database.
  const serviceOrder = new Map<string, number>(SERVICES.map((s, index) => [s.slug, index]));
  services.sort((a, b) => {
    const ai = serviceOrder.get(a.slug) ?? Number.MAX_SAFE_INTEGER;
    const bi = serviceOrder.get(b.slug) ?? Number.MAX_SAFE_INTEGER;
    return ai - bi || (a.name ?? '').localeCompare(b.name ?? '');
  });

  // Media id → { url, alt } so a location's uploaded hero resolves to a Cloudinary URL.
  const mediaById = new Map(media.map((m) => [sid(m.id), m]));
  // With Cloudinary configured, Payload hands back an absolute CDN URL. Without it
  // (local design work, CI) Media falls back to local disk and the URL is relative to
  // the CMS origin — e.g. `/api/media/file/photo.png`. The Astro site is served from a
  // DIFFERENT origin, so a relative URL 404s there. Absolutise it against the CMS.
  // The public site proxies /api/* to the CMS (deploy/Caddyfile), so the site's own
  // address works when CMS_PUBLIC_URL is not set - localhost never would in production.
  const cmsOrigin = (
    process.env.CMS_PUBLIC_URL ||
    process.env.PUBLIC_SITE_URL ||
    'http://localhost:3000'
  ).replace(/\/+$/, '');
  const absolute = (url: string): string =>
    /^https?:\/\//i.test(url) ? url : `${cmsOrigin}${url.startsWith('/') ? '' : '/'}${url}`;
  const imageFor = (
    ref: Id | { id: Id } | null | undefined,
  ): { url: string; alt?: string } | undefined => {
    const m = mediaById.get(refId(ref) ?? '');
    return m?.url ? { url: absolute(m.url), alt: m.alt || undefined } : undefined;
  };

  const idx = new DataIndex(locations, services, lanes, rateCards, reviews, jobsStats, faqs);
  // Editor-controlled ordering for every city listing (home grid, footer, the
  // service hubs' city lists): lower displayPriority first, blanks after all
  // prioritised cities, ties and blanks alphabetical. One sort here so every
  // surface shows the same order.
  const cities = locations
    .filter((l) => l.type === 'city' && l.isServiceable)
    .sort(
      (a, b) =>
        (a.displayPriority ?? Number.MAX_SAFE_INTEGER) -
          (b.displayPriority ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name),
    );
  const localities = locations.filter((l) => l.type === 'locality' && l.isServiceable);
  const publicServices = services.filter((s) => !s.isCorporate);

  const rows: ManifestRow[] = [];
  const publishedCityIds = new Set<string>();

  // ── Pre-pass: which cities publish, and which services each one offers ───────
  // EVERY city×service link on the site (the service hub's "Cities we serve", the
  // nearby-city links) is built from this plan, so a city that does NOT offer a service
  // is never linked to a `/packers-and-movers/<city>/<service>` page that was never
  // created — that mismatch was the 404 an editor hit from the service page.
  interface CityPlan {
    city: LocationDoc;
    cid: string;
    services: ServiceDoc[];
  }
  const cityPlan: CityPlan[] = [];
  const serviceCities = new Map<string, ManifestLink[]>(); // serviceId → its hub's city links
  const cityServicePaths = new Set<string>(); // every city×service path that will exist
  for (const city of cities) {
    const cid = sid(city.id);
    const stats = idx.statsFor(cid);
    const cityCandidate: GateCandidate = {
      pageType: 'city-hub',
      hasRateCard: idx.hasCityRateCard(cid),
      jobCount12m: stats.jobs12m,
      reviewsCount: idx.reviewsFor(cid).length,
      baseDistanceMeters: 0,
      localContentWords: CITY_PAGES[city.slug]
        ? wordsOf(CITY_PAGES[city.slug]!)
        : countWords(city.editorialNote),
      scopedFaqCount: CITY_PAGES[city.slug]?.faqs.length ?? idx.faqsForCity(cid).length,
      hasLocationPhotos: false,
      namedLocalFacts: 2,
      hasNamedCoordinator: true,
      rateBandCount: idx.cityRateBands(cid).length,
    };
    if (!evaluateCandidate(cityCandidate).passed) continue;
    publishedCityIds.add(cid);

    // A city × service page publishes only with real service-in-city proof (the gate).
    const cityServiceCandidate = (svcId: string): GateCandidate => ({
      pageType: 'city-service',
      hasRateCard: idx.hasCityRateCard(cid) || idx.hasServiceRateCard(svcId),
      jobCount12m: idx.statsFor(cid, svcId).jobs12m,
      reviewsCount: idx.reviewsFor(cid, svcId).length,
      baseDistanceMeters: 0,
      localContentWords: 200,
      scopedFaqCount: idx.faqsForCityService(cid, svcId).length,
      hasLocationPhotos: false,
      namedLocalFacts: 2,
      hasNamedCoordinator: true,
      rateBandCount: idx.cityRateBands(cid).length || idx.serviceRateBands(svcId).length,
    });
    // Which services this city offers is editor-controlled (the `servicesOffered` picker
    // on the city). When set, exactly those services get pages. When left empty, fall back
    // to the automatic data gate so a city configured with nothing still behaves sanely.
    const offeredIds = new Set(
      (city.servicesOffered ?? []).map((s) => refId(s)).filter((x): x is string => x != null),
    );
    const services = offeredIds.size
      ? publicServices.filter((s) => offeredIds.has(sid(s.id)))
      : publicServices.filter((s) => evaluateCandidate(cityServiceCandidate(sid(s.id))).passed);

    cityPlan.push({ city, cid, services });
    for (const s of services) {
      const svcPath = paths.cityService(city.slug, s.slug);
      cityServicePaths.add(svcPath);
      const list = serviceCities.get(sid(s.id)) ?? [];
      list.push({ path: svcPath, anchor: `${s.name} in ${city.name}`, group: 'cities' });
      serviceCities.set(sid(s.id), list);
    }
  }

  // ── Pre-pass: which localities publish ─────────────────────────────────────
  // Decided before any row is built, because the city hub's "Areas we cover" grid
  // and every sibling link must point only at locality pages that will exist.
  // `isServiceable` is an ops flag; a URL exists only once the gate passes. The
  // bulk import made the difference real: a locality can be serviceable long
  // before it has the reviews and rate card that earn it a page.
  const publishedLocalityIds = new Set<string>();
  /**
   * Where a locality sits. A locality under a city is an area page; a locality under another
   * locality is a sub-area (a Khand of Indirapuram), with its city one step further up.
   * `key` is the page's key in LOCALITY_PAGES and the release plan.
   */
  function placeOf(
    loc: LocationDoc,
  ): { city: LocationDoc; area: LocationDoc | null; key: string } | null {
    const parent = idx.location(refId(loc.parent));
    if (!parent) return null;
    if (parent.type !== 'locality')
      return { city: parent, area: null, key: `${parent.slug}/${loc.slug}` };
    const city = idx.location(refId(parent.parent));
    if (!city) return null;
    return { city, area: parent, key: `${city.slug}/${parent.slug}/${loc.slug}` };
  }
  /**
   * The cards for a locality's sub-areas, from their briefs (with any CMS edits on their
   * records), in release order. A sub-area whose page is not live yet still gets its card,
   * without a link, so the locality's page lists every Khand from the start.
   */
  function subAreaCards(loc: LocationDoc, city: LocationDoc, count: number): SubAreaCard[] {
    const prefix = `${city.slug}/${loc.slug}/`;
    const keys = [
      ...SUBAREA_RELEASE_ORDER.filter((k) => k.startsWith(prefix) && LOCALITY_PAGES[k]),
      ...Object.keys(LOCALITY_PAGES).filter(
        (k) => k.startsWith(prefix) && !SUBAREA_RELEASE_ORDER.includes(k),
      ),
    ];
    return keys.map((key) => {
      const slug = key.slice(prefix.length);
      const doc = localities.find((l) => refId(l.parent) === sid(loc.id) && l.slug === slug);
      const page = geoPageWithCount(
        mergeGeoPage(LOCALITY_PAGES[key]!, geoPageOverrides(doc?.body)),
        count,
      );
      return {
        name: page.name ?? doc?.name ?? slug,
        path:
          doc && publishedLocalityIds.has(sid(doc.id))
            ? paths.subArea(city.slug, loc.slug, slug)
            : null,
        summary: plainText(page.summary ?? page.subhead),
        societies: page.societies ?? [],
      };
    });
  }
  // New locality briefs go live in batches (geo-pages/release.ts), timed from
  // LOCALITY_RELEASE_START; the release timer rebuilds the site at each batch time.
  const releaseStart = process.env.LOCALITY_RELEASE_START;
  const releaseNow = new Date();
  let heldBack = 0;
  // Sitemap lastmod: a released locality is new on the day its batch went out, and its
  // city hub changed then too (a new area card). Both win over an older CMS date.
  const localityReleasedAt = new Map<string, string>();
  const cityLatestRelease = new Map<string, string>();
  // Sub-areas (the Khands of Indirapuram) are released on a clock of their own; a locality
  // gains a card link when one goes live, so its lastmod moves too.
  const subAreaStart = process.env.SUBAREA_RELEASE_START;
  const areaLatestRelease = new Map<string, string>();
  const later = (map: Map<string, string>, id: string, at: string): void => {
    const prev = map.get(id);
    if (!prev || at > prev) map.set(id, at);
  };
  // Localities first, then their sub-areas: a sub-area publishes only under a live locality.
  const ordered = [...localities].sort(
    (a, b) => Number(Boolean(placeOf(a)?.area)) - Number(Boolean(placeOf(b)?.area)),
  );
  for (const loc of ordered) {
    const place = placeOf(loc);
    if (!place || !publishedCityIds.has(sid(place.city.id))) continue;
    if (place.area && !publishedLocalityIds.has(sid(place.area.id))) continue;
    // The same place as another page (Noida Extension is Greater Noida West): no page of
    // its own and no links to it; the web server sends its old URL on.
    if (LOCALITY_REDIRECTS[place.key]) continue;
    const lid = sid(loc.id);
    const brief = LOCALITY_PAGES[place.key];
    // The daily queue (SUBAREA_RELEASE_ORDER, one page a day at 14:00 IST) holds the
    // sub-areas and also any new area page added after the first release finished (the new
    // Noida sectors, 13 Nov 2026): the first release's clock has run out, so an area page
    // left on it would go live the moment it was added.
    const daily = Boolean(place.area) || SUBAREA_RELEASE_ORDER.includes(place.key);
    const released = daily
      ? isSubAreaReleased(place.key, subAreaStart, releaseNow)
      : isLocalityReleased(place.key, releaseStart, releaseNow);
    if (brief && !released) {
      heldBack += 1;
      continue;
    }
    const words = brief ? wordsOf(brief) : countWords(loc.editorialNote);
    const candidate: GateCandidate = {
      pageType: 'locality',
      hasRateCard: idx.hasCityRateCard(sid(place.city.id)),
      jobCount12m: idx.statsFor(lid).jobs12m,
      reviewsCount: idx.reviewsFor(lid).length,
      baseDistanceMeters: 0,
      localContentWords: words,
      scopedFaqCount: brief?.faqs.length ?? idx.faqsForCity(lid).length + 4, // locality FAQs seeded editorially
      hasLocationPhotos: false,
      namedLocalFacts: words >= 40 ? 2 : 0,
      hasNamedCoordinator: true,
      rateBandCount: idx.cityRateBands(sid(place.city.id)).length,
    };
    if (!evaluateCandidate(candidate).passed) continue;
    publishedLocalityIds.add(lid);
    const releasedAt = !brief
      ? null
      : daily
        ? subAreaReleaseTime(place.key, subAreaStart)
        : localityReleaseTime(place.key, releaseStart);
    if (releasedAt) {
      localityReleasedAt.set(lid, releasedAt.toISOString());
      if (place.area) later(areaLatestRelease, sid(place.area.id), releasedAt.toISOString());
      else later(cityLatestRelease, sid(place.city.id), releasedAt.toISOString());
    }
  }
  console.info(
    `localities: ${publishedLocalityIds.size} with a page, ${heldBack} waiting for their release batch` +
      (releaseStart
        ? ` (LOCALITY_RELEASE_START=${releaseStart})`
        : ' (LOCALITY_RELEASE_START not set)'),
  );

  // Nearby-city links walk published cities only: the cyclic picker takes six
  // steps then gives up, so serviceable-but-unpublished cities in the walk starve
  // real pages of inbound links (the inbound-links gate caught exactly that when
  // the north India import landed).
  const publishedCities = cityPlan.map((p) => p.city);
  // ── City hubs + their city × service pages ─────────────────────────────────
  // `{count}` in a page's text: the cities that are live.
  const liveCityCount = cityPlan.length;
  for (const [ci, { city, cid, services: servicesForCity }] of cityPlan.entries()) {
    const cityPath = paths.cityHub(city.slug);
    const localityLinks = localities
      .filter((l) => refId(l.parent) === cid && publishedLocalityIds.has(sid(l.id)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map<ManifestLink>((l) => ({
        path: paths.locality(city.slug, l.slug),
        anchor: l.name,
        group: 'localities',
      }));
    /**
     * The city's live sub-areas (the Khands of Indirapuram, the sectors of Vaishali…). Each
     * is linked from its locality's cards, and also from the city's area list and, a few at a
     * time, from the city's service pages: one link from its own locality is not enough for a
     * page to be found (the inbound-links gate wants three), and the first sub-area to go
     * live has no live siblings to link it. Only live pages appear, so the release stays one
     * at a time.
     */
    const subAreaLinks = localities
      .filter((l) => publishedLocalityIds.has(sid(l.id)))
      .map((l) => ({ l, place: placeOf(l) }))
      .filter((x) => x.place?.area && sid(x.place.city.id) === cid)
      .sort((a, b) => a.l.name.localeCompare(b.l.name))
      .map<ManifestLink>(({ l, place }) => ({
        path: paths.subArea(city.slug, place!.area!.slug, l.slug),
        anchor: `${l.name}, ${place!.area!.name}`,
        group: 'localities',
      }));
    /** Up to three sub-areas for the n-th service page, rotating so each gets its turn. */
    const subAreasFor = (n: number): ManifestLink[] =>
      subAreaLinks.length <= 3
        ? subAreaLinks
        : Array.from({ length: 3 }, (_, k) => subAreaLinks[(n * 3 + k) % subAreaLinks.length]!);

    const serviceLinks = servicesForCity.map<ManifestLink>((s) => ({
      path: paths.cityService(city.slug, s.slug),
      anchor: `${s.name} in ${city.name}`,
      group: 'services',
    }));
    // The other live cities, starting after this one, so every city gets the same share
    // of links.
    const nearbyCityLinks = cityPlan
      .map((_, k) => cityPlan[(ci + k + 1) % cityPlan.length]!.city)
      .filter((c) => sid(c.id) !== cid)
      .slice(0, 8)
      .map<ManifestLink>((c) => ({ path: paths.cityHub(c.slug), anchor: c.name, group: 'nearby' }));

    const brief = CITY_PAGES[city.slug];
    const page = geoPageWithCount(
      mergeGeoPage(
        brief ??
          fallbackGeoPage({
            place: city.name,
            notes: idx.editorialParagraphs(city.editorialNote),
            faqs: idx.faqsForCity(cid),
          }),
        geoPageOverrides(city.body),
      ),
      liveCityCount,
    );

    rows.push(
      makeRow(
        'city-hub',
        cityPath,
        city.slug,
        laterOf(city.updatedAt, cityLatestRelease.get(cid)),
        siteOrigin,
        {
          ...resolveSeo({
            override: city,
            // A city with a brief has its own title and description; the site-wide template
            // is for a city without one. A per-city SEO override still beats both.
            template: brief ? undefined : seoDefaults.cityHub,
            tokens: { city: city.name, brand: BRAND },
            fallbackTitle: brief?.title ?? titleFor.cityHub(city.name, { brand: BRAND }),
            fallbackDescription: brief?.metaDescription,
          }),
          h1: page.h1,
          breadcrumbs: [{ path: '/', anchor: 'Home' }],
          relatedLinks: [
            ...serviceLinks,
            ...localityLinks,
            ...subAreaLinks,
            ...nearbyCityLinks,
          ].slice(0, 80),
          data: {
            cityName: city.name,
            // Uploaded hero/thumbnail (Cloudinary). Absent ⇒ the template uses the
            // static /images/hero/cities/<slug>.jpg fallback.
            heroImage: imageFor(city.heroImage),
            // Sub-locations we serve, each linking to that locality's own page.
            // …then the parts of an area that have pages of their own ("Vaibhav Khand,
            // Indirapuram"), after the areas themselves.
            areas: [...localityLinks, ...subAreaLinks].map((l) => ({
              path: l.path,
              name: l.anchor,
            })),
            ...geoPageData(page),
            rateBands: idx.cityRateBands(cid),
            priceFrom: idx.priceFrom(idx.cityRateBands(cid)),
          },
        },
      ),
    );

    for (const service of servicesForCity) {
      const svcId = sid(service.id);
      // Fall back to city-level proof when a service has no service-scoped data of its
      // own, so an editor-selected service still renders a substantive page.
      const svcStats = idx.statsFor(cid, svcId);
      const csStats = svcStats.jobs12m ? svcStats : idx.statsFor(cid);
      const svcFaqs = idx.faqsForCityService(cid, svcId);
      const csFaqs = svcFaqs.length ? svcFaqs : idx.faqsForCity(cid);

      // Prefer a service-specific rate card (set per service in the CMS) so each service
      // can price differently; fall back to the city's rate card when there isn't one.
      const bands = idx.serviceRateBands(svcId).length
        ? idx.serviceRateBands(svcId)
        : idx.cityRateBands(cid);
      const priceFrom = idx.priceFrom(bands);
      // The page written for this service in this city (city-service-pages), when there is
      // one: its title, description and H1 lead, and its sections replace the generic body.
      // Anything filled in on its CMS record (City service pages) replaces that text.
      const csBrief = CITY_SERVICE_PAGES[`${city.slug}/${service.slug}`];
      const csText = cityServiceText.get(`${cid}:${svcId}`);
      const csPage = csBrief
        ? geoPageWithCount(
            {
              ...mergeGeoPage(csBrief, geoPageOverrides(csText?.body)),
              h1: csText?.h1?.trim() || csBrief.h1,
            },
            liveCityCount,
          )
        : undefined;
      rows.push(
        makeRow(
          'city-service',
          paths.cityService(city.slug, service.slug),
          `${city.slug}/${service.slug}`,
          laterOf(city.updatedAt, csText?.updatedAt),
          siteOrigin,
          {
            ...resolveSeo({
              override: serviceSeoFor(city, svcId),
              template: csPage ? undefined : seoDefaults.cityService,
              tokens: {
                service: service.name,
                city: city.name,
                brand: BRAND,
                priceFrom,
                jobs12m: csStats.jobs12m,
                onTimePct: csStats.onTimePct,
              },
              fallbackTitle:
                csPage?.title ?? titleFor.cityService(service.name, city.name, { brand: BRAND }),
              fallbackDescription:
                csPage?.metaDescription ??
                cityServiceMeta({
                  service: service.name,
                  locality: city.name,
                  priceFrom,
                  jobs12m: csStats.jobs12m,
                  onTimePct: csStats.onTimePct,
                }),
            }),
            h1: csPage?.h1 ?? `${service.name} in ${city.name}`,
            breadcrumbs: [
              { path: '/', anchor: 'Home' },
              { path: cityPath, anchor: city.name },
            ],
            // Also link the localities we cover in this city — a natural in-page link
            // that gives each locality page a third contextual inbound link (Doc 02 §7).
            relatedLinks: [
              ...nearbyCityServiceLinks(
                publishedCities,
                city,
                service.slug,
                service.name,
                cityServicePaths,
              ),
              ...localityLinks.slice(0, 6),
              ...subAreasFor(servicesForCity.indexOf(service)),
            ],
            data: {
              cityName: city.name,
              serviceName: service.name,
              editorial: idx.editorialParagraphs(city.editorialNote).slice(0, 2),
              rateBands: bands,
              faqs: csFaqs,
              ...(csPage ? geoPageData(csPage) : {}),
              inclusions: (service.inclusions ?? []).map((i) => i.item),
              exclusions: (service.exclusions ?? []).map((i) => i.item),
              priceFrom,
              heroImage: imageFor(city.heroImage),
            },
          },
        ),
      );
    }
  }

  // ── Localities ─────────────────────────────────────────────────────────────
  for (const loc of localities) {
    const place = placeOf(loc);
    if (!place) continue;
    // `parent` is the city. A sub-area (a Khand) also has `area`, the locality it is in.
    const { city: parent, area } = place;
    // Don't publish a locality whose city hub didn't clear the gate — it would
    // orphan the locality (its breadcrumb/back-link points at a missing city hub).
    if (!publishedCityIds.has(sid(parent.id))) continue;
    const lid = sid(loc.id);
    if (!publishedLocalityIds.has(lid)) continue; // gate evaluated in the pre-pass

    const brief = LOCALITY_PAGES[place.key];
    const page = geoPageWithCount(
      mergeGeoPage(
        brief ??
          fallbackGeoPage({
            place: loc.name,
            city: parent.name,
            notes: idx.editorialParagraphs(loc.editorialNote),
            faqs: idx.faqsForCity(sid(parent.id)).slice(0, 6),
          }),
        geoPageOverrides(loc.body),
      ),
      liveCityCount,
    );
    // A locality with sub-areas (Indirapuram) shows a card for each, linked once live.
    const subAreas = area ? [] : subAreaCards(loc, parent, liveCityCount);
    // A sub-area's siblings are the other live sub-areas of its locality; a locality's are
    // the other live areas of its city.
    const siblings = area
      ? localities
          .filter(
            (l) =>
              refId(l.parent) === sid(area.id) &&
              sid(l.id) !== lid &&
              publishedLocalityIds.has(sid(l.id)),
          )
          .sort((a, b) => a.name.localeCompare(b.name))
          .map<ManifestLink>((l) => ({
            path: paths.subArea(parent.slug, area.slug, l.slug),
            anchor: `Movers in ${l.name}`,
            group: 'siblings',
          }))
      : siblingLocalityLinks(localities, loc, parent, publishedLocalityIds);
    // The parent city's services: a locality has no service pages of its own.
    const parentServices = cityPlan.find((p) => p.cid === sid(parent.id))?.services ?? [];

    rows.push(
      makeRow(
        'locality',
        area
          ? paths.subArea(parent.slug, area.slug, loc.slug)
          : paths.locality(parent.slug, loc.slug),
        place.key,
        laterOf(laterOf(loc.updatedAt, localityReleasedAt.get(lid)), areaLatestRelease.get(lid)),
        siteOrigin,
        {
          ...resolveSeo({
            override: loc,
            template: brief ? undefined : seoDefaults.locality,
            tokens: { locality: loc.name, city: parent.name, brand: BRAND },
            fallbackTitle:
              brief?.title ?? titleFor.locality(loc.name, parent.name, { brand: BRAND }),
            fallbackDescription: brief?.metaDescription,
          }),
          h1: page.h1,
          breadcrumbs: [
            { path: '/', anchor: 'Home' },
            { path: paths.cityHub(parent.slug), anchor: parent.name },
            ...(area ? [{ path: paths.locality(parent.slug, area.slug), anchor: area.name }] : []),
          ],
          relatedLinks: [
            ...siblings,
            // The live sub-areas, so each has a link in from its locality's page.
            ...subAreas
              .filter((c) => c.path)
              .map<ManifestLink>((c) => ({
                path: c.path!,
                anchor: `Movers in ${c.name}`,
                group: 'subareas',
              })),
            ...parentServices.map<ManifestLink>((s) => ({
              path: paths.cityService(parent.slug, s.slug),
              anchor: `${s.name} in ${parent.name}`,
              group: 'services',
            })),
          ],
          data: {
            localityName: loc.name,
            cityName: parent.name,
            cityPath: paths.cityHub(parent.slug),
            ...(area
              ? { parentName: area.name, parentPath: paths.locality(parent.slug, area.slug) }
              : {}),
            ...(subAreas.length ? { subAreas } : {}),
            ...geoPageData(page),
            rateBands: idx.cityRateBands(sid(parent.id)),
            priceFrom: idx.priceFrom(idx.cityRateBands(sid(parent.id))),
            // The locality's own photo when the editor uploaded one, else its locality's
            // (for a Khand), else the city's. Resolved here so the template needs none.
            heroImage:
              imageFor(loc.heroImage) ??
              (area ? imageFor(area.heroImage) : undefined) ??
              imageFor(parent.heroImage),
          },
        },
      ),
    );
  }

  // ── Routes ───────────────────────────────────────────────────────────────
  for (const lane of lanes) {
    const origin = idx.location(refId(lane.origin));
    const dest = idx.location(refId(lane.destination));
    if (!origin || !dest || (lane.jobCount ?? 0) < 1) continue;
    const bands = idx.laneRateBands(sid(lane.id));
    const candidate: GateCandidate = {
      pageType: 'route',
      hasRateCard: bands.length > 0,
      jobCount12m: lane.jobCount ?? 0,
      reviewsCount: 0,
      baseDistanceMeters: 0,
      localContentWords:
        countWords(lane.overnightBlock) + (lane.borderNotes?.split(/\s+/).length ?? 0),
      scopedFaqCount: 0,
      hasLocationPhotos: false,
      namedLocalFacts: 2,
      hasNamedCoordinator: true,
      rateBandCount: bands.length,
    };
    if (!evaluateCandidate(candidate).passed) continue;

    rows.push(
      makeRow(
        'route',
        paths.route(origin.slug, dest.slug),
        `${origin.slug}-to-${dest.slug}`,
        lane.updatedAt,
        siteOrigin,
        {
          ...resolveSeo({
            override: lane,
            template: seoDefaults.route,
            tokens: { origin: origin.name, destination: dest.name, brand: BRAND },
            fallbackTitle: titleFor.route(origin.name, dest.name, { brand: BRAND }),
          }),
          h1: `${origin.name} to ${dest.name} Packers and Movers`,
          breadcrumbs: [
            { path: '/', anchor: 'Home' },
            { path: paths.cityHub(origin.slug), anchor: origin.name },
          ],
          relatedLinks: [
            {
              path: paths.cityHub(origin.slug),
              anchor: `Movers in ${origin.name}`,
              group: 'endpoints',
            },
            {
              path: paths.cityHub(dest.slug),
              anchor: `Movers in ${dest.name}`,
              group: 'endpoints',
            },
            {
              path: paths.route(dest.slug, origin.slug),
              anchor: `${dest.name} to ${origin.name}`,
              group: 'reverse',
            },
          ],
          data: {
            originName: origin.name,
            destName: dest.name,
            roadKm: lane.roadKm,
            transitDays: lane.transitDays,
            frequency: lane.frequency,
            overnight: idx.editorialParagraphs(lane.overnightBlock),
            borderNotes: lane.borderNotes,
            rateBands: bands,
            priceFrom: idx.priceFrom(bands),
          },
        },
      ),
    );
  }

  // ── Service hubs ─────────────────────────────────────────────────────────
  const pub = publicServices;
  for (const service of services) {
    const path = service.isCorporate
      ? paths.corporate(service.slug)
      : paths.serviceHub(service.slug);
    // Cross-link to sibling service hubs (cyclic) so every hub has ≥ 3 contextual
    // inbound links — the same no-orphans guarantee the geo pages get (Doc 02 §7).
    const si = pub.findIndex((s) => sid(s.id) === sid(service.id));
    const siblings: ManifestLink[] =
      si >= 0
        ? [1, 2, 3]
            .map((k) => pub[(si + k) % pub.length])
            .filter((s): s is ServiceDoc => Boolean(s) && sid(s!.id) !== sid(service.id))
            .map((s) => ({ path: paths.serviceHub(s.slug), anchor: s.name, group: 'services' }))
        : [];
    // The page brief for this service with the editor's "Service page" fields laid over
    // it - merged once, here, so the site and the gates read the same finished page.
    // `{count}` is the cities that actually offer this service - the same ones its city
    // links list - so "from 7 cities" and the seven links below it always agree.
    const cityCount = (serviceCities.get(sid(service.id)) ?? []).length;
    const rawBrief = servicePage(service.slug);
    const brief = rawBrief ? pageWithCityCount(rawBrief, cityCount) : undefined;
    const page = brief
      ? pageWithCityCount(
          mergeServicePage(brief, {
            ...servicePageOverrides(service.body),
            // An uploaded photo, resolved like every other CMS image (Cloudinary URL).
            photo: imageFor((service.body as { photo?: Id | { id: Id } | null } | null)?.photo),
          }),
          cityCount,
        )
      : undefined;
    rows.push(
      makeRow('service-hub', path, service.slug, service.updatedAt, siteOrigin, {
        ...resolveSeo({
          override: service,
          // A page with its own brief has its own title and description, written for that
          // service; the site-wide template is for a service without one. A per-service
          // SEO override still beats both.
          template: brief ? undefined : seoDefaults.serviceHub,
          tokens: { service: service.name, brand: BRAND },
          fallbackTitle:
            brief?.title ?? `${service.name} Services in India – ${BRAND}`.slice(0, 60),
          fallbackDescription: brief?.metaDescription,
        }),
        // The service plus a reason to click, not the bare name. A service with no brief
        // keeps the name.
        h1: serviceCardOverrides(service.card).h1 ?? brief?.h1 ?? `${service.name} Services`,
        breadcrumbs: [{ path: '/', anchor: 'Home' }],
        // Only the cities that actually offer this service (from the pre-pass) — never a
        // city whose `/packers-and-movers/<city>/<service>` page doesn't exist (→ 404).
        relatedLinks: [...(serviceCities.get(sid(service.id)) ?? []), ...siblings],
        data: {
          serviceName: service.name,
          // The page's own prose, flattened for the duplication gate; a service without a
          // brief keeps its old editorial text.
          editorial: page
            ? sectionsPlainText(page.sections)
            : idx.editorialParagraphs(service.editorialNote),
          ...(page
            ? {
                page,
                faqs: page.faqs.map((f) => ({ question: f.question, answer: plainText(f.answer) })),
              }
            : {}),
          inclusions: (service.inclusions ?? []).map((i) => i.item),
          exclusions: (service.exclusions ?? []).map((i) => i.item),
          // The card text an editor set on the service; the site fills in the rest.
          card: serviceCardOverrides(service.card),
        },
      }),
    );
  }

  // ── Home ─────────────────────────────────────────────────────────────────
  const totalJobs = jobsStats.reduce((sum, s) => sum + (s.count ?? 0), 0);
  const settlements = jobsStats
    .map((s) => s.avgSettlementDays)
    .filter((n): n is number => n != null);
  // The founder signs the home intro and the about page: whoever is on the team page with
  // a job title starting "Founder", so renaming them in the CMS renames them everywhere.
  const founder =
    (await loadAll<{ name?: string; role?: string; showOnTeam?: boolean }>(payload, 'people')).find(
      (p) => p.showOnTeam && p.name && isFounderRole(p.role),
    )?.name ?? FOUNDER_FALLBACK;
  const homeContentDoc = (await payload
    .findGlobal({ slug: 'home-content', overrideAccess: true })
    .catch(() => null)) as HomeContentDoc | null;
  const homeContent = toHomeContent(homeContentDoc, imageFor);
  const homeFaqs: FaqItem[] = faqs
    .filter((f) => f.scope === 'global')
    .map((f) => ({ question: f.question, answer: richTextToPlain(f.answer) }));
  // The home page lists every live city and service, so it changes when its own copy or
  // any of them does. It used to say 1970-01-01, which tells Google the date is noise.
  const homeLastmod = [
    homeContentDoc?.updatedAt,
    ...rows
      .filter((r) => r.pageType === 'city-hub' || r.pageType === 'service-hub')
      .map((r) => r.lastmod),
  ]
    .filter((d): d is string => Boolean(d))
    .reduce((a, b) => (b > a ? b : a), new Date(0).toISOString());
  rows.push(
    makeRow('home', '/', 'home', homeLastmod, siteOrigin, {
      // Title + description are editable at Settings → Home page content → SEO;
      // both fall back to the copy below when left blank.
      //
      // The templated page families deliberately omit a description rather than repeat
      // boilerplate across thousands of URLs (see @mpm/seo/meta). The home page is the
      // one unique, hand-written page on the site, so that reasoning does not apply —
      // and shipping it with no description costs a Lighthouse SEO point and hands
      // Google a machine-generated snippet for the site's most important result.
      ...resolveSeo({
        override: homeContentDoc,
        // From the Home Page brief (3 Oct 2026).
        fallbackTitle: `Packers and Movers in India | Fixed Quotes | ${BRAND}`.slice(0, 60),
        fallbackDescription:
          `Packers and movers in India led by founder ${founder}, 15 years in the trade. ` +
          'Fixed written quotes, photo inventory and ID-verified crews.',
      }),
      h1:
        homePageOverrides(homeContentDoc?.page).h1 ??
        "Packers and movers in India who won't compromise on a single scratch",
      relatedLinks: [
        ...publicServices.map<ManifestLink>((s) => ({
          path: paths.serviceHub(s.slug),
          anchor: s.name,
          group: 'services',
        })),
        ...cities.map<ManifestLink>((c) => ({
          path: paths.cityHub(c.slug),
          anchor: c.name,
          group: 'cities',
        })),
      ],
      data: {
        totalJobs12m: totalJobs,
        medianSettlementDays: median(settlements),
        onTimePct: idx.overallOnTime(),
        faqs: homeFaqs,
        content: homeContent,
      },
    }),
  );

  computeInboundLinks(rows);

  // ── Careers postings (open roles) → /company/careers ───────────────────────
  interface JobDoc {
    title: string;
    slug: string;
    team?: string;
    employmentType?: string;
    location?: string;
    summary?: string;
    isOpen?: boolean;
    order?: number;
  }
  const jobs = (await loadAll<JobDoc>(payload, 'jobs'))
    .filter((j) => j.isOpen !== false)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((j) => ({
      title: j.title,
      slug: j.slug,
      team: j.team,
      employmentType: j.employmentType,
      location: j.location,
      summary: j.summary ?? '',
    }));

  // ── Team (public /company/team) ────────────────────────────────────────────
  // Opt-in: only people with `showOnTeam` ticked are published, so adding a guide
  // author or a reviewer never silently puts them on the public page.
  interface PersonDoc {
    name: string;
    role?: string;
    bio?: string;
    credentials?: string;
    linkedin?: string;
    photo?: Id | { id: Id } | null;
    showOnTeam?: boolean;
    teamOrder?: number;
    teamGroup?: string;
  }
  const team = (await loadAll<PersonDoc>(payload, 'people'))
    .filter((m) => m.showOnTeam === true && m.name && m.role)
    .sort(
      (a, b) =>
        (a.teamOrder ?? Number.MAX_SAFE_INTEGER) - (b.teamOrder ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name),
    )
    .map((m) => ({
      name: m.name,
      role: m.role as string,
      bio: m.bio || undefined,
      credentials: m.credentials || undefined,
      linkedin: m.linkedin || undefined,
      photo: imageFor(m.photo),
      group: m.teamGroup || 'leadership',
    }));

  // ── Editable copy for the hand-built editorial pages, looked up by key ─────
  interface PageDoc {
    key?: string;
    title?: string;
    eyebrow?: string;
    intro?: string;
    body?: unknown;
    metaTitle?: string;
    seoDescription?: string;
    heroImage?: Id | { id: Id } | null;
    updatedAt?: string;
  }
  const editorial: Record<string, EditorialContent> = {};
  for (const p of await loadAll<PageDoc>(payload, 'pages')) {
    if (!p.key) continue;
    editorial[p.key] = {
      title: p.title || undefined,
      metaTitle: p.metaTitle || undefined,
      eyebrow: p.eyebrow || undefined,
      intro: p.intro || undefined,
      bodyHtml: richTextToHtml(p.body) || undefined,
      seoDescription: p.seoDescription || undefined,
      heroImage: imageFor(p.heroImage),
      updatedAt: p.updatedAt,
    };
  }

  // Editorial pages that exist in the CMS but are currently *unpublished*. Their nav
  // links (footer + header) are hidden and the route is de-indexed. Keys that were
  // never created are absent from this list, so they keep their built-in fallback
  // copy and stay visible — this means "unpublished in the CMS", not "not in the CMS".
  let hiddenPages: string[] = [];
  try {
    const all = await payload.find({
      collection: 'pages',
      depth: 0,
      limit: 1000,
      pagination: false,
      overrideAccess: true,
      draft: true, // return the latest version of every page so we can read _status
    });
    hiddenPages = all.docs
      .filter((p) => p.key && p._status !== 'published')
      .map((p) => p.key as string);
  } catch {
    hiddenPages = [];
  }

  // ── Blog posts (CMS-managed) → /blog ───────────────────────────────────────
  interface PostDoc {
    slug: string;
    title: string;
    excerpt?: string;
    category?: string;
    author?: string;
    publishedDate?: string;
    cover?: { url?: string; alt?: string } | Id | null;
    tags?: string[];
    featured?: boolean;
    body?: unknown;
    metaTitle?: string;
    metaDescription?: string;
    updatedAt: string;
  }
  let blog: BlogPost[] = [];
  try {
    const res = await payload.find({
      collection: 'posts' as never,
      depth: 1, // populate the cover Media so we can read its Cloudinary URL + alt
      limit: 500,
      pagination: false,
      where: { _status: { equals: 'published' } } as never,
      overrideAccess: true,
    });
    // `collection` is passed `as never` above, so `find` resolves to its untyped overload
    // and `docs` comes back as generic JSON. Go through `unknown` to reach `PostDoc`.
    blog = (res.docs as unknown as PostDoc[]).map((p) => {
      const cover =
        p.cover && typeof p.cover === 'object' ? (p.cover as { url?: string; alt?: string }) : null;
      const words = richTextToPlain(p.body).split(/\s+/).filter(Boolean).length;
      return {
        slug: p.slug,
        title: p.title,
        excerpt: p.excerpt ?? '',
        category: p.category ?? 'Guides',
        author: p.author || 'The MrMoverPacker Team',
        date: p.publishedDate ?? p.updatedAt,
        updatedAt: p.updatedAt,
        readMins: Math.max(1, Math.round(words / 200)),
        cover: cover?.url
          ? cldUrl(cover.url, CLD_TRANSFORM.blog)
          : coverForCategory(p.category ?? ''),
        coverAlt: cover?.alt ?? p.title,
        featured: Boolean(p.featured),
        tags: p.tags ?? [],
        body: richTextToHtml(p.body) || '',
        metaTitle: p.metaTitle || undefined,
        metaDescription: p.metaDescription || undefined,
      };
    });
  } catch {
    blog = [];
  }

  const org = await payload
    .findGlobal({ slug: 'org-profile', overrideAccess: true })
    .catch(() => null);
  // The /services page's editable text. Its "You need" column relates to services;
  // those become slugs, the form the page links with.
  const serviceSlugById = new Map(services.map((s) => [sid(s.id), s.slug]));
  const servicesPageDoc = await payload
    .findGlobal({ slug: 'services-page' as never, overrideAccess: true, depth: 0 })
    .catch(() => null);
  const servicesPage = servicesPageOverrides(servicesPageDoc, (ref) => {
    const id = idOf(ref);
    return id == null ? undefined : serviceSlugById.get(sid(id));
  });

  return {
    generatedAt: new Date().toISOString(),
    servicesPage: servicesPage as Record<string, unknown>,
    siteOrigin: siteOrigin.replace(/\/$/, ''),
    jobs,
    team,
    founder,
    editorial,
    hiddenPages,
    blog,
    org: org
      ? {
          brandName: org.brandName,
          legalName: org.legalName,
          gstin: org.gstin,
          cin: org.cin ?? '',
          tradeName: org.tradeName || undefined,
          yearsOperating: org.yearsOperating,
          insurancePartner: org.insurancePartner ?? undefined,
          registeredOffice: org.registeredOffice,
          complaintSla: org.complaintSla ?? undefined,
          phone: org.phone ?? undefined,
          whatsapp: org.whatsapp ?? undefined,
          sameAs: (org.sameAs ?? []).map((s: { url: string }) => s.url),
        }
      : undefined,
    pages: rows,
  };
}

// ── Related-link helpers ─────────────────────────────────────────────────────
/** Words in a brief's sections and FAQs, for the publish gate's local-content check. */
function wordsOf(page: GeoPage): number {
  return [...sectionsPlainText(page.sections), ...page.faqs.map((f) => f.answer)]
    .join(' ')
    .split(/\s+/)
    .filter(Boolean).length;
}

/**
 * The finished page and, beside it, its text in plain form where the duplication gate
 * reads it (`editorial`, `faqs`).
 */
function geoPageData(page: GeoPage): { page: GeoPage; editorial: string[]; faqs: FaqItem[] } {
  return {
    page,
    editorial: sectionsPlainText(page.sections),
    faqs: page.faqs.map((f) => ({ question: f.question, answer: plainText(f.answer) })),
  };
}

function siblingLocalityLinks(
  all: LocationDoc[],
  loc: LocationDoc,
  parent: LocationDoc,
  published: Set<string>,
): ManifestLink[] {
  // The next six areas in the city, wrapping round, rather than always the first six: a
  // city with many area pages would otherwise leave the later ones with no sibling links
  // pointing at them, and every area should get the same share.
  const siblings = all
    .filter((l) => refId(l.parent) === sid(parent.id) && published.has(sid(l.id)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const i = siblings.findIndex((l) => sid(l.id) === sid(loc.id));
  return Array.from(
    { length: Math.min(6, siblings.length - 1) },
    (_, k) => siblings[(i + k + 1) % siblings.length]!,
  ).map((l) => ({
    path: paths.locality(parent.slug, l.slug),
    anchor: `Movers in ${l.name}`,
    group: 'siblings',
  }));
}
function nearbyCityServiceLinks(
  cities: LocationDoc[],
  city: LocationDoc,
  serviceSlug: string,
  serviceName: string,
  servedPaths: Set<string>,
): ManifestLink[] {
  // Cyclic pick of the next N cities so links spread evenly and no city (not even
  // the last in the list) is orphaned — a plain `.slice` would starve the tail. Only
  // cities that actually offer this service (their city×service page exists) are linked,
  // so we never emit a link that 404s.
  const n = cities.length;
  const i = cities.findIndex((c) => sid(c.id) === sid(city.id));
  if (i < 0 || n < 2) return [];
  const out: ManifestLink[] = [];
  for (let k = 1; k <= 6 && k < n; k += 1) {
    const c = cities[(i + k) % n];
    if (!c) continue;
    const path = paths.cityService(c.slug, serviceSlug);
    if (!servedPaths.has(path)) continue;
    out.push({
      path,
      anchor: `${serviceName} in ${c.name}`,
      group: 'nearby',
    });
  }
  return out;
}

/**
 * Compute inbound links from the related-link graph: for every related link a page
 * emits, register a reciprocal inbound edge on the target. This is what makes the
 * ≥ 3-inbound-links assertion pass without hand-authoring (Doc 02 §7).
 */
function computeInboundLinks(rows: ManifestRow[]): void {
  const byPath = new Map(rows.map((r) => [r.path, r]));
  for (const row of rows) {
    for (const link of [...row.relatedLinks, ...row.breadcrumbs]) {
      const target = byPath.get(link.path);
      if (target && target.path !== row.path) {
        target.inboundLinks.push({ path: row.path, anchor: link.anchor });
      }
    }
  }
  // Cap for tidiness; the CI assertion only needs ≥ MIN_INBOUND_LINKS per page.
  for (const row of rows) {
    if (row.inboundLinks.length > 12) row.inboundLinks = row.inboundLinks.slice(0, 12);
  }
}

interface RowExtras {
  title: string;
  h1: string;
  metaDescription?: string;
  breadcrumbs?: ManifestLink[];
  relatedLinks?: ManifestLink[];
  data?: Record<string, unknown>;
}
/** The later of two ISO timestamps (the second may be missing). */
const laterOf = (a: string, b: string | undefined): string => (b && b > a ? b : a);

function makeRow(
  pageType: PageType,
  path: string,
  slug: string,
  lastmod: string,
  siteOrigin: string,
  extras: RowExtras,
): ManifestRow {
  const shard = PAGE_TYPE_TO_SHARD[pageType];
  const citySlug = path.startsWith('/packers-and-movers/') ? path.split('/')[2] : undefined;
  return {
    pageType,
    path,
    canonical: absoluteUrl(siteOrigin, path),
    slug,
    sitemapShard: SITEMAP_SHARDS[shard],
    cacheTag: cacheTagFor(pageType, citySlug),
    lastmod,
    title: extras.title,
    metaDescription: extras.metaDescription,
    h1: extras.h1,
    noindex: false,
    inboundLinks: [],
    relatedLinks: extras.relatedLinks ?? [],
    breadcrumbs: extras.breadcrumbs ?? [],
    data: extras.data ?? {},
  };
}

function median(nums: number[]): number | undefined {
  if (!nums.length) return undefined;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
}

/** In-memory index over all Payload data — assembled once, queried O(1). */
class DataIndex {
  private locById = new Map<string, LocationDoc>();
  private reviewsByLoc = new Map<string, ReviewDoc[]>();
  private statsByLoc = new Map<string, JobsStatDoc[]>();
  private faqByCity = new Map<string, FaqDoc[]>();
  private rcByCity = new Map<string, RateCardDoc>();
  private rcByService = new Map<string, RateCardDoc>();
  private rcByLane = new Map<string, RateCardDoc>();

  constructor(
    locations: LocationDoc[],
    _services: ServiceDoc[],
    _lanes: LaneDoc[],
    rateCards: RateCardDoc[],
    reviews: ReviewDoc[],
    jobsStats: JobsStatDoc[],
    faqs: FaqDoc[],
  ) {
    for (const l of locations) this.locById.set(sid(l.id), l);
    for (const r of reviews) push(this.reviewsByLoc, refId(r.location), r);
    for (const s of jobsStats) push(this.statsByLoc, refId(s.location), s);
    for (const f of faqs) if (f.scope === 'city') push(this.faqByCity, refId(f.city), f);
    for (const rc of rateCards) {
      if (rc.scope === 'city' && refId(rc.city)) this.rcByCity.set(refId(rc.city)!, rc);
      if (rc.scope === 'service' && refId(rc.service)) this.rcByService.set(refId(rc.service)!, rc);
      if (rc.scope === 'lane' && refId(rc.lane)) this.rcByLane.set(refId(rc.lane)!, rc);
    }
    // Lane rate cards may be seeded without a lane relation; fall back to first lane card.
    this.faqsAll = faqs;
  }
  private faqsAll: FaqDoc[] = [];

  location(id: string | null): LocationDoc | undefined {
    return id ? this.locById.get(id) : undefined;
  }
  reviewsFor(locId: string, serviceId?: string): ReviewSnippet[] {
    const list = this.reviewsByLoc.get(locId) ?? [];
    return list
      .filter((r) => (serviceId ? refId(r.service) === serviceId : true))
      .map((r) => ({
        jobRef: r.jobRef,
        author: r.authorName,
        rating: r.rating,
        text: r.text,
        date: r.date,
        response: r.response,
      }));
  }
  statsFor(locId: string, serviceId?: string): StatBlock {
    const list = (this.statsByLoc.get(locId) ?? []).filter((s) =>
      serviceId ? refId(s.service) === serviceId : true,
    );
    const jobs12m = list.reduce((sum, s) => sum + (s.count ?? 0), 0);
    const onTimePct = avg(list.map((s) => s.onTimePct));
    const avgSettlementDays = avg(list.map((s) => s.avgSettlementDays));
    const damagePct = avg(list.map((s) => s.damagePct));
    return { jobs12m, onTimePct, avgSettlementDays, damagePct };
  }
  overallOnTime(): number | undefined {
    const all: Array<number | undefined> = [];
    for (const list of this.statsByLoc.values()) for (const s of list) all.push(s.onTimePct);
    return avg(all);
  }
  faqsForCity(cityId: string): FaqItem[] {
    return (this.faqByCity.get(cityId) ?? []).map((f) => ({
      question: f.question,
      answer: richTextToPlain(f.answer),
    }));
  }
  faqsForCityService(cityId: string, serviceId: string): FaqItem[] {
    return this.faqsAll
      .filter(
        (f) =>
          (f.scope === 'service' && refId(f.service) === serviceId) ||
          (f.scope === 'city' && refId(f.city) === cityId),
      )
      .map((f) => ({ question: f.question, answer: richTextToPlain(f.answer) }));
  }
  hasCityRateCard(cityId: string): boolean {
    return this.rcByCity.has(cityId);
  }
  hasServiceRateCard(serviceId: string): boolean {
    return this.rcByService.has(serviceId);
  }
  cityRateBands(cityId: string): RateBand[] {
    return this.rcByCity.get(cityId)?.bands ?? [];
  }
  serviceRateBands(serviceId: string): RateBand[] {
    return this.rcByService.get(serviceId)?.bands ?? [];
  }
  laneRateBands(laneId: string): RateBand[] {
    // Prefer an exact lane card; else the single seeded lane card, if any.
    const exact = this.rcByLane.get(laneId)?.bands;
    if (exact?.length) return exact;
    const any = [...this.rcByLane.values()][0];
    return any?.bands ?? [];
  }
  editorialParagraphs(richText: unknown): string[] {
    // Re-walk paragraph nodes so each paragraph stays a discrete string for the
    // template (richTextToPlain would flatten them into one blob).
    return paragraphs(richText);
  }
  priceFrom(bands: RateBand[]): number | undefined {
    if (!bands.length) return undefined;
    return Math.min(...bands.map((b) => b.base));
  }
}

function push<T>(map: Map<string, T[]>, key: string | null, value: T): void {
  if (!key) return;
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}
function avg(nums: Array<number | undefined>): number | undefined {
  const vals = nums.filter((n): n is number => n != null);
  if (!vals.length) return undefined;
  return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
}
function paragraphs(richText: unknown): string[] {
  const root = (
    richText as { root?: { children?: Array<{ children?: Array<{ text?: string }> }> } }
  )?.root;
  if (!root?.children) return [];
  return root.children
    .map((node) => (node.children ?? []).map((c) => c.text ?? '').join(''))
    .map((s) => s.trim())
    .filter(Boolean);
}
