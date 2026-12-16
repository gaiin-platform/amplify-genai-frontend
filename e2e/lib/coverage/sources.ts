/**
 * What actually exists, read from the sources: feature flags used by the app's code, the settings sections,
 * the sidebar views and the backend's route groups. A scanner that silently finds nothing would make every
 * check pass, so each scan reports the problem when it comes back empty (the layout it reads has changed).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Sources } from './types.ts';

const SCAN_DIRS = ['components', 'pages', 'utils', 'hooks', 'services', 'contexts', 'store', 'app'];
const SKIP_DIRS = new Set(['node_modules', '.next', '__tests__', 'e2e', 'tests', 'test', '__mocks__']);
const CODE_FILE = /\.(ts|tsx|js|jsx)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|js|jsx)$/;

function* walk(dir: string): Generator<string> {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) yield* walk(p);
    } else if (CODE_FILE.test(name) && !TEST_FILE.test(name)) yield p;
  }
}

/** Flag names read as `featureFlags.name`, `featureFlags?.name` or `featureFlags['name']`. Comment lines are skipped. */
export function flagsInSource(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) continue;
    for (const m of line.matchAll(/(?<![\w$])featureFlags\??\.([A-Za-z_]\w*)/g)) found.add(m[1]);
    for (const m of line.matchAll(/(?<![\w$])featureFlags\??\.?\[\s*['"]([A-Za-z_]\w*)['"]\s*\]/g)) found.add(m[1]);
  }
  return [...found];
}

export function scanFlags(repoRoot: string): string[] {
  const all = new Set<string>();
  for (const d of SCAN_DIRS) for (const file of walk(join(repoRoot, d))) for (const f of flagsInSource(readFileSync(file, 'utf8'))) all.add(f);
  return [...all].sort();
}

/** Settings section ids: the `{ id: 'x', label: '...', Icon: ... }` entries of the settings modal's navigation. */
export function settingsInSource(text: string): string[] {
  return [...new Set([...text.matchAll(/\{\s*id:\s*'(\w+)',\s*label:\s*'[^']+',\s*Icon:/g)].map((m) => m[1]))];
}

/** Sidebar view labels: the `label: '...'` entries of the `navItems` array. */
export function viewsInSource(text: string): string[] {
  const start = text.indexOf('const navItems');
  if (start < 0) return [];
  const rest = text.slice(start);
  // The array ends at the first line that starts with "  ]" (its closing bracket, with or without a method call).
  const end = rest.search(/\n {2}\]/);
  const body = end > 0 ? rest.slice(0, end) : rest.slice(0, 3000);
  return [...new Set([...body.matchAll(/\blabel:\s*'([^']+)'/g)].map((m) => m[1]))];
}

export function routeGroupsOf(manifest: { routes: { service: string; path: string }[] }): string[] {
  return [...new Set(manifest.routes.map((r) => `${r.service}:/${r.path.replace(/^\/+/, '').split('/')[0]}`))].sort();
}

export interface ScanOutcome {
  sources: Sources;
  problems: string[];
}

export function scanSources(repoRoot: string, manifest: { routes: { service: string; path: string }[] }): ScanOutcome {
  const problems: string[] = [];
  const flags = scanFlags(repoRoot);
  if (flags.length < 10) problems.push(`the flag scan found only ${flags.length} flag(s) under ${repoRoot}; the way the code reads flags has probably changed, so the flag check cannot be trusted`);

  const settingsFile = join(repoRoot, 'components/NewUI/settings/NewSettingsModal.tsx');
  const settings = existsSync(settingsFile) ? settingsInSource(readFileSync(settingsFile, 'utf8')) : [];
  if (settings.length < 5) problems.push(`the settings-section scan found ${settings.length} section(s) in ${settingsFile}; the layout has probably changed`);

  const sidebarFile = join(repoRoot, 'components/NewUI/sidebar/NewSidebar.tsx');
  const views = existsSync(sidebarFile) ? viewsInSource(readFileSync(sidebarFile, 'utf8')) : [];
  if (views.length < 4) problems.push(`the sidebar-view scan found ${views.length} view(s) in ${sidebarFile}; the layout has probably changed`);

  const routeGroups = routeGroupsOf(manifest);
  if (routeGroups.length < 10) problems.push(`the manifest has only ${routeGroups.length} route group(s); regenerate it with npm run gen:manifest`);

  return { sources: { flags, settings, views, routeGroups }, problems };
}
