/**
 * Classify existing leads: pickup city, drop city and kind of move (lib/lead-classify.ts).
 * New leads are classified automatically after they are saved; this fills in the ones from
 * before, and any the automatic step missed. A staff correction is never overwritten.
 *
 *   npx tsx src/scripts/classify-leads.ts --dry-run   # show what would change
 *   npx tsx src/scripts/classify-leads.ts             # do it
 */
import fs from 'node:fs';

const envFile = fs.existsSync('.env') ? fs.readFileSync('.env', 'utf8') : '';
for (const rawLine of envFile.split('\n')) {
  const line = rawLine.trim();
  const eq = line.indexOf('=');
  if (!line || line.startsWith('#') || eq < 1) continue;
  const key = line.slice(0, eq).trim();
  if (!/^[A-Z0-9_]+$/.test(key) || process.env[key] !== undefined) continue;
  process.env[key] = line
    .slice(eq + 1)
    .trim()
    .replace(/^["']|["']$/g, '');
}

const dryRun = process.argv.includes('--dry-run');
const { getPayload } = await import('payload');
const { default: config } = await import('../payload.config.js');
const { classify, placeIndex } = await import('../lib/lead-classify.js');
const { classifyLead } = await import('../fields/lead-classification.js');
const payload = await getPayload({ config });
const index = await placeIndex(payload, true);
const name = (id: unknown) => (id == null ? '-' : (index.byId.get(String(id))?.name ?? '?'));

const leads = await payload.find({
  collection: 'leads',
  depth: 0,
  limit: 100000,
  pagination: false,
  overrideAccess: true,
});
let changed = 0;
let skipped = 0;
const kinds: Record<string, number> = {};
let noCity = 0;
for (const lead of leads.docs as unknown as (Record<string, unknown> & { id: number })[]) {
  if (lead.classifiedBy === 'staff') {
    skipped += 1;
    continue;
  }
  const c = classify(lead as never, index);
  kinds[c.moveKind] = (kinds[c.moveKind] ?? 0) + 1;
  if (c.pickupCity == null) noCity += 1;
  if (dryRun) {
    console.info(
      `lead ${lead.id}: ${name(c.pickupCity)} -> ${name(c.dropCity)} : ${c.moveKind}   (${String(lead.pickup ?? '').slice(0, 50)})`,
    );
    continue;
  }
  if ((await classifyLead(payload, lead)) === 'updated') changed += 1;
}
console.info(
  `\n${dryRun ? 'DRY RUN. ' : ''}${leads.docs.length} leads; ${dryRun ? 'would classify' : 'updated'} ${dryRun ? leads.docs.length - skipped : changed}; staff-corrected kept: ${skipped}; no pickup city found: ${noCity}`,
);
console.info('kinds of move:', kinds);
process.exit(0);
