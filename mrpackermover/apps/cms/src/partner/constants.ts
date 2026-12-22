/**
 * The partner marketplace's fixed lists, in one place. The CMS select fields, the API
 * validation and GET /api/partner/v1/meta (which the app reads for its dropdowns) all come
 * from here, so the app and the backend can never disagree about a value.
 *
 * See docs/partner-marketplace-plan.md for the whole design.
 */
import { MOVE_KINDS } from '../lib/lead-classify.js';

export { MOVE_KINDS };

type Opt = { readonly value: string; readonly label: string };
export const options = (list: readonly Opt[]) =>
  list.map((o) => ({ label: o.label, value: o.value }));

/** A partner business account's life. Only `verified` partners receive leads. */
export const PARTNER_STATUS = [
  { value: 'pending', label: 'Signed up' },
  { value: 'under-review', label: 'Documents under review' },
  { value: 'verified', label: 'Verified' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'rejected', label: 'Rejected' },
] as const;
export type PartnerStatus = (typeof PARTNER_STATUS)[number]['value'];

/** Files a partner uploads. `required` documents are needed before verification. */
export const FILE_KINDS = [
  { value: 'aadhaar', label: 'Aadhaar card', kyc: true, required: true },
  { value: 'pan', label: 'PAN card', kyc: true, required: true },
  { value: 'bank-proof', label: 'Cancelled cheque / bank proof', kyc: true, required: true },
  { value: 'gst', label: 'GST certificate', kyc: true, required: false },
  {
    value: 'business-proof',
    label: 'Business proof (Udyam, shop licence…)',
    kyc: true,
    required: false,
  },
  { value: 'photo', label: 'Owner photo', kyc: true, required: false },
  { value: 'logo', label: 'Business logo', kyc: false, required: false },
  { value: 'payment-proof', label: 'Payment screenshot', kyc: false, required: false },
  { value: 'ticket-attachment', label: 'Support attachment', kyc: false, required: false },
  { value: 'profile-photo', label: 'Profile photo', kyc: false, required: false },
  { value: 'complaint-attachment', label: 'Complaint reply photo', kyc: false, required: false },
] as const;
export type FileKind = (typeof FILE_KINDS)[number]['value'];
export const KYC_KINDS = FILE_KINDS.filter((k) => k.kyc).map((k) => k.value);
export const REQUIRED_KYC = FILE_KINDS.filter((k) => k.required).map((k) => k.value);

