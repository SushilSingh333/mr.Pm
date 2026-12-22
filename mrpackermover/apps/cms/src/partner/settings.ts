import type { Payload } from 'payload';
import { sourceLabel } from '../components/dashboard/lead-status.js';
import { MOVE_KINDS, placeIndex } from '../lib/lead-classify.js';
import {
  FEEDBACK_QUESTIONS_DEFAULT,
  MAX_PARTNERS_PER_LEAD,
  REFERRAL_MESSAGE_DEFAULT,
  REFERRAL_TERMS_DEFAULT,
} from './constants.js';

/**
 * One row of "Leads we keep": leads that match it stay with our team, up to `dailyLimit`
 * a day (empty = all of them); after that, the rest of the day's matching leads go to
 * partners. Every empty condition means "any".
 */
export interface KeepRule {
  id: string;
  name?: string | null;
  enabled?: boolean | null;
  cities?: (number | { id: number })[] | null;
  sources?: string[] | null;
  connection?: string | null;
  moveKinds?: string[] | null;
  dailyLimit?: number | null;
  /** Filled in when the settings are read: `name`, or a description made from the row. */
  label: string;
}

export interface MarketSettings {
  enabled: boolean;
  maxPartnersPerLead: number;
  staleAfterHours: number;
  badLeadReportHours: number;
  keepRules: KeepRule[];
  /** Leads that match no keep rule: `partners` (the usual) or `keep`. */
  otherLeads: 'partners' | 'keep';
  /** Give kept leads to partners once our team marks them Lost. */
  sellLostKept: boolean;
  /** Give a lead we would keep to partners still below today's package minimum. */
  fillDailyMinimums: boolean;
  neverSellAccountCustomers: boolean;
  payeeName?: string | null;
  upiId?: string | null;
  qrImage?: unknown;
  bankDetails?: string | null;
  instructions?: string | null;
  unpaidOrderDays: number;
  supportPhone?: string | null;
  supportWhatsapp?: string | null;
  supportEmail?: string | null;
  supportHours?: string | null;
  minAppVersion?: string | null;
  agreementUrl?: string | null;
  agreementText?: string | null;
  referralsEnabled: boolean;
  referralRewardLeads: number;
  referralWelcomeLeads: number;
  appLink?: string | null;
  referralMessage?: string | null;
  referralTerms?: string | null;
  feedbackQuestions: {
    id: string;
    question: string;
    type: 'yes-no' | 'rating' | 'text';
    required?: boolean | null;
  }[];
}

let cached: { at: number; value: MarketSettings } | null = null;

export const clearSettingsCache = (): void => {
  cached = null;
};

/** Partners can pay: a UPI ID, a QR code or bank details are set (Payment details tab). */
export const paymentsReady = (s: MarketSettings): boolean =>
  Boolean(String(s.upiId ?? '').trim() || s.qrImage || String(s.bankDetails ?? '').trim());

export async function marketSettings(payload: Payload, fresh = false): Promise<MarketSettings> {
  if (!fresh && cached && Date.now() - cached.at < 15000) return cached.value;
  const g = (await payload.findGlobal({
    slug: 'partner-marketplace',
    depth: 1,
    overrideAccess: true,
  })) as unknown as Record<string, unknown>;
  const value: MarketSettings = {
    ...(g as object),
    enabled: Boolean(g.enabled),
    maxPartnersPerLead: Math.min(
      MAX_PARTNERS_PER_LEAD,
      Math.max(1, Number(g.maxPartnersPerLead ?? MAX_PARTNERS_PER_LEAD)),
    ),
    staleAfterHours: Number(g.staleAfterHours ?? 48),
    badLeadReportHours: Number(g.badLeadReportHours ?? 48),
    keepRules: await labelled(
      payload,
      (Array.isArray(g.keepRules) ? g.keepRules : []) as KeepRule[],
    ),
    otherLeads: g.otherLeads === 'keep' ? 'keep' : 'partners',
    sellLostKept: g.sellLostKept !== false,
    fillDailyMinimums: Boolean(g.fillDailyMinimums),
    neverSellAccountCustomers: g.neverSellAccountCustomers !== false,
    unpaidOrderDays: Number(g.unpaidOrderDays ?? 3),
    referralsEnabled: Boolean(g.referralsEnabled),
    referralRewardLeads: Math.max(0, Number(g.referralRewardLeads ?? 5)),
    referralWelcomeLeads: Math.max(0, Number(g.referralWelcomeLeads ?? 0)),
    referralMessage: (g.referralMessage as string) || REFERRAL_MESSAGE_DEFAULT,
    referralTerms: (g.referralTerms as string) || REFERRAL_TERMS_DEFAULT,
    // Never saved yet (a fresh server): the built-in questions, so the form is never empty.
    feedbackQuestions: (g.updatedAt && Array.isArray(g.feedbackQuestions)
      ? g.feedbackQuestions
      : FEEDBACK_QUESTIONS_DEFAULT) as MarketSettings['feedbackQuestions'],
  };
  cached = { at: Date.now(), value };
  return value;
}

const ids = (v: KeepRule['cities']): string[] =>
  (v ?? []).map((c) => String(typeof c === 'object' ? c?.id : c)).filter(Boolean);

/** "Noida, Ghaziabad · IVR · first 20 a day": how a keep rule reads in reasons and reports. */
async function labelled(payload: Payload, rows: KeepRule[]): Promise<KeepRule[]> {
  const index = rows.some((r) => r.cities?.length) ? await placeIndex(payload) : null;
  return rows.map((r) => {
    if (r.name?.trim()) return { ...r, label: r.name.trim() };
    const parts = [
      ids(r.cities)
        .map((id) => index?.byId.get(id)?.name ?? `city ${id}`)
        .join(', ') || 'Any city',
      ...(r.sources ?? []).map((v) => sourceLabel(v)),
      r.connection?.trim() ? `"${r.connection.trim()}" connection` : '',
      (r.moveKinds ?? []).map((k) => MOVE_KINDS.find((m) => m.value === k)?.label ?? k).join(', '),
      r.dailyLimit ? `first ${r.dailyLimit} a day` : 'all',
    ].filter(Boolean);
    return { ...r, label: parts.join(' · ') };
  });
}

export const keepRuleCities = ids;
