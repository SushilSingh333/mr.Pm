import type { PayloadRequest } from 'payload';
import { addDataAndFileToRequest } from 'payload';
import { currentPartner, rateLimited, requesterIp, type PartnerDoc } from '../auth.js';
import { placeIndex } from '../../lib/lead-classify.js';

/**
 * Shared plumbing for the partner API (/api/partner/v1).
 *
 * Every response is JSON and is either
 *   { "data": ... }                                   (lists add "page", "limit", "total")
 * or
 *   { "error": { "code": "...", "message": "...", "fields"?: { field: message } } }
 * with a matching HTTP status. Never cached (private, no-store).
 */
export const BASE = '/partner/v1';

const headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'private, no-store',
};

export const ok = (data: unknown, status = 200, extra: Record<string, unknown> = {}): Response =>
  new Response(JSON.stringify({ data, ...extra }), { status, headers });

export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'account-pending'
  | 'account-suspended'
  | 'validation'
  | 'not-found'
  | 'conflict'
  | 'rate-limited'
  | 'locked'
  | 'package-not-available'
  | 'service-area-required'
  | 'daily-minimum'
  | 'payments-not-ready'
  | 'report-window-closed'
  | 'already-reported'
  | 'too-many-orders'
  | 'too-many-tickets'
  | 'too-many-lead-requests'
  | 'feedback-sent-today'
  | 'closed'
  | 'already-verified'
  | 'email-not-sent'
  | 'profile-incomplete'
  | 'server';

const STATUS: Record<ErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  'account-pending': 403,
  'account-suspended': 403,
  validation: 422,
  'not-found': 404,
  conflict: 409,
  'rate-limited': 429,
  locked: 423,
  'package-not-available': 409,
  'service-area-required': 409,
  'daily-minimum': 409,
  'payments-not-ready': 409,
  'report-window-closed': 409,
  'already-reported': 409,
  'too-many-orders': 409,
  'too-many-tickets': 409,
  'too-many-lead-requests': 409,
  'feedback-sent-today': 409,
  closed: 409,
  'already-verified': 409,
  'email-not-sent': 503,
  'profile-incomplete': 409,
  server: 500,
};

export const fail = (code: ErrorCode, message: string, fields?: Record<string, string>): Response =>
  new Response(JSON.stringify({ error: { code, message, ...(fields ? { fields } : {}) } }), {
    status: STATUS[code],
    headers,
  });

/**
 * The request body as an object. JSON bodies as they are. For multipart (file uploads),
 * Payload reads the other values from a form field named `_payload` holding a JSON string;
 * values in the URL query (e.g. ?kind=pan) are accepted too, so the app can send simple
 * fields either way. The file itself is on `req.file` (form field name "file").
 */
export async function body(req: PayloadRequest): Promise<Record<string, unknown>> {
  try {
    await addDataAndFileToRequest(req);
  } catch {
    /* empty or invalid body */
  }
  const data = { ...((req.data ?? {}) as Record<string, unknown>) };
  const multipart = (req.headers.get('content-type') ?? '').includes('multipart/');
  if (multipart) {
    for (const [k, v] of Object.entries((req.query ?? {}) as Record<string, unknown>)) {
      if (!(k in data) && typeof v === 'string') data[k] = v;
    }
  }
  return data;
}

export const query = (req: PayloadRequest, key: string): string => {
  const v = (req.query as Record<string, unknown> | undefined)?.[key];
  return typeof v === 'string' ? v.trim() : '';
};

export const param = (req: PayloadRequest, key: string): string =>
  String(req.routeParams?.[key] ?? '');

export function paging(req: PayloadRequest): { page: number; limit: number } {
  const page = Math.max(1, Number.parseInt(query(req, 'page') || '1', 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(query(req, 'limit') || '20', 10) || 20));
  return { page, limit };
}

type Handler = (req: PayloadRequest, partner: PartnerDoc) => Promise<Response>;

/**
 * Wrap a handler that needs a signed-in partner: checks the token, applies a per-partner
 * rate limit (120 requests a minute), and turns any unexpected error into a clean 500.
 * `needs: 'verified'` also refuses partners who are not verified yet.
 */
export function withPartner(
  handler: Handler,
  opts: { needs?: 'any' | 'active' | 'verified' } = {},
) {
  return async (req: PayloadRequest): Promise<Response> => {
    try {
      const partner = await currentPartner(req);
      if (!partner) return fail('unauthorized', 'Please sign in again.');
      if (rateLimited(`partner-api:${partner.id}`, 120, 60_000)) {
        return fail('rate-limited', 'Too many requests. Please wait a moment.');
      }
      const needs = opts.needs ?? 'active';
      if (needs !== 'any' && (partner.status === 'suspended' || partner.status === 'rejected')) {
        return fail('account-suspended', 'Your account is not active. Please contact support.');
      }
      if (needs === 'verified' && partner.status !== 'verified') {
        return fail('account-pending', 'Your account is not verified yet.');
      }
      return await handler(req, partner);
    } catch (error) {
      req.payload.logger.error({ err: error, path: req.url }, 'partner-api: unexpected error');
      return fail('server', 'Something went wrong. Please try again.');
    }
  };
}

/** For public routes (sign-up, sign-in): per-IP limit and the same error handling. */
export function publicRoute(
  name: string,
  max: number,
  windowMs: number,
  handler: (req: PayloadRequest) => Promise<Response>,
) {
  return async (req: PayloadRequest): Promise<Response> => {
    try {
      if (rateLimited(`partner-${name}:${requesterIp(req)}`, max, windowMs)) {
        return fail('rate-limited', 'Too many attempts. Please wait a few minutes.');
      }
      return await handler(req);
    } catch (error) {
      req.payload.logger.error({ err: error, path: req.url }, 'partner-api: unexpected error');
      return fail('server', 'Something went wrong. Please try again.');
    }
  };
}

export const idOf = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'object')
    return (v as { id?: unknown }).id == null ? null : String((v as { id: unknown }).id);
  return String(v);
};

/** {id, name} for a Location id, from the (cached) place index. */
export async function cityRef(
  req: PayloadRequest,
  v: unknown,
): Promise<{ id: number; name: string } | null> {
  const id = idOf(v);
  if (!id) return null;
  const place = (await placeIndex(req.payload)).byId.get(id);
  return place ? { id: Number(id), name: place.name } : { id: Number(id), name: '' };
}

export const iso = (v: unknown): string | null => (v ? new Date(String(v)).toISOString() : null);
