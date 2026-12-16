import { randomInt } from 'node:crypto';
import { sql } from '@payloadcms/db-postgres';
import type { Payload } from 'payload';
import { kickEngine, refreshSubscription } from './engine.js';
import { ledger } from './ledger.js';
import { notifyPartner } from './notify.js';
import { marketSettings } from './settings.js';

/**
 * Refer a friend. Every partner has a code (MP + 6 letters/digits). A mover who signs up
 * with it is recorded as a referral; when that mover's FIRST package payment is approved,
 * the referring partner earns free leads (set in the CMS), added as extra leads to their
 * running package, or to their next package if none is running. The new mover can get
 * welcome leads on that first package too.
 *
 * Every reward is claimed with a conditional UPDATE first, so it can never be given twice,
 * and leads are added with a targeted UPDATE (never a whole-document write).
 */

type Row = Record<string, unknown>;
type Id = number | string;
const db = (payload: Payload) =>
  (
    payload.db as unknown as {
      drizzle: { execute: (q: unknown) => Promise<{ rows?: Row[] }> };
    }
  ).drizzle;

// No 0/O, 1/I/L: easy to read out on the phone.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newReferralCode = (): string =>
  `MP${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;
export const normaliseCode = (code: unknown): string =>
  String(code ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

/** The partner's code, made now if they have none yet (accounts from before referrals). */
export async function codeFor(payload: Payload, partnerId: Id): Promise<string> {
  for (let i = 0; i < 5; i += 1) {
    const res = await db(payload)
      .execute(
        sql`UPDATE partners SET referral_code = COALESCE(referral_code, ${newReferralCode()})
            WHERE id = ${Number(partnerId)} RETURNING referral_code`,
      )
      .catch(() => null); // a clash with another code: try another
    const code = res?.rows?.[0]?.referral_code;
    if (code) return String(code);
  }
  throw new Error('Could not make a referral code');
}

/** The partner a code belongs to, if that account is in good standing. */
export async function referrerFor(payload: Payload, code: unknown): Promise<Row | null> {
  const c = normaliseCode(code);
  if (c.length < 4) return null;
  const p = (
    await payload.find({
      collection: 'partners',
      where: { referralCode: { equals: c } } as never,
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as unknown as Row | undefined;
  if (!p || p.status === 'suspended' || p.status === 'rejected') return null;
  return p;
}

/** A new mover signed up with a code: remember who referred them. */
export async function recordReferral(payload: Payload, referrer: Row, joined: Row): Promise<void> {
  await payload.create({
    collection: 'partner-referrals',
    data: {
      title: `${joined.businessName} (referred by ${referrer.businessName})`,
      referrer: Number(referrer.id),
      referred: Number(joined.id),
      code: String(referrer.referralCode),
      status: 'joined',
    } as never,
    overrideAccess: true,
  });
  await db(payload).execute(
    sql`UPDATE partners SET referred_by_id = ${Number(referrer.id)} WHERE id = ${Number(joined.id)}`,
  );
  const s = await marketSettings(payload);
  if (s.referralsEnabled && s.referralRewardLeads > 0) {
    await notifyPartner(payload, referrer.id as Id, {
      type: 'referral',
      title: `${joined.businessName} joined with your code`,
      body: `You get ${s.referralRewardLeads} free leads when their first package payment is confirmed.`,
    });
  }
}

/** Add leads to the partner's running package (soonest ending). Returns it, or null. */
async function addLeads(
  payload: Payload,
  partnerId: Id,
  n: number,
  subscriptionId?: Id,
): Promise<{ id: number; packageName: string } | null> {
  const res = await db(payload).execute(sql`
    UPDATE partner_subscriptions SET extra_leads = COALESCE(extra_leads, 0) + ${n}
     WHERE id = (
       SELECT id FROM partner_subscriptions
        WHERE partner_id = ${Number(partnerId)}
          AND status IN ('active', 'exhausted') AND ends_at > now()
          ${subscriptionId ? sql`AND id = ${Number(subscriptionId)}` : sql``}
        ORDER BY ends_at ASC LIMIT 1)
    RETURNING id, package_name`);
  const row = res.rows?.[0];
  if (!row) return null;
  await refreshSubscription(payload, Number(row.id)); // an exhausted package becomes active again
  return { id: Number(row.id), packageName: String(row.package_name) };
}

/** Give a referral's reward (claimed by the caller) to the referring partner. */
async function payReward(payload: Payload, ref: Row, n: number): Promise<void> {
  const referrerId = ref.referrer_id as number;
  const pkg = n > 0 ? await addLeads(payload, referrerId, n) : null;
  if (n > 0 && !pkg) {
    // Nothing running: keep it for their next package.
    await db(payload).execute(sql`
      UPDATE partner_referrals SET status = 'reward-pending', reward_leads = ${n},
        qualified_at = COALESCE(qualified_at, now()) WHERE id = ${Number(ref.id)}`);
    await notifyPartner(payload, referrerId, {
      type: 'referral',
      title: `You earned ${n} free leads`,
      body: `${ref.business_name} bought their first package. The leads will be added to your next package.`,
    });
    return;
  }
  await db(payload).execute(sql`
    UPDATE partner_referrals SET status = 'rewarded', reward_leads = ${n},
      reward_subscription_id = ${pkg?.id ?? null}, rewarded_at = now(),
      qualified_at = COALESCE(qualified_at, now()) WHERE id = ${Number(ref.id)}`);
  if (!pkg) return;
  await ledger(payload, {
    partner: referrerId,
    subscription: pkg.id,
    event: 'referral-reward',
    note: `${n} free leads: ${ref.business_name} joined with their code`,
  });
  await notifyPartner(payload, referrerId, {
    type: 'referral',
    title: `${n} free leads added`,
    body: `${ref.business_name} joined with your code. ${n} leads were added to ${pkg.packageName}.`,
  });
}

/**
 * A package was just approved (status → active). Rewards the partner who referred this
 * mover (first package only), gives the mover any welcome leads, and pays out this
 * partner's own rewards that were waiting for a package. Never throws.
 */
export async function onPackageActivated(payload: Payload, sub: Row): Promise<void> {
  try {
    const partnerId = Number(
      typeof sub.partner === 'object' ? (sub.partner as Row)?.id : sub.partner,
    );
    const s = await marketSettings(payload, true);
    let touched = false;

    // 1. Was this mover referred, and is this their first approved package?
    const earlier = await payload.count({
      collection: 'partner-subscriptions',
      where: {
        and: [
          { partner: { equals: partnerId } },
          { approvedAt: { exists: true } },
          { id: { not_equals: sub.id } },
        ],
      } as never,
      overrideAccess: true,
    });
    if (!earlier.totalDocs && s.referralsEnabled) {
      // Claim it: only one caller can move a referral out of "joined".
      const claimed = await db(payload).execute(sql`
        UPDATE partner_referrals r SET status = 'reward-pending', qualified_at = now(),
          welcome_leads = ${s.referralWelcomeLeads}
         WHERE r.referred_id = ${partnerId} AND r.status = 'joined'
        RETURNING r.id, r.referrer_id,
          (SELECT business_name FROM partners WHERE id = r.referred_id) AS business_name,
          (SELECT status FROM partners WHERE id = r.referrer_id) AS referrer_status`);
      const ref = claimed.rows?.[0];
      if (ref) {
        touched = true;
        if (ref.referrer_status === 'suspended' || ref.referrer_status === 'rejected') {
          await db(payload).execute(sql`
            UPDATE partner_referrals SET status = 'rejected',
              reject_reason = 'The referring partner’s account was not active.' WHERE id = ${Number(ref.id)}`);
        } else {
          await payReward(payload, ref, s.referralRewardLeads);
        }
        if (s.referralWelcomeLeads > 0) {
          const pkg = await addLeads(payload, partnerId, s.referralWelcomeLeads, sub.id as Id);
          if (pkg) {
            await ledger(payload, {
              partner: partnerId,
              subscription: pkg.id,
              event: 'referral-welcome',
              note: `${s.referralWelcomeLeads} welcome leads (joined with a referral code)`,
            });
            await notifyPartner(payload, partnerId, {
              type: 'referral',
              title: `${s.referralWelcomeLeads} welcome leads added`,
              body: `Thank you for joining with a referral code. They were added to ${pkg.packageName}.`,
            });
          }
        }
      }
    }

    // 2. This partner's own rewards that were waiting for a package.
    const waiting = await db(payload).execute(sql`
      UPDATE partner_referrals r SET status = 'rewarded', rewarded_at = now(),
        reward_subscription_id = ${Number(sub.id)}
       WHERE r.referrer_id = ${partnerId} AND r.status = 'reward-pending' AND COALESCE(r.reward_leads, 0) > 0
      RETURNING r.id, r.reward_leads,
        (SELECT business_name FROM partners WHERE id = r.referred_id) AS business_name`);
    const rows = waiting.rows ?? [];
    const total = rows.reduce((n, r) => n + Number(r.reward_leads ?? 0), 0);
    if (total > 0) {
      touched = true;
      const pkg = await addLeads(payload, partnerId, total, sub.id as Id);
      await ledger(payload, {
        partner: partnerId,
        subscription: Number(sub.id),
        event: 'referral-reward',
        note: `${total} free leads from ${rows.length} referral(s) earned earlier`,
      });
      await notifyPartner(payload, partnerId, {
        type: 'referral',
        title: `${total} free leads added`,
        body: `Your referral rewards were added to ${pkg?.packageName ?? 'your new package'}.`,
      });
    }
    if (touched) kickEngine(payload, 'referral-leads');
  } catch (error) {
    payload.logger.warn({ err: error }, 'partner-referrals: reward step failed');
  }
}
