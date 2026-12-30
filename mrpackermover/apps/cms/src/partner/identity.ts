/**
 * The identity a partner gives at sign-up: a GST number (a registered business), or else a
 * PAN or an Aadhaar number. Each is checked for its shape and, where it has one, its check
 * digit, so typing mistakes are caught at once. (Whether it belongs to them is checked by
 * our team against the documents they upload.)
 *
 * Aadhaar: only the LAST 4 digits are ever stored. Aadhaar rules do not let a business keep
 * full Aadhaar numbers; the full card is in the partner's private documents.
 */

const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

const upper = (v: unknown) =>
  String(v ?? '')
    .replace(/[\s-]/g, '')
    .toUpperCase();

/** A GSTIN: state code + PAN + entity + "Z" + check character (mod-36 check). */
export function gstinValid(raw: unknown): boolean {
  const g = upper(raw);
  if (!GSTIN.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const p = GST_CHARS.indexOf(g[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GST_CHARS[(36 - (sum % 36)) % 36] === g[14];
}

export const panValid = (raw: unknown): boolean => PAN_RE.test(upper(raw));

// Verhoeff check digit, as on every Aadhaar number.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

/** 12 digits, not starting with 0 or 1, with a valid Verhoeff check digit. */
export function aadhaarValid(raw: unknown): boolean {
  const a = String(raw ?? '').replace(/\D/g, '');
  if (!/^[2-9]\d{11}$/.test(a)) return false;
  let c = 0;
  for (let i = 0; i < 12; i += 1) c = D[c]![P[i % 8]![Number(a[11 - i])]!]!;
  return c === 0;
}

export interface IdentityInput {
  gstNumber?: unknown;
  panNumber?: unknown;
  aadhaarNumber?: unknown;
}
export interface Identity {
  gstNumber: string | null;
  panNumber: string | null;
  aadhaarLast4: string | null;
}

/**
 * Read and check what was sent. `fields` holds a message per wrong field; an empty field
 * is simply not given. A GSTIN carries the business's PAN, so PAN is filled from it.
 */
export function readIdentity(b: IdentityInput): {
  value: Identity;
  fields: Record<string, string>;
} {
  const fields: Record<string, string> = {};
  const gst = upper(b.gstNumber);
  const pan = upper(b.panNumber);
  const aadhaar = String(b.aadhaarNumber ?? '').replace(/\D/g, '');
  if (gst && !gstinValid(gst))
    fields.gstNumber = 'Enter a valid 15-character GST number (like 29ABCDE1234F1Z5).';
  if (pan && !panValid(pan)) fields.panNumber = 'Enter a valid PAN (like ABCDE1234F).';
  if (aadhaar && !aadhaarValid(aadhaar))
    fields.aadhaarNumber = 'Enter your 12-digit Aadhaar number.';
  const okGst = gst && !fields.gstNumber ? gst : null;
  return {
    value: {
      gstNumber: okGst,
      panNumber: pan && !fields.panNumber ? pan : okGst ? okGst.slice(2, 12) : null,
      aadhaarLast4: aadhaar && !fields.aadhaarNumber ? aadhaar.slice(-4) : null,
    },
    fields,
  };
}

export const IDENTITY_REQUIRED =
  'Give your GST number (with your company name), or your PAN or Aadhaar number.';

/** Has a GST, PAN or Aadhaar number (a partner record, or what was just read). */
export const hasIdentity = (partner: object): boolean => {
  const p = partner as { gstNumber?: unknown; panNumber?: unknown; aadhaarLast4?: unknown };
  return Boolean(p.gstNumber || p.panNumber || p.aadhaarLast4);
};

/**
 * Sign-up asks for little (name, business, phone, email); the ID number comes before the
 * first purchase. What a partner still needs before buying, as profileCompletion keys.
 */
export const buyingNeeds = (partner: object): string[] =>
  hasIdentity(partner) ? [] : ['identity'];

export const PROFILE_BEFORE_BUYING =
  'Complete your profile to buy a package: add your GST number (with your company name), or your PAN or Aadhaar number.';

/** The two notifications that ask for it: right after sign-up, and one reminder a day later. */
export const ID_NOTICES = {
  signup: {
    title: 'One step before you buy a package',
    body: 'Add your GST number (with your company name), or your PAN or Aadhaar number, in your profile. You need it to buy a package.',
  },
  reminder: {
    title: 'Complete your profile to buy a package',
    body: 'Packages need your GST number (with company name), or your PAN or Aadhaar number. It takes a minute: Profile → Business details.',
  },
} as const;
