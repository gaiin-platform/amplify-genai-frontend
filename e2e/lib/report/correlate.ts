import type { ServiceResult, ServicesRun, UiTest } from './types.ts';

/** The services-half results that speak for a given dependency name, plus the always-relevant critical ones. */
function relevant(svc: string, results: ServiceResult[]): ServiceResult[] {
  return results.filter((r) => r.service === svc || r.id === `edge.api.${svc}` || r.id.startsWith(`edge.api.${svc}.`) || r.id === `infra.stack.${svc}` || r.id.startsWith(`infra.database.${svc}`));
}

/**
 * Say, for a failed or flaky UI test, whether a backend dependency it declared was red. Three honest answers:
 * a dependency is red (name it), the dependencies were checked and are green (so look at the UI/app), or the
 * services half did not look at them. A critical failure anywhere is always mentioned.
 */
export function explain(test: UiTest, services: ServicesRun | undefined): string | undefined {
  if (test.outcome !== 'failed' && test.outcome !== 'flaky') return undefined;
  if (!services) return 'The services half did not run, so no backend explanation is available.';
  const red: string[] = [];
  const green: string[] = [];
  const unseen: string[] = [];
  for (const svc of test.svc) {
    const rs = relevant(svc, services.results).filter((r) => r.status !== 'SKIP');
    if (!rs.length) unseen.push(svc);
    else if (rs.some((r) => r.status === 'FAIL')) red.push(...rs.filter((r) => r.status === 'FAIL').map((r) => `${r.id} (${r.detail})`));
    else green.push(svc);
  }
  const critical = services.results.filter((r) => r.critical && r.status === 'FAIL' && !red.some((x) => x.startsWith(r.id))).map((r) => `${r.id} (${r.detail})`);
  const parts: string[] = [];
  if (red.length) parts.push(`likely caused by a red dependency: ${red.join('; ')}`);
  if (critical.length) parts.push(`a critical service check is also red: ${critical.join('; ')}`);
  if (!red.length && !critical.length) {
    if (green.length) {
      const deep = services.meta.tiers.includes('infra');
      parts.push(
        deep
          ? `the services half found ${green.join(', ')} healthy (routes answer, stacks and Lambdas look fine), so this looks more like a UI or app problem than an outage`
          : `the services half found ${green.join(', ')} reachable, but its credential-free probes only prove a route answers 401 to an anonymous caller. The infra tier (Lambda errors, alarms) did not run, so a backend fault behind them is NOT ruled out`,
      );
    }
    if (unseen.length) parts.push(`the services half did not check: ${unseen.join(', ')}`);
    if (!test.svc.length) parts.push('this test declares no backend dependencies');
  }
  return parts.join('. ') + '.';
}

/** True when this services run contains a critical FAIL (the UI half should not start). */
export function criticalFailures(services: ServicesRun): ServiceResult[] {
  return services.results.filter((r) => r.critical && r.status === 'FAIL');
}
