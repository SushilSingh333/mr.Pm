'use client';
import { useCallback, useEffect, useState } from 'react';
import { MIcon } from '../icons/MIcon.js';

/**
 * "Lead alerts", the last row of the sidebar's lead section: one tap turns push alerts on
 * or off for THIS phone or laptop. Each device is its own switch - a salesperson turns it
 * on once on their phone and once on their laptop, and both buzz when a lead reaches them.
 * Who is told about what lives on the server (lib/lead-alerts.ts).
 *
 * The row is drawn like the other sidebar rows and only says On or Off. The cases that
 * need words - an iPhone that has not added the admin to its Home Screen, a browser
 * where notifications were blocked - explain themselves when tapped.
 *
 * Every time the admin opens on a device that already has alerts on, the device is saved
 * again for whoever is signed in. That is what makes a shared office laptop follow the
 * person now using it, and it heals a subscription the browser quietly renewed.
 */

type State =
  | 'checking'
  | 'hidden'
  | 'unsupported'
  | 'ios-install'
  | 'not-set-up'
  | 'blocked'
  | 'off'
  | 'on'
  | 'working';

const SW_URL = '/api/lead-alerts/sw.js';
const SW_SCOPE = '/admin/';

function base64UrlToBytes(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const isIos = (): boolean =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const isInstalled = (): boolean =>
  window.matchMedia?.('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true;

/** The Home Screen manifest, for iPhones: Safari only allows push to an installed app. */
function linkManifest(): void {
  if (!document.querySelector('link[rel="manifest"]')) {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = '/api/lead-alerts/manifest.webmanifest';
    document.head.appendChild(link);
  }
  if (!document.querySelector('link[rel="apple-touch-icon"]')) {
    const icon = document.createElement('link');
    icon.rel = 'apple-touch-icon';
    icon.href = '/apple-touch-icon.png';
    document.head.appendChild(icon);
  }
}

async function post(path: string, data: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export function LeadAlerts(): React.JSX.Element | null {
  const [state, setState] = useState<State>('checking');
  const [key, setKey] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const set = (s: State) => !cancelled && setState(s);
    (async () => {
      linkManifest();
      const supported =
        'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
      if (!supported) return set(isIos() && !isInstalled() ? 'ios-install' : 'unsupported');

      const res = await fetch('/api/lead-alerts/key', { credentials: 'include' }).catch(() => null);
      const info = (await res?.json().catch(() => null)) as {
        publicKey?: string | null;
        allowed?: boolean;
      } | null;
      if (!info?.allowed) return set('hidden');
      if (!info.publicKey) return set('not-set-up');
      if (!cancelled) setKey(info.publicKey);
      if (Notification.permission === 'denied') return set('blocked');

      const reg = await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE });
      const sub = await reg.pushManager.getSubscription();
      if (sub && Notification.permission === 'granted') {
        await post('/api/lead-alerts/subscribe', { ...sub.toJSON(), confirm: false }).catch(
          () => null,
        );
        return set('on');
      }
      set('off');
    })().catch(() => set('unsupported'));
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = useCallback(async () => {
    if (state === 'ios-install') {
      window.alert(
        'On iPhone, alerts work from the Home Screen app:\n\n' +
          '1. In Safari, tap Share, then "Add to Home Screen".\n' +
          '2. Open MrMoverPacker from the new icon and sign in.\n' +
          '3. Tap "Lead alerts" there to turn them on.',
      );
      return;
    }
    if (state === 'blocked') {
      window.alert(
        'Notifications are blocked for this site in your browser settings. ' +
          'Allow them for this site there, then tap "Lead alerts" again.',
      );
      return;
    }
    if (state === 'unsupported') {
      window.alert('This browser cannot show lead alerts. Chrome, Edge, Firefox or Safari can.');
      return;
    }
    if (state === 'not-set-up') {
      window.alert('Lead alerts are not set up on this server yet. Ask your admin.');
      return;
    }
    if (!key || (state !== 'on' && state !== 'off')) return;

    const was = state;
    setState('working');
    try {
      const reg = await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE });
      if (was === 'on') {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          await post('/api/lead-alerts/unsubscribe', { endpoint: sub.endpoint });
          await sub.unsubscribe();
        }
        setState('off');
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'blocked' : 'off');
        return;
      }
      await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToBytes(key) as BufferSource,
        }));
      const res = await post('/api/lead-alerts/subscribe', sub.toJSON());
      if (!res.ok) throw new Error(`subscribe ${res.status}`);
      setState('on');
    } catch {
      setState(was);
      window.alert('Lead alerts could not be turned on just now. Please try again.');
    }
  }, [key, state]);

  if (state === 'hidden' || state === 'checking') return null;

  const on = state === 'on';
  const label =
    state === 'working'
      ? '…'
      : on
        ? 'On'
        : state === 'blocked'
          ? 'Blocked'
          : state === 'off'
            ? 'Off'
            : 'Set up';
  const title = on
    ? 'Alerts for new leads are on for this device. Tap to turn them off.'
    : state === 'off'
      ? 'Get an alert on this device when a lead reaches you'
      : state === 'ios-install'
        ? 'On iPhone, add the admin to your Home Screen first - tap for how'
        : 'Tap for details';

  return (
    <button
      type="button"
      className={`mpm-nav__row mpm-nav__alerts${on ? ' is-strong' : ''}`}
      data-nav="lead-alerts"
      aria-pressed={on}
      title={title}
      onClick={toggle}
      disabled={state === 'working'}
    >
      <MIcon
        name={on ? 'notifications_active' : 'notifications'}
        size={20}
        className="mpm-nav__row-ico"
      />
      <span className="mpm-nav__row-label">Lead alerts</span>
      <span className="mpm-nav__row-n">{label}</span>
    </button>
  );
}
