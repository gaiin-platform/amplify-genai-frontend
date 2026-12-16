import { estimateRun } from './cost.ts';
import { explain } from './correlate.ts';
import type { ReportInput, UiTest } from './types.ts';

/** A tiny document model so the Markdown and HTML reports can never disagree about content. */
type Block =
  | { t: 'h'; level: 1 | 2 | 3; text: string }
  | { t: 'p'; text: string }
  | { t: 'ul'; items: string[] }
  | { t: 'table'; head: string[]; rows: string[][] }
  | { t: 'banner'; level: 'ok' | 'bad' | 'warn'; text: string };

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const usd = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;
const oneLine = (s: string, n = 220) => s.replace(/\s+/g, ' ').slice(0, n);

export function buildDoc(r: ReportInput): Block[] {
  const doc: Block[] = [];
  const ui = r.ui ?? [];
  const by = (o: UiTest['outcome']) => ui.filter((t) => t.outcome === o);
  const failed = by('failed');
  const flaky = by('flaky');
  const skipped = by('skipped');
  const svcFails = (r.services?.results ?? []).filter((x) => x.status === 'FAIL');

  doc.push({ t: 'h', level: 1, text: `Amplify dev verification: ${r.runId}` });
  const verdict = r.abortedReason ? 'bad' : failed.length || svcFails.length || r.artifact?.leakFound ? 'bad' : flaky.length || skipped.length ? 'warn' : 'ok';
  doc.push({
    t: 'banner',
    level: verdict,
    text: r.abortedReason
      ? `ABORTED: ${r.abortedReason}`
      : `${ui.length ? `UI: ${by('passed').length} passed, ${failed.length} failed, ${flaky.length} flaky, ${skipped.length} skipped. ` : 'UI half did not run. '}${r.services ? `Services: ${r.services.results.filter((x) => x.status === 'PASS').length} passed, ${svcFails.length} failed${r.services.meta.partial ? ' (PARTIAL: credentials expired mid-run)' : ''}.` : 'Services half did not run.'}`,
  });
  doc.push({ t: 'p', text: `Started ${r.startedAt}, finished ${r.finishedAt}. Asked for: ${r.flags.length ? r.flags.join(' ') : '(defaults)'}. Target: ${r.target ? `environment "${r.target.name}" (kind ${r.target.kind}, ${r.target.host}), test account ${r.target.account}, ${r.target.readOnly ? 'READ-ONLY (production without the write override)' : 'read and write'}` : 'one environment, as the test account'}.` });
  doc.push({ t: 'p', text: 'A green result proves only what the lists below say was run. See "NOT run" for what it does not prove.' });

  if (r.gate) doc.push({ t: 'banner', level: r.gate.open ? 'ok' : 'bad', text: `Gate: ${r.gate.open ? 'open' : 'CLOSED'}. ${r.gate.reason}` });

  if (r.preflight?.length) {
    doc.push({ t: 'h', level: 2, text: 'Before the run' });
    doc.push({ t: 'ul', items: r.preflight });
  }

  // ---- failures first
  if (failed.length || flaky.length) {
    doc.push({ t: 'h', level: 2, text: 'Needs attention' });
    for (const t of [...failed, ...flaky]) {
      doc.push({ t: 'h', level: 3, text: `${t.outcome === 'failed' ? 'FAILED' : 'FLAKY (passed on retry)'}: ${t.title}` });
      const items = [`File: ${t.file}:${t.line}  Tags: ${t.tags.join(' ') || '(none)'}  Attempts: ${t.attempts}`];
      if (t.error) items.push(`Error: ${oneLine(t.error, 400)}`);
      if (t.whatThePageShowed) items.push(`The page showed: ${oneLine(t.whatThePageShowed, 300)}`);
      if (t.cleanupFailed) items.push(`CLEANUP FAILED (data may remain; run "npm run janitor"): ${oneLine(t.cleanupFailed)}`);
      const why = explain(t, r.services);
      if (why) items.push(`Backend correlation: ${why}`);
      for (const a of t.attachments) items.push(`${a.name}: ${a.path}${a.name === 'trace' ? `   (open with: npx playwright show-trace "${a.path}")` : ''}`);
      doc.push({ t: 'ul', items });
    }
  }

  // ---- UI table
  if (ui.length) {
    doc.push({ t: 'h', level: 2, text: 'UI tests' });
    doc.push({ t: 'table', head: ['Result', 'Test', 'Tags', 'Time', 'Depends on'], rows: ui.map((t) => [t.outcome.toUpperCase(), t.title, t.tags.join(' '), secs(t.durationMs), t.svc.join(', ') || '-']) });
  } else if (r.uiNotRunReason) {
    doc.push({ t: 'h', level: 2, text: 'UI tests' });
    doc.push({ t: 'p', text: `Not run: ${r.uiNotRunReason}` });
  }

  // ---- services table
  doc.push({ t: 'h', level: 2, text: 'Backend services' });
  if (r.services) {
    const m = r.services.meta;
    doc.push({ t: 'p', text: `Tiers run: ${m.tiers.join(', ')}.${m.awsAccount ? ` AWS account ${m.awsAccount} (on the dev allowlist).` : ' No AWS credentials were used.'}${m.partial ? ' PARTIAL: credentials expired mid-run, later checks were skipped.' : ''}` });
    doc.push({ t: 'table', head: ['Result', 'Check', 'Detail'], rows: r.services.results.map((x) => [x.status + (x.critical && x.status === 'FAIL' ? ' (critical)' : ''), x.id, oneLine(x.detail, 160)]) });
    // ---- deploy drift: long sentences, so they get their own untruncated list
    const drift = r.services.results.filter((x) => x.id.startsWith('drift.'));
    if (drift.length) {
      doc.push({ t: 'h', level: 2, text: 'Deploy drift (dev vs the dev branch)' });
      const behind = drift.filter((x) => x.status === 'FAIL').length;
      doc.push({ t: 'p', text: `${behind} of ${drift.length} drift check(s) show something older than the dev branch. Backend and pycommon rows are INFERRED from CloudFormation update times (no stack records which commit it was built from); the frontend row is exact (image digest to ECR sha tag).` });
      doc.push({ t: 'ul', items: drift.filter((x) => x.status !== 'SKIP').map((x) => `${x.status}  ${x.id}: ${x.detail}`) });
    }
  } else doc.push({ t: 'p', text: `Not run: ${r.servicesNotRunReason ?? 'not requested'}` });

  // ---- cost
  doc.push({ t: 'h', level: 2, text: 'Model cost' });
  const est = estimateRun(ui);
  const items: string[] = [];
  if (r.spendBefore && r.spendAfter) {
    items.push(`Measured by the app's own meter (before to after): today ${usd(r.spendAfter.daily - r.spendBefore.daily)}, month-to-date ${usd(r.spendAfter.monthly - r.spendBefore.monthly)}. The meter may lag a few minutes, so a small run can read as zero.`);
  } else if (!ui.length) items.push('No UI tests ran, so no model calls were made by this run.');
  else items.push('Measured spend: not available (the meter could not be read).');
  items.push(`ESTIMATE from character counts at generous per-tier rates (an upper-bound assumption, not a price list): ${usd(est.usd)} across ${est.counted} test(s) that recorded a cost note, out of ${est.costly} costly test(s) that ran.`);
  items.push(`Cap: ${usd(r.spendCapUsd)}.${r.estimatedCeilingUsd !== undefined ? ` Ceiling computed before the run: ${usd(r.estimatedCeilingUsd)}.` : ''}`);
  doc.push({ t: 'ul', items });

  // ---- feature coverage
  if (r.coverage) {
    const c = r.coverage;
    doc.push({ t: 'h', level: 2, text: 'Feature coverage' });
    doc.push({ t: 'p', text: `${c.totals.features} features: ${c.totals.tested} with at least one test, ${c.totals.servicesOnly} checked only by the backend services half, ${c.totals.none} with no check at all, ${c.totals.notAutomated} never automated on purpose. Depth says what a test proves: "loads" the page opens, "reads" it shows real data, "flow" the action is carried out and checked. A services check of "reachability only" proves a route answers 401 to an anonymous caller, nothing more.` });
    if (c.problems.length) {
      doc.push({ t: 'banner', level: 'warn', text: `The coverage table is not trustworthy until these are fixed (npm run coverage -- --check): ${c.problems.length} problem(s)` });
      doc.push({ t: 'ul', items: c.problems.slice(0, 40) });
    }
    doc.push({ t: 'table', head: ['Category', 'Feature', 'UI', 'API', 'Backend checks', 'Last result', 'Note'], rows: c.rows.map((x) => [x.feature.category, `${x.feature.name} (${x.feature.id})`, x.ui.summary, x.api.summary, x.services.summary, x.status === 'not automated' ? 'not automated' : x.status === 'none' ? 'NO CHECK' : x.last, oneLine(x.note, 140)]) });
  }

  // ---- NOT run
  doc.push({ t: 'h', level: 2, text: 'NOT run' });
  const notRun: string[] = [];
  for (const s of skipped) notRun.push(`SKIPPED: ${s.title}. Reason: ${s.skipReason}`);
  for (const d of r.deselected ?? []) notRun.push(`DESELECTED by flags: ${d.title} (${d.tags.join(' ')})`);
  if (r.services) {
    const all = ['edge', 'external', 'infra', 'schedules', 'drift'];
    for (const tier of all.filter((x) => !r.services!.meta.tiers.includes(x))) notRun.push(`SERVICES TIER NOT RUN: ${tier}${['infra', 'schedules', 'drift'].includes(tier) ? ' (needs AWS credentials: source scripts/aws-env.sh --from-clipboard)' : ''}`);
    for (const x of r.services.results.filter((y) => y.status === 'SKIP')) notRun.push(`SERVICE CHECK SKIPPED: ${x.id}. ${oneLine(x.detail, 140)}`);
  } else notRun.push(`SERVICES HALF: ${r.servicesNotRunReason ?? 'not run'}`);
  if (!ui.length) notRun.push(`UI HALF: ${r.uiNotRunReason ?? 'not run'}`);
  doc.push({ t: 'ul', items: notRun.length ? notRun : ['(nothing was skipped or deselected in this run)'] });
  doc.push({ t: 'p', text: 'Areas no test in the suite covers at all:' });
  const gaps = (r.coverage?.rows ?? []).filter((x) => x.status === 'none' || x.status === 'services only').map((x) => `${x.feature.name}: ${x.status === 'none' ? 'no test or backend check names it' : 'only the backend services half looks at it (no UI or API test)'}${x.note ? `. ${oneLine(x.note, 160)}` : ''}`);
  doc.push({ t: 'ul', items: [...gaps, ...r.notCovered.map((n) => `${n.what}: ${n.why}`)] });

  if (r.accountAfter?.length) {
    doc.push({ t: 'h', level: 2, text: 'Account state after the run' });
    doc.push({ t: 'ul', items: r.accountAfter });
  }

  // ---- artifact safety
  doc.push({ t: 'h', level: 2, text: 'Artifact safety' });
  const art: string[] = [];
  art.push(`Scrub: ${r.artifact?.scrub ?? 'not run'}`);
  art.push(`Leak check: ${r.artifact?.leak ?? 'not run'}`);
  doc.push({ t: 'ul', items: art });
  return doc;
}

