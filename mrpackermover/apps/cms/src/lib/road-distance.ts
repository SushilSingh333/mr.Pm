/**
 * Driving distance between two addresses, from Google's Distance Matrix API, so a lead's
 * move is known to be local or intercity even when the form sent no distance (the enquiry
 * forms do not measure; only the price checker does).
 *
 * Needs the CMS's own SERVER key in GOOGLE_MAPS_API_KEY: restricted by IP address (the
 * droplet) with the Distance Matrix API enabled. The website's browser key will not do:
 * Google refuses a referrer-restricted key from a server ("API keys with referer
 * restrictions cannot be used with this API"). Without a usable key this returns null and
 * the caller falls back to reading the addresses; the last refusal is kept for the
 * Partner desk.
 */

let last: { ok: boolean; at: string; error?: string } | null = null;

/** Is a key set, and did the last lookup work? (For the Partner desk.) */
export const roadDistanceStatus = () => ({
  configured: Boolean(process.env.GOOGLE_MAPS_API_KEY),
  last,
});

// The same pair is often asked twice in a moment (the lead's own hook and the marketplace).
const recent = new Map<string, { at: number; km: Promise<number | null> }>();
const KEEP_MS = 10 * 60 * 1000;

export function roadDistanceKm(
  from: string,
  to: string,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<number | null> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  const a = from.trim();
  const b = to.trim();
  if (!key || !a || !b) return Promise.resolve(null);
  const id = `${a.toLowerCase()}|${b.toLowerCase()}`;
  const hit = recent.get(id);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.km;
  if (recent.size > 500) recent.clear();
  const km = lookup(a, b, key, opts.fetchImpl ?? fetch);
  recent.set(id, { at: Date.now(), km });
  return km;
}

async function lookup(
  from: string,
  to: string,
  key: string,
  fetchImpl: typeof fetch,
): Promise<number | null> {
  const at = new Date().toISOString();
  try {
    const url =
      'https://maps.googleapis.com/maps/api/distancematrix/json' +
      `?origins=${encodeURIComponent(from)}` +
      `&destinations=${encodeURIComponent(to)}` +
      `&mode=driving&units=metric&region=in&key=${encodeURIComponent(key)}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(6000) });
    const data = (await res.json()) as {
      status?: string;
      error_message?: string;
      rows?: Array<{ elements?: Array<{ status?: string; distance?: { value?: number } }> }>;
    };
    if (data.status !== 'OK') {
      // The key itself was refused (browser key, API not enabled, billing): say why.
      last = { ok: false, at, error: `${data.status}: ${data.error_message ?? ''}`.slice(0, 240) };
      return null;
    }
    last = { ok: true, at };
    const el = data.rows?.[0]?.elements?.[0];
    // No road between them (or an address Google cannot place): no answer, not a fault.
    if (el?.status !== 'OK' || !el.distance?.value) return null;
    return Math.round(el.distance.value / 1000);
  } catch (err) {
    last = { ok: false, at, error: String((err as Error).message ?? err).slice(0, 240) };
    return null;
  }
}
