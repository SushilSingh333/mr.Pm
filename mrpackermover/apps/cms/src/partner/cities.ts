import type { Payload } from 'payload';

/**
 * The cities partners can get leads in: the cities LIVE on our website (published in
 * Locations). The others are drafts we do not advertise, so no enquiries come from them,
 * and selling a package there would sell nothing. Cached for 10 minutes.
 */
let cached: { at: number; list: { id: number; name: string }[] } | null = null;

export async function liveCities(payload: Payload): Promise<{ id: number; name: string }[]> {
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.list;
  const res = await payload.find({
    collection: 'locations',
    where: { and: [{ type: { equals: 'city' } }, { _status: { equals: 'published' } }] } as never,
    depth: 0,
    limit: 500,
    pagination: false,
    overrideAccess: true,
    select: { name: true } as never,
  });
  const list = (res.docs as unknown as { id: number; name: string }[])
    .map((c) => ({ id: Number(c.id), name: String(c.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  cached = { at: Date.now(), list };
  return list;
}
