import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Sending email to partners (verification and password-reset codes).
 *
 * Through Brevo's web API, because DigitalOcean blocks the usual email ports. Set in the
 * CMS .env (see .env.example): EMAIL_PROVIDER=brevo, BREVO_API_KEY, EMAIL_FROM,
 * EMAIL_FROM_NAME. Brevo also needs the server's IP under Security → Authorized IPs.
 *
 * EMAIL_PROVIDER=outbox (tests only) writes each email as a JSON file to EMAIL_OUTBOX_DIR
 * instead of sending it, so the end-to-end test can read the code.
 *
 * Nothing here throws: a failed send returns false and is remembered, so the Partner desk
 * can warn that emails are not going out.
 */

export interface Email {
  to: string;
  toName?: string;
  subject: string;
  text: string;
  html: string;
  tag?: string;
}

let last: { ok: boolean; at: string; error?: string } | null = null;

export function emailConfigured(): boolean {
  const p = process.env.EMAIL_PROVIDER;
  if (p === 'outbox') return Boolean(process.env.EMAIL_OUTBOX_DIR);
  if (p === 'brevo') return Boolean(process.env.BREVO_API_KEY && process.env.EMAIL_FROM);
  return false;
}

/** Is email set up, and did the last send work? (For the Partner desk.) */
export const emailStatus = () => ({ configured: emailConfigured(), last });

export async function sendEmail(e: Email): Promise<boolean> {
  const at = new Date().toISOString();
  try {
    const provider = process.env.EMAIL_PROVIDER;
    if (provider === 'outbox' && process.env.EMAIL_OUTBOX_DIR) {
      const dir = process.env.EMAIL_OUTBOX_DIR;
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, `${Date.now()}-${randomBytes(4).toString('hex')}.json`),
        JSON.stringify({ ...e, at }),
      );
    } else if (provider === 'brevo' && process.env.BREVO_API_KEY && process.env.EMAIL_FROM) {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': process.env.BREVO_API_KEY,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: {
            email: process.env.EMAIL_FROM,
            name: process.env.EMAIL_FROM_NAME || 'MrMoverPacker',
          },
          to: [{ email: e.to, ...(e.toName ? { name: e.toName } : {}) }],
          subject: e.subject,
          textContent: e.text,
          htmlContent: e.html,
          ...(e.tag ? { tags: [e.tag] } : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Brevo ${res.status}: ${(await res.text()).slice(0, 200)}`);
    } else {
      throw new Error('Email is not set up (EMAIL_PROVIDER and BREVO_API_KEY in the CMS .env).');
    }
    last = { ok: true, at };
    return true;
  } catch (err) {
    last = { ok: false, at, error: String((err as Error).message ?? err).slice(0, 240) };
    return false;
  }
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** A plain, readable email: a greeting, one short paragraph, an optional big code. */
function layout(greeting: string, lines: string[], code?: string): { text: string; html: string } {
  const text = [greeting, '', ...lines.flatMap((l) => [l, '']), code ? `Code: ${code}` : '']
    .concat(['', 'MrMoverPacker'])
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1f2330">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">
<p style="margin:0 0 16px;font-size:16px">${esc(greeting)}</p>
${lines.map((l) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.5">${esc(l)}</p>`).join('\n')}
${code ? `<p style="margin:20px 0;font-size:32px;font-weight:bold;letter-spacing:8px">${esc(code)}</p>` : ''}
<p style="margin:24px 0 0;font-size:13px;color:#676b81">MrMoverPacker</p>
</div></body></html>`;
  return { text, html };
}

export function codeEmail(
  name: string,
  code: string,
  purpose: 'verify' | 'reset',
  minutes: number,
): Pick<Email, 'subject' | 'text' | 'html'> {
  const body =
    purpose === 'verify'
      ? layout(
          `Hello ${name},`,
          [
            'Enter this code in the MrMoverPacker Partner app to verify your email.',
            `It works for ${minutes} minutes.`,
          ],
          code,
        )
      : layout(
          `Hello ${name},`,
          [
            'Someone asked to reset the password of your MrMoverPacker Partner account. Enter this code in the app to choose a new password.',
            `It works for ${minutes} minutes. If you did not ask for this, ignore this email: your password stays the same.`,
          ],
          code,
        );
  return {
    subject:
      purpose === 'verify'
        ? `${code} is your MrMoverPacker verification code`
        : `${code} is your MrMoverPacker password reset code`,
    ...body,
  };
}

export function passwordChangedEmail(name: string): Pick<Email, 'subject' | 'text' | 'html'> {
  return {
    subject: 'Your MrMoverPacker password was changed',
    ...layout(`Hello ${name},`, [
      'The password of your MrMoverPacker Partner account was just changed with a code sent to this email, and every phone was signed out.',
      'If this was not you, call us straight away.',
    ]),
  };
}

/** ra****@gmail.com: enough for the partner to recognise, not enough to read. */
export function maskEmail(email: string): string {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 2)}${'*'.repeat(Math.max(2, user.length - 2))}@${domain}`;
}
