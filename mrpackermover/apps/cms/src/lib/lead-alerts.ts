import { createHash } from 'node:crypto';
import type { Payload } from 'payload';
import { sendNotification, setVapidDetails } from 'web-push';
import { personCase, sourceLabel } from '../components/dashboard/lead-status.js';

/**
 * Lead alerts: a phone or laptop buzzes when a lead lands, even with the admin closed.
 *
 * This is the browser's own Web Push (Chrome, Edge, Firefox, Safari), not a paid
 * service. Each device that turns alerts on gives us a private address at Google's or
 * Apple's push service; we send to that address and the browser shows the notification
 * through the small service worker served by /api/lead-alerts/sw.js.
 *
 * WHERE DEVICES ARE KEPT. One row per device in Payload's own `payload-preferences`
 * table, keyed `lead-alerts:<hash of the device's address>`. That table already exists,
 * belongs to a user, and is hidden from the admin - so turning this on needs no new
 * table and no migration on the droplet. Rows are only ever created or deleted, never
 * edited: the preference collection rewrites its `user` field from whoever is signed in
 * on every save, and a save from a hook (nobody signed in) would orphan the row.
 *
 * WHO HEARS WHAT
 *   - A new lead: every admin and handler (they distribute the work), and its owner if
 *     round robin or a handler gave it one ("for you").
 *   - A lead handed to someone: the new owner.
 *   - A customer who got in touch again on a lead someone owns: that owner (the same
 *     moment the lead goes back to "new to you" on their board).
 *   Never the person who made the change - a handler assigning a lead to themselves does
 *   not need telling.
 *
 * The phone number is NOT in the notification: it shows on a locked screen, to anyone
 * near the phone. Tapping the alert opens the lead, where the Call button is.
 *
 * Off when the VAPID keys are missing from the environment: nothing is sent, nothing
 * fails, and the switch in the sidebar says alerts are not set up on this server.
 */

export const DEVICE_KEY_PREFIX = 'lead-alerts:';

type Kind = 'new' | 'yours' | 'assigned' | 'back';

export interface PushDevice {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface LeadLike {
  id?: string | number;
  name?: string | null;
  service?: string | null;
  pickup?: string | null;
  dropLocation?: string | null;
  source?: string | null;
  assignedTo?: unknown;
  assignedByName?: string | null;
  acknowledgedAt?: string | null;
}

const idOf = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'object') {
    const id = (v as { id?: unknown }).id;
    return id == null ? null : String(id);
  }
  return String(v);
};

let configured: boolean | null = null;

/** The public half of the key pair, for the browser to subscribe with; null when off. */
export function publicKey(): string | null {
  return process.env.VAPID_PUBLIC_KEY?.trim() || null;
}

function ready(payload?: Payload): boolean {
  if (configured !== null) return configured;
  const pub = publicKey();
  const priv = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:support@mrmoverpacker.com';
  if (!pub || !priv) {
    configured = false;
    payload?.logger.info('lead-alerts: VAPID keys not set, push alerts are off');
    return false;
  }
  setVapidDetails(subject, pub, priv);
  configured = true;
  return true;
}

/**
 * The browsers' push services - the only places a device address may point. Without
 * this, anyone signed in could save a "device" at an internal address and make the
 * server call it. Chrome, Edge (also FCM or WNS), Opera, Samsung, Brave: Google's FCM;
 * Firefox: Mozilla; Safari: Apple; old Edge: Windows Notification Service.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'];
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com'];

/**
 * Whether this is a real push service address. LEAD_ALERTS_TEST_PUSH_HOSTS (a comma
 * list, e.g. "127.0.0.1:4443") adds the local stand-in used by verify-lead-alerts; it is
 * never set on the server.
 */
