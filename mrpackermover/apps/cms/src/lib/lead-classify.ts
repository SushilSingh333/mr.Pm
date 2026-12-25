import type { Payload } from 'payload';

/**
 * Lead classification: which city a move starts and ends in, and what kind of move it is.
 *
 * Leads arrive with free-text addresses ("Plot 1, Yamuna Expy, Sector 17A, Greater Noida,
 * Uttar Pradesh 203201, India", "Sector 74, Noida", "Ballia") and a free-text service. The
 * partner marketplace sells leads by city and by kind of move, and our own reports read
 * better by city too, so every lead gets three structured fields, filled after it is saved:
 * `pickupCity`, `dropCity` (links to our Locations) and `moveKind`.
 *
 * Matching, in order:
 *   1. A city name in the text. Longest names first, so "Greater Noida" is never read as
 *      "Noida"; when several cities appear, the LAST one wins, because addresses end with
 *      the city ("Delhi Road, Meerut" is in Meerut).
 *   2. Otherwise a locality name ("Indirapuram") and the city above it.
 * Common other spellings are understood (Gurugram, Bangalore, Allahabad…). A place we have
 * no record of stays empty: such a lead is never sold, and shows in the marketplace's
 * "unsold" list so the city can be added.
 *
 * Local or intercity: the measured road distance when the form gave one (the website's
 * price checker uses 40 km as the line), else the straight-line distance between the two
 * matched places (cities or localities), else whether the two cities differ. A destination
 * the customer typed but we have no record of ("Ballia") is another town: intercity. No
 * destination at all is taken as a move within the city. (When saving a lead, the road
 * distance from Google Maps comes first: fields/lead-classification.ts.)
 */

export const MOVE_KINDS = [
  { value: 'local-household', label: 'Home move, local' },
  { value: 'intercity-household', label: 'Home move, intercity' },
  { value: 'office', label: 'Office shifting' },
  { value: 'vehicle', label: 'Car / bike transport' },
  { value: 'labour-only', label: 'Packing / loading only' },
  { value: 'single-item', label: 'Few items' },
  { value: 'international', label: 'International' },
  { value: 'other', label: 'Other / unknown' },
] as const;
export type MoveKind = (typeof MOVE_KINDS)[number]['value'];

/** The website's line between a local and an intercity move (move-pricing.ts). */
export const LOCAL_LIMIT_KM = 40;

/** Other names people type for our cities. Keys are our Location names, lower case. */
const ALIASES: Record<string, string[]> = {
  gurgaon: ['gurugram'],
  bengaluru: ['bangalore'],
  prayagraj: ['allahabad'],
  mumbai: ['bombay'],
  chennai: ['madras'],
  'greater noida': ['greater noida west', 'noida extension'],
  delhi: ['new delhi'],
};

interface Place {
  id: string | number;
  name: string;
  type: 'city' | 'locality';
  cityId: string | number | null;
  lat: number | null;
  lng: number | null;
}

export interface PlaceIndex {
  /** [lower-case name or alias, place], longest name first. */
  cities: [string, Place][];
  localities: [string, Place][];
  byId: Map<string, Place>;
}

