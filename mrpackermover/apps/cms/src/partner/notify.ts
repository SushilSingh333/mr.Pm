import type { Payload } from 'payload';
import type { NotificationType } from './constants.js';

/**
 * Tell a partner something: saved to their bell list in the app (partner-notifications) AND
 * pushed to every phone they registered.
 *
 * Push goes through Expo's push service (https://exp.host), which is what React Native apps
 * built with Expo use: no keys needed on our side, and it delivers to both Android (FCM) and
 * iPhone (APNs). Set EXPO_ACCESS_TOKEN in the CMS .env if the Expo project enables "enhanced
 * push security". A phone Expo reports as no longer registered is forgotten.
 *
 * Never throws: a failed push must never break the thing that caused it.
 */
export async function notifyPartner(
  payload: Payload,
  partnerId: number | string | null | undefined,
  n: { type: NotificationType; title: string; body?: string; data?: Record<string, unknown> },
): Promise<void> {
  if (partnerId == null) return;
  try {
    const saved = await payload.create({
      collection: 'partner-notifications',
      data: {
        partner: Number(partnerId),
        type: n.type,
        title: n.title.slice(0, 200),
        body: (n.body ?? '').slice(0, 1000),
        data: n.data ?? {},
      } as never,
      overrideAccess: true,
    });
    await pushToPartner(payload, partnerId, {
      ...n,
      data: { ...n.data, type: n.type, notificationId: saved.id },
    });
  } catch (error) {
    payload.logger.warn({ err: error, partner: partnerId }, 'partner-notify: failed');
  }
}

async function pushToPartner(
  payload: Payload,
  partnerId: number | string,
  n: { title: string; body?: string; data?: Record<string, unknown> },
): Promise<void> {
  const devices = (
    await payload.find({
      collection: 'partner-devices',
      where: {
        and: [{ partner: { equals: partnerId } }, { platform: { equals: 'expo' } }],
      } as never,
      depth: 0,
      limit: 20,
      pagination: false,
      overrideAccess: true,
    })
  ).docs as unknown as { id: number; token: string }[];
  // Tests (and local development) switch the real push off.
  if (!devices.length || process.env.PARTNER_PUSH_DISABLED === '1') return;
  const messages = devices.map((d) => ({
    to: d.token,
    title: n.title,
    body: n.body ?? '',
    data: n.data ?? {},
    sound: 'default',
    priority: 'high',
    channelId: 'leads',
  }));
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  };
  if (process.env.EXPO_ACCESS_TOKEN)
    headers.authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  const res = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers,
    body: JSON.stringify(messages),
    signal: AbortSignal.timeout(10000),
  });
  const json = (await res.json().catch(() => null)) as {
    data?: { status: string; message?: string; details?: { error?: string } }[];
    errors?: { code?: string; message?: string }[];
  } | null;
  // A refused push is logged with Expo's reason (e.g. InvalidCredentials: the app's Android
  // push keys are not set up in Expo), so "no alert on the phone" can be traced.
  if (!res.ok || json?.errors?.length) {
    payload.logger.warn(
      { partner: partnerId, status: res.status, errors: json?.errors },
      'partner-push: Expo refused the request',
    );
  }
  const tickets = json?.data ?? [];
  for (let i = 0; i < tickets.length; i += 1) {
    const t = tickets[i];
    if (t?.details?.error === 'DeviceNotRegistered' && devices[i]) {
      await payload
        .delete({ collection: 'partner-devices', id: devices[i]!.id, overrideAccess: true })
        .catch(() => undefined);
    } else if (t?.status === 'error') {
      payload.logger.warn(
        { partner: partnerId, error: t.details?.error, message: t.message },
        'partner-push: not delivered',
      );
    }
  }
}
