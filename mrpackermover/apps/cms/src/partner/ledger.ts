import type { Payload } from 'payload';

/** Append one row to the partner ledger (append-only; see PartnerLedger). Never throws. */
export async function ledger(
  payload: Payload,
  e: {
    partner?: number | string | null;
    event: string;
    lead?: number | string | null;
    allocation?: number | string | null;
    subscription?: number | string | null;
    amount?: number | null;
    note?: string | null;
    by?: { id: number | string; name: string } | null;
  },
): Promise<void> {
  try {
    await payload.create({
      collection: 'partner-ledger',
      data: {
        partner: e.partner != null ? Number(e.partner) : null,
        event: e.event,
        lead: e.lead != null ? Number(e.lead) : null,
        allocation: e.allocation != null ? Number(e.allocation) : null,
        subscription: e.subscription != null ? Number(e.subscription) : null,
        amount: e.amount ?? null,
        note: e.note ? String(e.note).slice(0, 2000) : null,
        by: e.by?.id != null ? Number(e.by.id) : null,
        byName: e.by?.name || (e.by ? null : 'System'),
      } as never,
      overrideAccess: true,
    });
  } catch (error) {
    payload.logger.warn({ err: error, event: e.event }, 'partner-ledger: could not record');
  }
}