export const normalise = (s: string): string =>
  ` ${s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;

/** Build the lookup from Location records (pure, so tests can pass their own). */
export function buildIndex(
  docs: {
    id: string | number;
    name?: string | null;
    type?: string | null;
    parent?: unknown;
    lat?: number | null;
    lng?: number | null;
  }[],
): PlaceIndex {
  const raw = new Map(docs.map((d) => [String(d.id), d]));
  const parentId = (d: { parent?: unknown }): string | null => {
    const p = d.parent;
    if (p == null) return null;
    return String(typeof p === 'object' ? (p as { id?: unknown }).id : p);
  };
  // The city above a locality (sub-areas sit under an area, so walk up).
  const cityOf = (d: (typeof docs)[number]): string | number | null => {
    let cur: (typeof docs)[number] | undefined = d;
    for (let i = 0; cur && i < 5; i += 1) {
      if (cur.type === 'city') return cur.id;
      const up = parentId(cur);
      cur = up ? raw.get(up) : undefined;
    }
    return null;
  };

  const byId = new Map<string, Place>();
  const cities: [string, Place][] = [];
  const localities: [string, Place][] = [];
  for (const d of docs) {
    if (!d.name || (d.type !== 'city' && d.type !== 'locality')) continue;
    const place: Place = {
      id: d.id,
      name: d.name,
      type: d.type,
      cityId: d.type === 'city' ? d.id : cityOf(d),
      lat: typeof d.lat === 'number' ? d.lat : null,
      lng: typeof d.lng === 'number' ? d.lng : null,
    };
    byId.set(String(d.id), place);
    const key = normalise(d.name).trim();
    if (!key) continue;
    if (d.type === 'city') {
      cities.push([key, place]);
      for (const alias of ALIASES[key] ?? []) cities.push([alias, place]);
    } else if (place.cityId != null) {
      localities.push([key, place]);
    }
  }
  const longestFirst = (a: [string, Place], b: [string, Place]) => b[0].length - a[0].length;
  cities.sort(longestFirst);
  localities.sort(longestFirst);
  return { cities, localities, byId };
}

/**
 * The place an address names: its city, and the most precise place found (a locality when
 * there is one, for distances). Null when nothing we know is in the text.
 */
export function matchPlace(
  text: string | null | undefined,
  index: PlaceIndex,
): { cityId: string | number; place: Place } | null {
  if (!text?.trim()) return null;
  let hay = normalise(text);

  // 1. Cities: take matches longest-first, blanking each so "noida" can't re-match inside
  //    "greater noida", and keep the one that appears last in the address.
  let best: { at: number; place: Place } | null = null;
  for (const [name, place] of index.cities) {
    const needle = ` ${name} `;
    let at = hay.indexOf(needle);
    if (at < 0) continue;
    let last = at;
    while (at >= 0) {
      last = at;
      at = hay.indexOf(needle, at + 1);
    }
    if (!best || last > best.at) best = { at: last, place };
    hay = hay.split(needle).join(` ${'_'.repeat(name.length)} `);
  }

  // 2. A locality, for precision (and as the city when no city name was written). A
  //    locality whose name exists in several cities only counts when its city matches.
  const hayL = normalise(text);
  for (const [name, place] of index.localities) {
    if (!hayL.includes(` ${name} `)) continue;
    if (best && String(place.cityId) !== String(best.place.cityId ?? best.place.id)) continue;
    const sameName = index.localities.filter(([n]) => n === name);
    if (!best && sameName.length > 1) continue; // ambiguous without a city
    return { cityId: place.cityId!, place };
  }
  return best ? { cityId: best.place.id, place: best.place } : null;
}

/** Straight-line km between two places with coordinates (haversine). */
export function kmBetween(a: Place, b: Place): number | null {
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return null;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** The kind of move, from the service named and the distance. */
export function moveKindOf(input: {
  service?: string | null;
  distanceKm?: number | null;
  pickup?: { cityId: string | number; place: Place } | null;
  drop?: { cityId: string | number; place: Place } | null;
  /** The customer typed a destination (even one we could not match). */
  dropGiven?: boolean;
}): MoveKind {
  const s = (input.service ?? '').toLowerCase();
  if (/international|abroad|overseas/.test(s)) return 'international';
  if (/office|commercial|corporate|shop|warehouse/.test(s)) return 'office';
  if (/\bcar\b|\bbike\b|vehicle|two.?wheeler|scooter/.test(s)) return 'vehicle';
  if (/loading|unloading|packing|unpacking|labou?r/.test(s)) return 'labour-only';
  // A home move (named, or a price check with no service): local or intercity.
  const { distanceKm, pickup, drop } = input;
  if (typeof distanceKm === 'number' && distanceKm > 0) {
    return distanceKm < LOCAL_LIMIT_KM ? 'local-household' : 'intercity-household';
  }
  // A pickup we have no record of, going to a city we do: almost always from another town.
  if (!pickup) return drop ? 'intercity-household' : 'other';
  // A destination we have no record of: our places cover every city and locality we serve,
  // so it is almost always another town (Hisar to Ballia). None given: within the city.
  if (!drop) return input.dropGiven ? 'intercity-household' : 'local-household';
  if (String(pickup.cityId) === String(drop.cityId)) return 'local-household';
  const straight = kmBetween(pickup.place, drop.place);
  // Roads run ~1.3x the straight line; the same 40 km line as the website.
  if (straight != null)
    return straight * 1.3 < LOCAL_LIMIT_KM ? 'local-household' : 'intercity-household';
  return 'intercity-household';
}

export interface Classification {
  pickupCity: string | number | null;
  dropCity: string | number | null;
  moveKind: MoveKind;
}

/** A real destination, not left empty or filled with "NA", "same", "-". */
export const destinationGiven = (text?: string | null): boolean => {
  const t = String(text ?? '').trim();
  return t.length >= 3 && !/^(n\/?a|none|same|same city|local|nil|-+|\.+)$/i.test(t);
};

/** Classify one lead against an index (pure). */
export function classify(
  lead: {
    pickup?: string | null;
    dropLocation?: string | null;
    service?: string | null;
    distanceKm?: number | null;
  },
  index: PlaceIndex,
): Classification {
  const pickup = matchPlace(lead.pickup, index);
  const drop = matchPlace(lead.dropLocation, index);
  return {
    pickupCity: pickup?.cityId ?? null,
    dropCity: drop?.cityId ?? null,
    moveKind: moveKindOf({
      service: lead.service,
      distanceKm: lead.distanceKm,
      pickup,
      drop,
      dropGiven: destinationGiven(lead.dropLocation),
    }),
  };
}

/* ── The index, from the database, cached ─────────────────────────────────── */

let cached: { at: number; index: PlaceIndex } | null = null;
const TTL_MS = 10 * 60 * 1000;

/** Every city and locality, drafts included (a city we don't serve yet is still a city). */
export async function placeIndex(payload: Payload, fresh = false): Promise<PlaceIndex> {
  if (!fresh && cached && Date.now() - cached.at < TTL_MS) return cached.index;
  const res = await payload.find({
    collection: 'locations',
    where: { type: { in: ['city', 'locality'] } } as never,
    depth: 0,
    limit: 5000,
    pagination: false,
    draft: true,
    overrideAccess: true,
  });
  const index = buildIndex(res.docs as never);
  cached = { at: Date.now(), index };
  return index;
}

/** Forget the cache (after Locations change, and in tests). */
export const clearPlaceIndex = (): void => {
  cached = null;
};
