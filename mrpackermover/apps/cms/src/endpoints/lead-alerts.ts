import type { Endpoint, PayloadRequest } from 'payload';
import { addDataAndFileToRequest } from 'payload';
import { isRole } from '../access/index.js';
import {
  alertsConfigured,
  deviceKey,
  isPushServiceUrl,
  publicKey,
  pushToDevice,
  type PushDevice,
} from '../lib/lead-alerts.js';
import { json } from './_lib.js';

/**
 * Lead alerts on a device (see lib/lead-alerts.ts for the whole picture):
 *
 *   GET  /api/lead-alerts/key          the public key to subscribe with, or "not set up"
 *   POST /api/lead-alerts/subscribe    save this device for the signed-in person
 *   POST /api/lead-alerts/unsubscribe  forget this device
 *   GET  /api/lead-alerts/sw.js        the service worker that shows the alerts
 *   GET  /api/lead-alerts/manifest.webmanifest
 *                                      lets an iPhone add the admin to its Home Screen,
 *                                      which is the only way Safari allows web push
 *
 * Only people who work leads (admin, handler, sales) can turn alerts on.
 */

const worksLeads = (req: PayloadRequest): boolean => isRole(req, 'admin', 'handler', 'sales');

async function body(req: PayloadRequest): Promise<Record<string, unknown>> {
  await addDataAndFileToRequest(req);
  return (req.data ?? {}) as Record<string, unknown>;
}

function deviceFrom(data: Record<string, unknown>): PushDevice | null {
  const endpoint = typeof data.endpoint === 'string' ? data.endpoint : '';
  const keys = (data.keys ?? {}) as { p256dh?: unknown; auth?: unknown };
  // Only the browsers' push services: a made-up address would make the server call it.
  if (endpoint.length > 1000 || !isPushServiceUrl(endpoint)) return null;
  if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/** Every saved row for this device, whoever it belonged to. */
async function rowsFor(req: PayloadRequest, endpoint: string) {
  const res = await req.payload.find({
    collection: 'payload-preferences',
    where: { key: { equals: deviceKey(endpoint) } } as never,
    depth: 0,
    limit: 50,
    pagination: false,
    overrideAccess: true,
    req,
  });
  return res.docs as { id: string | number }[];
}

const SW = `/* MrMoverPacker lead alerts. Served by /api/lead-alerts/sw.js. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  event.waitUntil(
    self.registration.showNotification(data.title || 'New lead', {
      body: data.body || '',
      icon: '/icon-192.png',
      tag: data.tag || undefined,
      renotify: Boolean(data.tag),
      requireInteraction: true,
      data: { url: data.url || '/admin/collections/leads' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/admin', self.location.origin).href;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of open) {
      if (w.url.includes('/admin')) {
        try { await w.navigate(url); } catch (e) {}
        return w.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
`;

const MANIFEST = {
  name: 'MrMoverPacker admin',
  short_name: 'MrMoverPacker',
  start_url: '/admin',
  scope: '/admin/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#1a73e8',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};

export const leadAlertEndpoints: Endpoint[] = [
  {
    path: '/lead-alerts/key',
    method: 'get',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in first' }, 401);
      return json({
        publicKey: alertsConfigured(req.payload) ? publicKey() : null,
        allowed: worksLeads(req),
      });
    },
  },
  {
    path: '/lead-alerts/subscribe',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in first' }, 401);
      if (!worksLeads(req))
        return json({ error: 'Lead alerts are for people who work leads' }, 403);
      if (!alertsConfigured(req.payload)) {
        return json({ error: 'Lead alerts are not set up on this server yet' }, 501);
      }
      const data = await body(req);
      const device = deviceFrom(data);
      if (!device) return json({ error: 'That does not look like a browser push address' }, 400);

      // One device, one person: a phone that changes hands (someone else signs in on it)
      // follows the person now signed in, so the old owner's leads stop arriving there.
      for (const row of await rowsFor(req, device.endpoint)) {
        await req.payload.delete({
          collection: 'payload-preferences',
          id: row.id,
          overrideAccess: true,
          req,
        });
      }
      // `user` is filled in by the preferences collection from the signed-in person.
      await req.payload.create({
        collection: 'payload-preferences',
        data: { key: deviceKey(device.endpoint), value: device } as never,
        overrideAccess: true,
        req,
      });

      const confirm = data.confirm !== false;
      const delivered = confirm
        ? await pushToDevice(req.payload, device, {
            title: 'Lead alerts are on',
            body: 'New leads will show up here, even with the admin closed.',
            url: '/admin',
            tag: 'lead-alerts-on',
          })
        : true;
      return json({ ok: true, delivered });
    },
  },
  {
    path: '/lead-alerts/unsubscribe',
    method: 'post',
    handler: async (req) => {
      if (!req.user) return json({ error: 'Sign in first' }, 401);
      const data = await body(req);
      const endpoint = typeof data.endpoint === 'string' ? data.endpoint : '';
      if (!endpoint) return json({ error: 'No device given' }, 400);
      for (const row of await rowsFor(req, endpoint)) {
        await req.payload.delete({
          collection: 'payload-preferences',
          id: row.id,
          overrideAccess: true,
          req,
        });
      }
      return json({ ok: true });
    },
  },
  {
    path: '/lead-alerts/sw.js',
    method: 'get',
    handler: async () =>
      new Response(SW, {
        headers: {
          'content-type': 'text/javascript; charset=utf-8',
          // Served under /api but works for the admin pages.
          'service-worker-allowed': '/admin/',
          // Never cached at Cloudflare or in the browser: a fixed worker must reach
          // every phone on its next visit.
          'cache-control': 'no-store',
        },
      }),
  },
  {
    path: '/lead-alerts/manifest.webmanifest',
    method: 'get',
    handler: async () =>
      new Response(JSON.stringify(MANIFEST), {
        headers: {
          'content-type': 'application/manifest+json; charset=utf-8',
          'cache-control': 'no-store',
        },
      }),
  },
];
