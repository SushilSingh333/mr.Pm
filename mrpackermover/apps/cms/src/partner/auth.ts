import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PayloadRequest } from 'payload';

/**
 * Partner sign-in for the partner app.
 *
 * Partners are NOT Payload users (that is our staff) and not website customers. They sign
 * in with phone + password and get a token the app sends as `Authorization: Bearer <token>`.
 *
 * The token is signed with its own key ("partner-session:" + PAYLOAD_SECRET) and says
 * `aud: "partner"`, so a partner token can never be read as a website-customer session (and
 * the reverse), even though the two look alike. It carries the account's session version:
 * changing the password, an admin reset or "sign out everywhere" bumps the version and every
 * older token stops working at once.
 *
 * Password hashing (scrypt) and the rate limiter are shared with customer accounts.
 */
export {
  hashPassword,
  verifyPassword,
  rateLimited,
  requesterIp,
  phoneCore,
  MIN_PASSWORD,
  MAX_PASSWORD,
} from '../lib/customer-auth.js';

export const PARTNER_SESSION_DAYS = 60;
export const PARTNER_MAX_FAILED = 5;
export const PARTNER_LOCK_MINUTES = 15;

const secret = (): string => {
  const s = process.env.PAYLOAD_SECRET;
  if (!s) throw new Error('PAYLOAD_SECRET is not set');
  return `partner-session:${s}`;
};
const sign = (body: string): string =>
  createHmac('sha256', secret()).update(body).digest('base64url');

export interface PartnerSession {
  aud: 'partner';
  /** Partner id. */
  sub: string;
  /** The account's session version when the token was issued. */
  v: number;
  /** Expiry, seconds since the epoch. */
  exp: number;
}

export function signPartnerToken(
  id: string | number,
  version: number,
): { token: string; expiresAt: string } {
  const exp = Math.floor(Date.now() / 1000) + PARTNER_SESSION_DAYS * 86400;
  const body = Buffer.from(
    JSON.stringify({ aud: 'partner', sub: String(id), v: version, exp } satisfies PartnerSession),
  ).toString('base64url');
  return { token: `${body}.${sign(body)}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export function readPartnerToken(token: string | undefined | null): PartnerSession | null {
  if (!token) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PartnerSession;
    return s.aud === 'partner' &&
      typeof s.sub === 'string' &&
      typeof s.v === 'number' &&
      s.exp * 1000 > Date.now()
      ? s
      : null;
  } catch {
    return null;
  }
}

/** The bearer token on a request, if any. */
export function bearer(req: PayloadRequest): string | null {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m?.[1]?.trim() || null;
}

export interface PartnerDoc {
  id: number;
  businessName: string;
  ownerName: string;
  phone: string;
  status: string;
  sessionVersion?: number | null;
  [key: string]: unknown;
}

/**
 * The signed-in partner, re-read from the database (so a suspended account or a bumped
 * session version takes effect immediately), or null.
 */
export async function currentPartner(req: PayloadRequest): Promise<PartnerDoc | null> {
  const session = readPartnerToken(bearer(req));
  if (!session) return null;
  try {
    const partner = (await req.payload.findByID({
      collection: 'partners',
      id: session.sub,
      depth: 0,
      overrideAccess: true,
    })) as unknown as PartnerDoc;
    if (!partner) return null;
    if (Number(partner.sessionVersion ?? 0) !== session.v) return null;
    return partner;
  } catch {
    return null;
  }
}