export function isPushServiceUrl(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const testHosts = (process.env.LEAD_ALERTS_TEST_PUSH_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (testHosts.includes(url.host.toLowerCase())) return true;
  if (url.port) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

/** The preference key for one device: stable, short, and not the address itself. */
export const deviceKey = (endpoint: string): string =>
  DEVICE_KEY_PREFIX + createHash('sha256').update(endpoint).digest('hex').slice(0, 32);

/**
 * Who should hear about this save, and why. Pure, so the rules above are easy to read
 * and to test: no database, no network.
 */
export function alertsFor(input: {
  operation: 'create' | 'update';
  doc: LeadLike;
  previousDoc?: LeadLike | null;
  actorId?: string | null;
  staffIds: string[];
}): Map<string, Kind> {
  const { operation, doc, previousDoc, actorId, staffIds } = input;
  const out = new Map<string, Kind>();
  const owner = idOf(doc.assignedTo);

  if (operation === 'create') {
    for (const id of staffIds) out.set(id, 'new');
    // "For you" beats "new" for the person who has it - one alert each, the useful one.
    if (owner) out.set(owner, 'yours');
  } else {
    const before = idOf(previousDoc?.assignedTo);
    if (owner && owner !== before) out.set(owner, 'assigned');
    else if (owner && previousDoc?.acknowledgedAt && !doc.acknowledgedAt) out.set(owner, 'back');
  }

  if (actorId) out.delete(actorId);
  return out;
}

/** The words on the notification. Short: a lock screen shows two lines. */
export function messageFor(
  kind: Kind,
  lead: LeadLike,
): {
  title: string;
  body: string;
  url: string;
  tag: string;
} {
  const name = personCase(String(lead.name ?? '').trim()) || 'A customer';
  const what = lead.service?.trim() || 'Price check';
  const route = [lead.pickup, lead.dropLocation]
    .map((s) => String(s ?? '').trim())
    .filter(Boolean)
    .join(' to ');
  const from = sourceLabel(lead.source ?? undefined);
  const detail = [what, route, from].filter(Boolean).join(' · ');

  const title =
    kind === 'yours'
      ? `New lead for you: ${name}`
      : kind === 'assigned'
        ? `Lead given to you: ${name}`
        : kind === 'back'
          ? `${name} got in touch again`
          : `New lead: ${name}`;
  const body =
    kind === 'assigned' && lead.assignedByName
      ? `${detail} · from ${lead.assignedByName}`
      : kind === 'back'
        ? `Back in your new leads · ${detail}`
        : detail;

  return {
    title,
    body,
    url: `/admin/collections/leads/${lead.id}`,
    // One notification per lead per device: a second event on the same lead replaces
    // the first instead of stacking.
    tag: `lead-${lead.id}`,
  };
}

/** Every device saved for these users, with the row it lives in. */
async function devicesOf(
  payload: Payload,
  userIds: string[],
): Promise<{ rowId: string | number; userId: string; device: PushDevice }[]> {
  if (userIds.length === 0) return [];
  const res = await payload.find({
    collection: 'payload-preferences',
    where: {
      and: [
        { key: { contains: DEVICE_KEY_PREFIX } },
        { 'user.relationTo': { equals: 'users' } },
        { 'user.value': { in: userIds } },
      ],
    } as never,
    depth: 0,
    limit: 1000,
    pagination: false,
    overrideAccess: true,
  });
  const out: { rowId: string | number; userId: string; device: PushDevice }[] = [];
  for (const row of res.docs as {
    id: string | number;
    user?: { value?: unknown };
    value?: unknown;
  }[]) {
    const d = row.value as Partial<PushDevice> | null;
    if (!d?.endpoint || !d.keys?.p256dh || !d.keys?.auth) continue;
    out.push({ rowId: row.id, userId: idOf(row.user?.value) ?? '', device: d as PushDevice });
  }
  return out;
}

/**
 * Send one message to every device of these users. A device the push service no longer
 * knows (404/410 - the person cleared site data, or the browser rotated its address) is
 * forgotten, so the list does not fill with dead phones.
 */
export async function pushToUsers(
  payload: Payload,
  messages: Map<string, ReturnType<typeof messageFor>>,
): Promise<number> {
  if (!ready(payload) || messages.size === 0) return 0;
  const devices = await devicesOf(payload, [...messages.keys()]);
  let sent = 0;
  await Promise.all(
    devices.map(async ({ rowId, userId, device }) => {
      const message = messages.get(userId);
      if (!message || !isPushServiceUrl(device.endpoint)) return;
      try {
        await sendNotification(device, JSON.stringify(message), {
          // A phone that is off or offline still gets the alert when it comes back,
          // for up to 12 hours: a lead from this morning is still worth a call.
          TTL: 12 * 60 * 60,
          urgency: 'high',
          topic: message.tag.slice(0, 32),
        });
        sent += 1;
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await payload
            .delete({ collection: 'payload-preferences', id: rowId, overrideAccess: true })
            .catch(() => undefined);
        } else {
          payload.logger.warn({ err: error, status }, 'lead-alerts: a push could not be delivered');
        }
      }
    }),
  );
  return sent;
}

/**
 * One message to one device: the "alerts are on" confirmation, so the person who just
 * tapped the switch sees a real alert arrive on that phone, which is the only proof that
 * matters. Returns false when it could not be delivered.
 */
export async function pushToDevice(
  payload: Payload,
  device: PushDevice,
  message: ReturnType<typeof messageFor>,
): Promise<boolean> {
  if (!ready(payload) || !isPushServiceUrl(device.endpoint)) return false;
  try {
    await sendNotification(device, JSON.stringify(message), { TTL: 600 });
    return true;
  } catch (error) {
    payload.logger.warn({ err: error }, 'lead-alerts: the confirmation could not be delivered');
    return false;
  }
}

/** Whether the keys are in place on this server. */
export const alertsConfigured = (payload?: Payload): boolean => ready(payload);

/** Ids of everyone who hears about every new lead. */
async function staffIds(payload: Payload): Promise<string[]> {
  const res = await payload.find({
    collection: 'users',
    where: { role: { in: ['admin', 'handler'] } } as never,
    depth: 0,
    limit: 200,
    pagination: false,
    overrideAccess: true,
  });
  return res.docs.map((u) => String(u.id));
}

/**
 * The Leads afterChange hook's work, run AFTER the save has been answered (see the hook):
 * decide who hears about it, then send. Never throws - an alert that fails must not be
 * the reason a lead is lost.
 */
export async function alertLeadChange(
  payload: Payload,
  input: {
    operation: 'create' | 'update';
    doc: LeadLike;
    previousDoc?: LeadLike | null;
    actorId?: string | null;
  },
): Promise<void> {
  try {
    if (!ready(payload)) return;
    const staff = input.operation === 'create' ? await staffIds(payload) : [];
    const who = alertsFor({ ...input, staffIds: staff });
    if (who.size === 0) return;
    const messages = new Map<string, ReturnType<typeof messageFor>>();
    for (const [userId, kind] of who) messages.set(userId, messageFor(kind, input.doc));
    await pushToUsers(payload, messages);
  } catch (error) {
    payload.logger.error({ err: error }, 'lead-alerts: could not send');
  }
}