export const FILE_STATUS = [
  { value: 'submitted', label: 'Submitted' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
] as const;

/** An order / subscription (a package bought by a partner). */
export const ORDER_STATUS = [
  { value: 'awaiting-payment', label: 'Awaiting payment' },
  { value: 'payment-submitted', label: 'Payment submitted (check it)' },
  { value: 'active', label: 'Active' },
  { value: 'exhausted', label: 'All leads used' },
  { value: 'expired', label: 'Expired' },
  { value: 'rejected', label: 'Payment rejected' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;
export type OrderStatus = (typeof ORDER_STATUS)[number]['value'];

export const PACKAGE_TIERS = [
  { value: 'starter', label: 'Starter' },
  { value: 'standard', label: 'Standard' },
  { value: 'pro', label: 'Pro' },
] as const;

/** A partner's own pipeline for a lead they received. */
export const ALLOCATION_STAGES = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'not-reachable', label: 'Not reachable' },
  { value: 'follow-up', label: 'Follow-up' },
  { value: 'quoted', label: 'Quoted' },
  { value: 'scheduled', label: 'Survey / move scheduled' },
  { value: 'won', label: 'Won' },
  { value: 'lost', label: 'Lost' },
] as const;
export type AllocationStage = (typeof ALLOCATION_STAGES)[number]['value'];
export const STAGES_NEEDING_DATE: AllocationStage[] = ['follow-up', 'scheduled'];

export const LOST_REASONS = [
  { value: 'price', label: 'Price too high' },
  { value: 'chose-other', label: 'Chose another mover' },
  { value: 'postponed', label: 'Move postponed / cancelled' },
  { value: 'not-interested', label: 'Not interested' },
  { value: 'no-response', label: 'Stopped responding' },
  { value: 'other', label: 'Other' },
] as const;

/** Why a partner reports a lead as bad. `auto` reasons are checked and credited by us. */
export const BAD_LEAD_REASONS = [
  { value: 'wrong-number', label: 'Wrong / switched-off number', auto: true },
  { value: 'duplicate', label: 'Duplicate (I already got this customer)', auto: true },
  { value: 'fake', label: 'Fake / test / abusive', auto: false },
  { value: 'never-asked', label: 'Customer says they never asked', auto: false },
  { value: 'already-moved', label: 'Already moved / booked before I got it', auto: false },
  { value: 'wrong-details', label: 'City or kind of move was wrong', auto: false },
] as const;
export type BadLeadReason = (typeof BAD_LEAD_REASONS)[number]['value'];

export const BAD_LEAD_DECISIONS = [
  { value: 'pending', label: 'Waiting for review' },
  { value: 'credited', label: 'Credited (lead returned)' },
  { value: 'rejected', label: 'Not credited' },
] as const;

/** How a lead reached a partner. */
export const ALLOCATION_SOURCES = [
  { value: 'rule', label: 'Automatic (rule)' },
  { value: 'admin', label: 'Given by staff' },
  { value: 'free', label: 'Free / goodwill (not from a package)' },
] as const;

export const TICKET_CATEGORIES = [
  { value: 'package', label: 'Package' },
  { value: 'payment', label: 'Payment' },
  { value: 'lead-quality', label: 'Lead quality' },
  { value: 'app', label: 'App' },
  { value: 'account', label: 'Account' },
  { value: 'documents', label: 'Documents / KYC' },
  { value: 'other', label: 'Other' },
] as const;

export const TICKET_STATUS = [
  { value: 'open', label: 'Open' },
  { value: 'in-progress', label: 'In progress' },
  { value: 'waiting-on-partner', label: 'Waiting on partner' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'closed', label: 'Closed' },
] as const;

/** A customer's complaint about a partner, logged by our staff. */
export const COMPLAINT_CATEGORIES = [
  { value: 'no-show', label: 'Did not turn up' },
  { value: 'late', label: 'Late for survey or move' },
  { value: 'damage', label: 'Damage or loss' },
  { value: 'overcharging', label: 'Charged more than quoted' },
  { value: 'advance-no-service', label: 'Took an advance, then no service' },
  { value: 'behaviour', label: 'Rude or unprofessional' },
  { value: 'other', label: 'Other' },
] as const;

export const COMPLAINT_STATUS = [
  { value: 'open', label: 'Waiting for partner reply' },
  { value: 'partner-replied', label: 'Partner replied' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'dismissed', label: 'Not upheld' },
] as const;
export const COMPLAINT_CLOSED = ['resolved', 'dismissed'];

export const COMPLAINT_SOURCES = [
  { value: 'phone', label: 'Phone call' },
  { value: 'website', label: 'Website / contact form' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'email', label: 'Email' },
  { value: 'review', label: 'Online review' },
  { value: 'other', label: 'Other' },
] as const;

/** Kinds of question in the app feedback form (questions themselves are set in the CMS). */
export const FEEDBACK_QUESTION_TYPES = [
  { value: 'yes-no', label: 'Yes / No' },
  { value: 'rating', label: 'Stars (1 to 5)' },
  { value: 'text', label: 'Written answer' },
] as const;

/** A partner who joined with another partner's referral code. */
export const REFERRAL_STATUS = [
  { value: 'joined', label: 'Joined (no package bought yet)' },
  { value: 'reward-pending', label: 'Earned: waiting for a package to add the leads to' },
  { value: 'rewarded', label: 'Rewarded' },
  { value: 'rejected', label: 'Not rewarded' },
] as const;

/** Defaults for the Refer a friend and App feedback tabs (also used until that page is saved). */
export const REFERRAL_MESSAGE_DEFAULT =
  'I get customer enquiries for my packers and movers business from MrMoverPacker. Join with my code {code} and start getting leads: {link}';
export const REFERRAL_TERMS_DEFAULT =
  'The reward is given once the mover you referred is verified and their first package payment is confirmed. The free leads are added to your current package, or to your next one if you have none running. A mover can join with one code only. Accounts made only to earn rewards are not rewarded. MrMoverPacker may change or end this offer at any time.';
export const FEEDBACK_QUESTIONS_DEFAULT = [
  {
    id: 'lead-details',
    question: 'Are the lead details correct and genuine?',
    type: 'yes-no',
    required: true,
  },
  {
    id: 'reach',
    question: 'Are you able to reach the customers on call?',
    type: 'yes-no',
    required: true,
  },
  {
    id: 'quotes',
    question: 'Did you send a quote to every customer you reached?',
    type: 'yes-no',
    required: true,
  },
  {
    id: 'easy',
    question: 'Is the app easy to understand and use?',
    type: 'yes-no',
    required: true,
  },
  { id: 'improve', question: 'What should we improve?', type: 'text', required: false },
] as const;

/** A partner asking us for (more) leads in some cities. */
export const LEAD_REQUEST_STATUS = [
  { value: 'new', label: 'New' },
  { value: 'in-touch', label: 'We are in touch' },
  { value: 'done', label: 'Done' },
  { value: 'cancelled', label: 'Withdrawn by the partner' },
] as const;

export const NOTIFICATION_TYPES = [
  { value: 'new-lead', label: 'New lead' },
  { value: 'lead-taken-back', label: 'Lead taken back' },
  { value: 'payment-approved', label: 'Payment approved' },
  { value: 'payment-rejected', label: 'Payment rejected' },
  { value: 'package-ending', label: 'Package ending soon' },
  { value: 'package-ended', label: 'Package ended' },
  { value: 'bad-lead-decided', label: 'Bad-lead report decided' },
  { value: 'ticket-reply', label: 'Support replied' },
  { value: 'account', label: 'Account' },
  { value: 'documents', label: 'Documents reviewed' },
  { value: 'complaint', label: 'Customer complaint' },
  { value: 'complaint-update', label: 'Complaint update' },
  { value: 'referral', label: 'Referral reward' },
  { value: 'lead-request', label: 'Lead request update' },
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]['value'];

/** What staff choose for a lead on the lead screen. */
export const MARKET_MODES = [
  { value: 'auto', label: 'Automatic (as set in Partner marketplace)' },
  { value: 'hold', label: 'Keep for our team (never give to partners)' },
  { value: 'sell-now', label: 'Give to partners now' },
] as const;

/** What the engine last decided for a lead (written by the engine only). */
export const MARKET_STATUS = [
  { value: 'not-checked', label: 'Not checked yet' },
  { value: 'kept', label: 'Kept for our team' },
  { value: 'not-sellable', label: 'Not for partners' },
  { value: 'offered', label: 'With partners' },
  { value: 'unsold', label: 'For partners, but none has a package for it' },
  { value: 'held', label: 'Kept by staff (Keep for our team)' },
] as const;

export const DEVICE_PLATFORMS = [
  { value: 'expo', label: 'Expo push (React Native)' },
  { value: 'fcm', label: 'Firebase (Android/iOS)' },
] as const;

/** Version of the partner agreement accepted at signup; bump when the text changes. */
export const AGREEMENT_VERSION = '2026-12-15';

export const MAX_PARTNERS_PER_LEAD = 2;
