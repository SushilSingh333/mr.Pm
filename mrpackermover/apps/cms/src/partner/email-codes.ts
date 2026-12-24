import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { sql } from '@payloadcms/db-postgres';
import type { Payload } from 'payload';
import { rateLimited } from './auth.js';
import { codeEmail, sendEmail } from './email.js';

/**
 * One-time 6-digit codes sent to a partner's email: to verify the address, or to reset a
 * forgotten password. One code per partner at a time (a new one replaces the old), kept
 * only as a keyed hash, valid for CODE_MINUTES, CODE_TRIES wrong tries, and a new one at
 * most every RESEND_SECONDS (and SENDS_PER_HOUR an hour), so codes cannot be guessed or
 * used to flood someone's inbox. Written with plain SQL, like the sign-in counters.
 */

export type CodePurpose = 'verify' | 'reset';
export const CODE_MINUTES = 15;
export const CODE_TRIES = 5;
export const RESEND_SECONDS = 60;
const SENDS_PER_HOUR = 5;

type Row = Record<string, unknown>;
const db = (payload: Payload) =>
  (
    payload.db as unknown as {
      drizzle: { execute: (q: unknown) => Promise<{ rows?: Row[] }> };
    }
  ).drizzle;

const norm = (email: unknown) =>
  String(email ?? '')
    .trim()
    .toLowerCase();

/** The code is tied to the address it was sent to: it proves nothing about any other. */
const hashOf = (partnerId: number, purpose: CodePurpose, email: string, code: string): string => {
  const s = process.env.PAYLOAD_SECRET;
  if (!s) throw new Error('PAYLOAD_SECRET is not set');
  return createHmac('sha256', `partner-email-code:${s}`)
    .update(JSON.stringify([partnerId, purpose, norm(email), code]))
    .digest('hex');
};

export type SendResult =
  { ok: true } | { ok: false; reason: 'wait'; seconds: number } | { ok: false; reason: 'not-sent' };

/** Make a new code and email it to `email`. */
export async function sendCode(
  payload: Payload,
  partner: { id: number; ownerName?: unknown },
  email: string,
  purpose: CodePurpose,
): Promise<SendResult> {
  const id = Number(partner.id);
  const sent = (
    await db(payload).execute(
      sql`SELECT EXTRACT(EPOCH FROM (now() - email_code_sent_at)) AS ago FROM partners WHERE id = ${id}`,
    )
  ).rows?.[0]?.ago;
  if (sent != null && Number(sent) < RESEND_SECONDS) {
    return { ok: false, reason: 'wait', seconds: Math.ceil(RESEND_SECONDS - Number(sent)) };
  }
  if (rateLimited(`partner-email-code:${id}`, SENDS_PER_HOUR, 60 * 60_000)) {
    return { ok: false, reason: 'wait', seconds: 15 * 60 };
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await db(payload).execute(sql`
    UPDATE partners SET email_code_hash = ${hashOf(id, purpose, email, code)}, email_code_purpose = ${purpose},
      email_code_expires_at = now() + make_interval(mins => ${CODE_MINUTES}),
      email_code_tries = 0, email_code_sent_at = now()
    WHERE id = ${id}`);
  const ok = await sendEmail({
    to: email,
    toName: String(partner.ownerName ?? ''),
    ...codeEmail(String(partner.ownerName || 'there'), code, purpose, CODE_MINUTES),
    tag: `partner-${purpose}`,
  });
  if (!ok) {
    // Not sent: no code is waiting, and they may ask again straight away.
    await db(payload).execute(sql`
      UPDATE partners SET email_code_hash = NULL, email_code_sent_at = NULL WHERE id = ${id}`);
    payload.logger.warn({ partner: id, purpose }, 'partner email code: not sent');
    return { ok: false, reason: 'not-sent' };
  }
  return { ok: true };
}

export type CheckResult =
  | { ok: true; email: string }
  | { ok: false; reason: 'wrong'; triesLeft: number }
  | { ok: false; reason: 'expired' | 'too-many' };

/**
 * Check a typed code against the partner's CURRENT email (a code sent to an earlier address
 * fails). A right code is used up; too many wrong ones cancel it.
 */
export async function checkCode(
  payload: Payload,
  partnerId: number,
  purpose: CodePurpose,
  code: unknown,
): Promise<CheckResult> {
  const id = Number(partnerId);
  const row = (
    await db(payload).execute(sql`
      SELECT email, email_code_hash AS hash, email_code_purpose AS purpose, email_code_tries AS tries,
             (email_code_expires_at > now()) AS live
      FROM partners WHERE id = ${id}`)
  ).rows?.[0];
  if (!row?.hash || !row.email || row.purpose !== purpose || !row.live)
    return { ok: false, reason: 'expired' };
  if (Number(row.tries ?? 0) >= CODE_TRIES) return { ok: false, reason: 'too-many' };
  const typed = String(code ?? '').replace(/\D/g, '');
  const want = Buffer.from(String(row.hash), 'hex');
  const got = Buffer.from(hashOf(id, purpose, String(row.email), typed), 'hex');
  if (typed.length === 6 && want.length === got.length && timingSafeEqual(want, got)) {
    await db(payload).execute(sql`
      UPDATE partners SET email_code_hash = NULL, email_code_expires_at = NULL, email_code_tries = 0
      WHERE id = ${id}`);
    return { ok: true, email: norm(row.email) };
  }
  const tries = Number(
    (
      await db(payload).execute(sql`
        UPDATE partners SET email_code_tries = COALESCE(email_code_tries, 0) + 1
        WHERE id = ${id} RETURNING email_code_tries`)
    ).rows?.[0]?.email_code_tries ?? CODE_TRIES,
  );
  if (tries >= CODE_TRIES) {
    await db(payload).execute(sql`
      UPDATE partners SET email_code_hash = NULL, email_code_expires_at = NULL WHERE id = ${id}`);
    return { ok: false, reason: 'too-many' };
  }
  return { ok: false, reason: 'wrong', triesLeft: CODE_TRIES - tries };
}

/** The message for a code that did not work, for the `code` field. */
export function codeProblem(r: Exclude<CheckResult, { ok: true }>): string {
  if (r.reason === 'wrong')
    return `Wrong code. ${r.triesLeft} ${r.triesLeft === 1 ? 'try' : 'tries'} left.`;
  if (r.reason === 'too-many') return 'Too many wrong tries. Ask for a new code.';
  return 'This code has expired. Ask for a new one.';
}

/** Mark the partner's email verified: only if it is still the address the code was sent to. */
export async function markEmailVerified(
  payload: Payload,
  partnerId: number,
  email: string,
): Promise<void> {
  await db(payload).execute(sql`
    UPDATE partners SET email_verified_at = COALESCE(email_verified_at, now())
    WHERE id = ${Number(partnerId)} AND lower(email) = ${norm(email)}`);
}
