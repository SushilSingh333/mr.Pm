import type { AdminViewServerProps } from 'payload';
import Link from 'next/link';
import { DefaultTemplate } from '@payloadcms/next/templates';
import { Gutter } from '@payloadcms/ui';
import { MIcon } from '../icons/MIcon.js';
import {
  deskTodos,
  demandByCity,
  minimumsToday,
  setupChecklist,
  shortCities,
  givenADay,
  type DemandRow,
  type MinimumRow,
} from '../../partner/desk.js';
import { simulate, type Simulation } from '../../partner/engine.js';
import { marketSettings } from '../../partner/settings.js';

/**
 * The Partner desk (/admin/partner-desk): one page for running the partner side.
 *
 *   1. Waiting for us - every partner job in the order to work it, each opening the
 *      list it counts (same condition, so the number always matches).
 *   2. Where partners want leads - city by city: who has a package there, how many
 *      leads they are owed and need a day, how many they asked for, and what we actually
 *      kept and gave in the last 7 days. The lever is "Leads we keep".
 *   3. What our sharing settings do - the last 7 days replayed with today's settings.
 *
 * Admins and lead handlers only (the same people who work partners).
 */
export async function PartnerDesk({
  initPageResult,
  params,
  searchParams,
}: AdminViewServerProps): Promise<React.JSX.Element> {
  const { req, permissions, visibleEntities, locale } = initPageResult;
  const { payload } = req;
  const role = (req.user as { role?: string } | null)?.role ?? '';

  const template = (children: React.ReactNode): React.JSX.Element => (
    <DefaultTemplate
      i18n={req.i18n}
      locale={locale}
      params={params}
      payload={payload}
      permissions={permissions}
      searchParams={searchParams}
      user={req.user ?? undefined}
      visibleEntities={visibleEntities}
      viewType="partner-desk"
    >
      <Gutter>
        <style>{CSS}</style>
        {children}
      </Gutter>
    </DefaultTemplate>
  );

  if (role !== 'admin' && role !== 'handler') {
    return template(<p className="pd-empty">The Partner desk is for admins and lead handlers.</p>);
  }

  const [todos, demand, sim, settings, minimums, setup] = await Promise.all([
    deskTodos(payload),
    demandByCity(payload),
    simulate(payload, 7).catch(() => null),
    marketSettings(payload, true).catch(() => null),
    minimumsToday(payload),
    setupChecklist(payload),
  ]);
  const waiting = todos.reduce((n, t) => n + t.count, 0);

  return template(
    <div className="pd">
      <header className="pd-head">
        <h1>Partner desk</h1>
        <p>What partners are waiting on, and where they want leads.</p>
        {/* The two things staff do by hand: sell a package on the phone, give a lead. */}
        <div className="pd-actions">
          <Link
            href="/admin/collections/partner-subscriptions/create"
            prefetch={false}
            className="pd-btn is-outline"
          >
            <MIcon name="sell" size={18} />
            Sell a package
          </Link>
          <Link
            href="/admin/collections/lead-allocations/create"
            prefetch={false}
            className="pd-btn is-outline"
          >
            <MIcon name="inbox" size={18} />
            Give a lead
          </Link>
        </div>
      </header>

      {setup.some((x) => !x.done) && (
        <section className="pd-card pd-setup" aria-labelledby="pd-setup">
          <h2 id="pd-setup">
            Set up the partner app
            <span className="pd-total">
              {setup.filter((x) => x.done).length} of {setup.length}
            </span>
          </h2>
          <p className="pd-sub">
            {setup.some((x) => x.required && !x.done)
              ? 'Partners cannot buy a package in the app until the required items are done. Until then, sell one by hand: Sell a package, above.'
              : 'Partners can buy. These make the app complete.'}
          </p>
          <ul className="pd-todos">
            {setup.map((x) => (
              <li key={x.key}>
                <Link
                  href={x.href}
                  prefetch={false}
                  className={`pd-todo${x.done ? ' is-done' : ' is-due'}`}
                >
                  <MIcon name={x.done ? 'check' : 'tune'} size={22} className="pd-todo-ico" />
                  <span className="pd-todo-text">
                    <span className="pd-todo-label">
                      {x.label}
                      {!x.done && x.required && <span className="pd-chip is-warn">Required</span>}
                    </span>
                    <span className="pd-todo-hint">{x.hint}</span>
                  </span>
                  <span className="pd-todo-n">{x.done ? 'Done' : 'Set up'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="pd-card" aria-labelledby="pd-todo">
        <h2 id="pd-todo">
          Waiting for us
          {waiting > 0 && <span className="pd-total">{waiting}</span>}
        </h2>
        {waiting === 0 && <p className="pd-clear">All clear. Nothing is waiting.</p>}
        <ul className="pd-todos">
          {todos.map((t) => (
            <li key={t.key}>
              <Link href={t.href} prefetch={false} className={`pd-todo${t.count ? ' is-due' : ''}`}>
                <MIcon name={t.icon} size={22} className="pd-todo-ico" />
                <span className="pd-todo-text">
                  <span className="pd-todo-label">{t.label}</span>
                  <span className="pd-todo-hint">{t.hint}</span>
                </span>
                <span className="pd-todo-n">{t.count}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {minimums.length > 0 && (
        <section className="pd-card" aria-labelledby="pd-min">
          <h2 id="pd-min">Today’s lead minimums</h2>
          <p className="pd-sub">
            Packages that promise a number of leads a day, and today so far. Behind? Give a lead by
            hand in{' '}
            <Link href="/admin/collections/lead-allocations/create" prefetch={false}>
              Leads given to partners
            </Link>
            , or let them have leads we keep (Partner marketplace → Selling).
          </p>
          <MinimumsTable rows={minimums} />
        </section>
      )}

      <section className="pd-card" aria-labelledby="pd-demand">
        <h2 id="pd-demand">Where partners want leads</h2>
        <p className="pd-sub">
          Cities at the top need the most leads a day. To send a city’s partners more, keep fewer of
          its leads in{' '}
          <Link href="/admin/globals/partner-marketplace" prefetch={false}>
            Partner marketplace → Selling
          </Link>
          .
        </p>
        <DemandTable rows={demand} />
      </section>

      <section className="pd-card" aria-labelledby="pd-sim">
        <h2 id="pd-sim">What our sharing settings do</h2>
        {sim ? (
          <SimulationView sim={sim} enabled={Boolean(settings?.enabled)} />
        ) : (
          <p className="pd-sub">Could not work this out just now.</p>
        )}
        <Link href="/admin/globals/partner-marketplace" prefetch={false} className="pd-btn">
          <MIcon name="tune" size={18} />
          Change what we keep
        </Link>
      </section>
    </div>,
  );
}

function MinimumsTable({ rows }: { rows: MinimumRow[] }): React.JSX.Element {
  return (
    <div className="pd-table-wrap">
      <table className="pd-table">
        <thead>
          <tr>
            <th scope="col">Partner</th>
            <th scope="col">Package</th>
            <th scope="col" title="Leads given today from this package">
              Today
            </th>
            <th scope="col" title="The package's minimum a day (or the leads left, if fewer)">
              Minimum
            </th>
            <th scope="col" title="Leads left in the package">
              Left
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.subscriptionId}>
              <th scope="row">
                <Link href={`/admin/collections/partners/${r.partnerId}`} prefetch={false}>
                  {r.partner}
                </Link>
                {r.paused ? (
                  <span className="pd-chip">Paused by staff</span>
                ) : r.behind ? (
                  <span className="pd-chip is-warn">Behind</span>
                ) : (
                  <span className="pd-chip is-ok">On track</span>
                )}
              </th>
              <td>
                <Link
                  href={`/admin/collections/partner-subscriptions/${r.subscriptionId}`}
                  prefetch={false}
                >
                  {r.packageName}
                </Link>
              </td>
              <td className={r.behind ? 'is-miss' : ''}>{r.today}</td>
              <td>{r.minimum}</td>
              <td>{r.left}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DemandTable({ rows }: { rows: DemandRow[] }): React.JSX.Element {
  if (!rows.length) {
    return (
      <p className="pd-empty">
        No partner has a package or has asked for leads yet. Cities appear here as soon as one does.
      </p>
    );
  }
  return (
    <div className="pd-table-wrap">
      <table className="pd-table">
        <thead>
          <tr>
            <th scope="col">City</th>
            <th scope="col" title="Partners with a running package for this city">
              Partners
            </th>
            <th scope="col" title="Leads still owed on their packages">
              Leads owed
            </th>
            <th scope="col" title="Leads a day their packages need to be used up on time">
              Needed a day
            </th>
            <th scope="col" title="Average a day over the last 7 days">
              Given a day
            </th>
            <th scope="col" title="Last 7 days: leads that stayed with our team only">
              Kept by us
            </th>
            <th scope="col" title="Last 7 days: meant for partners, but none had a package">
              No partner
            </th>
            <th scope="col" title="Partners who asked for leads here (last 30 days)">
              Asked for
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const perDayGiven = givenADay(r);
            const short = shortCities([r]).length > 0;
            const unserved = r.asking > 0 && r.partners === 0;
            return (
              <tr key={r.cityId}>
                <th scope="row">
                  {r.city}
                  {short && <span className="pd-chip is-warn">Short</span>}
                  {unserved && <span className="pd-chip">Asked, no package</span>}
                </th>
                <td>{r.partners || '–'}</td>
                <td>{r.owed || '–'}</td>
                <td>{r.perDay || '–'}</td>
                <td>{perDayGiven || '–'}</td>
                <td>{r.kept7 || '–'}</td>
                <td className={r.missed7 ? 'is-miss' : ''}>{r.missed7 || '–'}</td>
                <td>
                  {r.asking
                    ? `${r.asking} partner${r.asking === 1 ? '' : 's'}${r.askedPerWeek ? ` · ${r.askedPerWeek}/week` : ''}`
                    : '–'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="pd-note">
        “Short” = partners there are getting fewer leads a day than their packages need. A package
        for two cities counts in both.
      </p>
    </div>
  );
}

function SimulationView({
  sim,
  enabled,
}: {
  sim: Simulation;
  enabled: boolean;
}): React.JSX.Element {
  if (!sim.leads) return <p className="pd-sub">No leads in the last 7 days.</p>;
  return (
    <div className="pd-sim">
      {!enabled && (
        <p className="pd-off">
          <MIcon name="lock" size={18} />
          Giving leads to partners is switched off. This is what would happen if you switched it on.
        </p>
      )}
      <p className="pd-sim-lead">
        Of the last 7 days’ <strong>{sim.leads}</strong> leads, <strong>{sim.kept}</strong>{' '}
        {sim.kept === 1 ? 'stays' : 'stay'} with our team only and <strong>{sim.toPartners}</strong>{' '}
        also {sim.toPartners === 1 ? 'goes' : 'go'} to partners.
      </p>
      <ul className="pd-sim-list">
        {sim.noPartner > 0 && (
          <li>
            {sim.noPartner} of those for partners find no partner with a package for that city and
            kind of move.
          </li>
        )}
        {sim.lostLater > 0 && (
          <li>
            {sim.lostLater} kept {sim.lostLater === 1 ? 'lead was' : 'leads were'} later marked
            Lost, so {sim.lostLater === 1 ? 'it goes' : 'they go'} to partners then.
          </li>
        )}
        {sim.notForPartners > 0 && (
          <li>
            {sim.notForPartners} can never go to partners:{' '}
            {sim.reasons
              .slice(0, 4)
              .map((r) => `${r.reason.replace(/\.$/, '')} (${r.n})`)
              .join('; ')}
            .
          </li>
        )}
      </ul>
      {sim.keptBy.length > 0 && (
        <div className="pd-kept">
          <h3>Kept, by rule</h3>
          <ul>
            {sim.keptBy.map((k) => (
              <li key={k.label}>
                <span>{k.label}</span>
                <span className="pd-kept-n">{k.n}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const CSS = `
.pd { max-width: 1080px; padding: 8px 0 48px; font-family: var(--mpm-font); color: var(--mpm-ink); }
.pd-head h1 { font-family: var(--mpm-font-display); font-size: 28px; font-weight: 400; margin: 8px 0 4px; }
.pd-head p { margin: 0 0 20px; color: var(--mpm-ink-2); font-size: 14px; }
.pd-card { background: var(--mpm-paper); border: 1px solid var(--mpm-line); border-radius: 16px;
  padding: 20px 24px; margin-bottom: 16px; }
.pd-card h2 { display: flex; align-items: center; gap: 10px; margin: 0 0 6px;
  font-family: var(--mpm-font-display); font-size: 18px; font-weight: 500; }
.pd-total { min-width: 24px; height: 24px; padding: 0 8px; border-radius: var(--mpm-pill);
  background: var(--mpm-sel); color: var(--mpm-on-sel); font-size: 13px; font-weight: 700;
  display: inline-flex; align-items: center; justify-content: center; }
.pd-sub, .pd-note, .pd-clear, .pd-empty { color: var(--mpm-ink-2); font-size: 14px; margin: 0 0 12px; line-height: 1.5; }
.pd-note { font-size: 12px; margin: 10px 0 0; color: var(--mpm-ink-3); }
.pd-sub a, .pd-note a { color: var(--mpm-v-500); }

.pd-todos { list-style: none; margin: 4px -12px 0; padding: 0; }
.pd-todo { display: flex; align-items: center; gap: 16px; padding: 10px 12px; border-radius: 12px;
  text-decoration: none; color: var(--mpm-ink-3); transition: background .12s; }
.pd-todo:hover { background: var(--mpm-hover); }
.pd-todo:focus-visible { outline: 2px solid var(--mpm-v-400); outline-offset: -2px; }
.pd-todo-ico { flex: none; }
.pd-todo-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pd-todo-label { font-size: 14px; }
.pd-todo-hint { font-size: 12px; }
.pd-todo-n { flex: none; font-size: 14px; font-variant-numeric: tabular-nums; }
.pd-todo.is-due { color: var(--mpm-ink-2); }
.pd-todo.is-due .pd-todo-label, .pd-todo.is-due .pd-todo-n { color: var(--mpm-ink); font-weight: 700; }
.pd-todo.is-due .pd-todo-ico { color: var(--mpm-v-500); }

.pd-table-wrap { overflow-x: auto; margin: 0 -4px; }
.pd-table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
.pd-table th, .pd-table td { padding: 10px 12px; text-align: right; border-bottom: 1px solid var(--mpm-line); white-space: nowrap; }
.pd-table thead th { font-size: 12px; font-weight: 500; color: var(--mpm-ink-2); }
.pd-table th[scope="row"], .pd-table thead th:first-child { text-align: left; font-weight: 500; }
.pd-table td.is-miss { color: var(--mpm-danger-ink); font-weight: 500; }
.pd-chip { display: inline-block; margin-left: 8px; padding: 1px 8px; border-radius: var(--mpm-pill);
  font-size: 11px; font-weight: 500; background: var(--mpm-tint); color: var(--mpm-ink-2); vertical-align: 1px; }
.pd-todo.is-done { color: var(--mpm-ink-3); }
.pd-todo.is-done .pd-todo-ico { color: var(--mpm-ok); }
.pd-table a { color: inherit; text-decoration: none; }
.pd-table a:hover { text-decoration: underline; }
.pd-chip.is-ok { background: color-mix(in srgb, var(--mpm-ok) 14%, transparent); color: var(--mpm-ok-ink); }
.pd-chip.is-warn { background: color-mix(in srgb, var(--mpm-warn) 16%, transparent); color: var(--mpm-warn-ink); }

.pd-off { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 12px;
  background: var(--mpm-tint); color: var(--mpm-ink-2); font-size: 13px; margin: 0 0 12px; }
.pd-sim-lead { font-size: 16px; margin: 0 0 8px; line-height: 1.5; }
.pd-sim-list { margin: 0 0 12px; padding-left: 20px; color: var(--mpm-ink-2); font-size: 14px; line-height: 1.6; }
.pd-kept h3 { font-size: 13px; font-weight: 500; color: var(--mpm-ink-2); margin: 8px 0 4px; }
.pd-kept ul { list-style: none; margin: 0 0 12px; padding: 0; max-width: 560px; }
.pd-kept li { display: flex; justify-content: space-between; gap: 16px; padding: 6px 0;
  border-bottom: 1px solid var(--mpm-line); font-size: 14px; }
.pd-kept-n { font-variant-numeric: tabular-nums; font-weight: 500; }
.pd-btn { display: inline-flex; align-items: center; gap: 8px; height: 40px; padding: 0 20px;
  border-radius: var(--mpm-pill); background: var(--mpm-v-500); color: #fff; text-decoration: none;
  font-family: var(--mpm-font-display); font-size: 14px; font-weight: 500; margin-top: 4px; }
.pd-btn:hover { box-shadow: 0 1px 2px var(--mpm-shadow), 0 1px 3px 1px var(--mpm-shadow); }
html[data-theme="dark"] .pd-btn { color: #062E6F; }
.pd-btn:focus-visible { outline: 2px solid var(--mpm-v-400); outline-offset: 2px; }
.pd-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: -8px 0 20px; }
.pd-btn.is-outline { background: transparent; color: var(--mpm-v-500); border: 1px solid var(--mpm-line);
  margin-top: 0; padding: 0 20px 0 16px; }
.pd-btn.is-outline:hover { background: var(--mpm-hover); box-shadow: none; }
html[data-theme="dark"] .pd-btn.is-outline { color: var(--mpm-v-400); }

@media (max-width: 640px) {
  .pd-card { padding: 16px; border-radius: 12px; }
  .pd-todo-hint { display: none; }
}
`;
