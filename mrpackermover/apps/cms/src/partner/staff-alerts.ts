import type { Payload } from 'payload';
import { pushToUsers } from '../lib/lead-alerts.js';

/**
 * Tell our team that a partner needs something: a support message, a complaint reply, a
 * payment to check, documents to check, a lead request, a new sign-up.
 *
 * Goes to every admin and lead handler, and to the partner's relationship manager, on the
 * phones and laptops where they switched on "Lead alerts" (the same alerts as new leads;
 * nothing extra to set up). Tapping it opens the record in the CMS. Everything also waits
 * on the Partner desk, so a missed alert is never a missed job.
 *
 * Fire and forget: never throws, never slows the partner's request down.
 */
export function alertStaff(
  payload: Payload,
  partnerId: number | string | null | undefined,
  m: { title: string; body: string; url: string; tag: string },
): void {
  setImmediate(() => {
    void (async () => {
      const staff = (
        await payload.find({
          collection: 'users',
          where: { role: { in: ['admin', 'handler'] } } as never,
          depth: 0,
          limit: 200,
          pagination: false,
          overrideAccess: true,
        })
      ).docs.map((u) => String(u.id));
      const ids = new Set(staff);
      if (partnerId != null) {
        const p = (await payload
          .findByID({ collection: 'partners', id: partnerId, depth: 0, overrideAccess: true })
          .catch(() => null)) as { relationshipManager?: unknown } | null;
        const rm = p?.relationshipManager;
        const rmId = rm && typeof rm === 'object' ? (rm as { id?: unknown }).id : rm;
        if (rmId != null) ids.add(String(rmId));
      }
      const message = {
        title: m.title.slice(0, 120),
        body: m.body.replace(/\s+/g, ' ').trim().slice(0, 180),
        url: m.url,
        tag: m.tag,
      };
      await pushToUsers(payload, new Map([...ids].map((id) => [id, message])));
    })().catch((e) => payload.logger.warn({ err: e }, 'partner staff alert failed'));
  });
}

export const adminUrl = (collection: string, id: number | string): string =>
  `/admin/collections/${collection}/${id}`;