export function renderMarkdown(r: ReportInput): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  return (
    buildDoc(r)
      .map((b) => {
        switch (b.t) {
          case 'h': return `${'#'.repeat(b.level)} ${b.text}\n`;
          case 'p': return `${b.text}\n`;
          case 'banner': return `> **${b.level === 'ok' ? 'OK' : b.level === 'warn' ? 'ATTENTION' : 'PROBLEM'}**: ${b.text}\n`;
          case 'ul': return b.items.map((i) => `- ${i}`).join('\n') + '\n';
          case 'table': return [`| ${b.head.join(' | ')} |`, `| ${b.head.map(() => '---').join(' | ')} |`, ...b.rows.map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n') + '\n';
        }
      })
      .join('\n')
  );
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderHtml(r: ReportInput): string {
  const body = buildDoc(r)
    .map((b) => {
      switch (b.t) {
        case 'h': return `<h${b.level}>${esc(b.text)}</h${b.level}>`;
        case 'p': return `<p>${esc(b.text)}</p>`;
        case 'banner': return `<div class="banner ${b.level}">${esc(b.text)}</div>`;
        case 'ul': return `<ul>${b.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
        case 'table': return `<table><thead><tr>${b.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${b.rows.map((row) => `<tr class="${/^(FAIL|FAILED)/.test(row[0]) ? 'bad' : /^(FLAKY|WARN|SKIP)/.test(row[0]) ? 'warn' : ''}">${row.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      }
    })
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.runId)}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#1b1b1b}h1{font-size:1.5rem}h2{margin-top:2rem;border-bottom:1px solid #ddd;padding-bottom:.2rem}h3{font-size:1rem;margin-bottom:.2rem}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{border:1px solid #ddd;padding:4px 8px;text-align:left;vertical-align:top}th{background:#f4f4f4}tr.bad td{background:#fdecec}tr.warn td{background:#fff6e0}
.banner{padding:.7rem 1rem;border-radius:6px;margin:1rem 0;font-weight:600}.banner.ok{background:#e6f4ea}.banner.warn{background:#fff6e0}.banner.bad{background:#fdecec}li{margin:.2rem 0}</style></head><body>
${body}
</body></html>`;
}
