import type { Payload } from 'payload';
import { rateLimited } from './auth.js';
import { clearPlaceIndex, normalise, placeIndex } from '../lib/lead-classify.js';

/**
 * Cities a partner picks in the app: one of ours (an id), or ANY city they find on Google
 * Maps (the app's Places search), sent as { name, state?, placeId?, lat?, lng? }.
 *
 * A Google city we already know (by name, or another spelling such as "Gurugram", or a
 * locality of ours, which counts as its city) becomes that city. A new one is added to
 * Locations as a hidden city: a draft marked "Added from the partner app", never on the
 * website (only published cities are), with no site rebuild. From then on leads whose
 * address names it are recognised (lib/lead-classify.ts) and go to partners whose package
 * covers it, exactly like our own cities.
 */

type Row = Record<string, unknown>;
const NEW_PER_DAY = 10;
const MAX_CITIES = 30;
// English letters only: lead addresses are matched on English names (lib/lead-classify.ts),
// so a city named in another script could never be found. The app asks Google for English.
const NAME = /^[A-Za-z][A-Za-z .'()-]{1,59}$/;

export interface PickedPlace {
  name: string;
  state?: string;
  placeId?: string;
  lat?: number;
  lng?: number;
}

// One at a time, so two partners picking the same new city make one record.
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
};

const inIndia = (lat: unknown, lng: unknown) =>
  typeof lat === 'number' &&
  typeof lng === 'number' &&
  lat >= 6 &&
  lat <= 37.5 &&
  lng >= 68 &&
  lng <= 98;

/**
 * The city id for a known name: a city, another spelling, a locality's city, or a name that
 * CONTAINS one of our cities ("Delhi Cantonment" is Delhi). That last rule matters: a new
 * city named after one of ours would win the lead matching (longest name first) and take
 * that city's leads, in the partner marketplace and in the CRM's city reports alike.
 */
async function knownCity(payload: Payload, name: string): Promise<number | null> {
  const index = await placeIndex(payload);
  const key = normalise(name).trim();
  const city = index.cities.find(([n]) => n === key)?.[1];
  if (city) return Number(city.id);
  const localities = index.localities.filter(([n]) => n === key);
  if (localities.length === 1 && localities[0]![1].cityId != null)
    return Number(localities[0]![1].cityId);
  const padded = ` ${key} `;
  const inside = index.cities.find(([n]) => padded.includes(` ${n} `))?.[1];
  return inside ? Number(inside.id) : null;
}

async function addCity(payload: Payload, p: PickedPlace): Promise<number> {
  const data: Row = {
    name: p.name,
    type: 'city',
    fromPartnerApp: true,
    isServiceable: false,
    ...(inIndia(p.lat, p.lng) ? { lat: p.lat, lng: p.lng } : {}),
  };
  const create = (slug?: string) =>
    payload.create({
      collection: 'locations',
      data: (slug ? { ...data, slug } : data) as never,
      draft: true,
      overrideAccess: true,
      context: { skipBuild: true },
    });
  let doc: Row;
  try {
    doc = (await create()) as unknown as Row;
  } catch {
    // The web address is taken (another place with the same name): add the state.
    const base = `${p.name} ${p.state ?? 'india'}`
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    doc = (await create(`${base}-${Date.now().toString(36).slice(-4)}`)) as unknown as Row;
  }
  clearPlaceIndex();
  return Number(doc.id);
}

/**
 * Turn what the app sent into city ids. Ids must be our cities; Google places are matched
 * or added. `error` is the message for the field when something cannot be used.
 */
export async function resolveCities(
  payload: Payload,
  items: unknown,
  partnerId: number | string,
): Promise<{ ids: number[]; error?: string }> {
  const list = Array.isArray(items) ? items : items == null || items === '' ? [] : [items];
  if (list.length > MAX_CITIES) return { ids: [], error: `Pick up to ${MAX_CITIES} cities.` };
  const index = await placeIndex(payload);
  const ids: number[] = [];
  for (const raw of list) {
    const obj = raw && typeof raw === 'object' ? (raw as Row) : null;
    const idRaw = obj ? obj.id : raw;
    if (idRaw != null && /^\d+$/.test(String(idRaw).trim())) {
      const place = index.byId.get(String(idRaw).trim());
      const cityId = place?.type === 'city' ? place.id : place?.cityId;
      if (cityId == null) return { ids: [], error: 'Pick cities from the list or from the map.' };
      ids.push(Number(cityId));
      continue;
    }
    const name = String(obj?.name ?? (typeof raw === 'string' ? raw : ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (!name) return { ids: [], error: 'Pick each city from the map search.' };
    if (!NAME.test(name))
      return { ids: [], error: 'Search the city in English and pick it from the list.' };
    const known = await knownCity(payload, name);
    if (known != null) {
      ids.push(known);
      continue;
    }
    // A city we do not have is added only from a real map pick (with its place in India),
    // never from typed text.
    if (!inIndia(Number(obj?.lat), Number(obj?.lng))) {
      return { ids: [], error: `Pick ${name} from the map search so we know where it is.` };
    }
    if (rateLimited(`partner-new-city:${partnerId}`, NEW_PER_DAY, 24 * 3600_000)) {
      return {
        ids: [],
        error: `You have added ${NEW_PER_DAY} new cities today. Please try again tomorrow.`,
      };
    }
    const picked: PickedPlace = {
      name,
      state: typeof obj?.state === 'string' ? obj.state.slice(0, 60) : undefined,
      placeId: typeof obj?.placeId === 'string' ? obj.placeId.slice(0, 200) : undefined,
      lat: Number(obj?.lat),
      lng: Number(obj?.lng),
    };
    ids.push(
      await serial(async () => (await knownCity(payload, name)) ?? addCity(payload, picked)),
    );
  }
  return { ids: [...new Set(ids)] };
}
