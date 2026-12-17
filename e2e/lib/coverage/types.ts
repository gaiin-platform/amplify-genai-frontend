export type Depth = 'loads' | 'reads' | 'flow';
export const DEPTHS: Depth[] = ['loads', 'reads', 'flow'];

export interface FeatureDef {
  id: string;
  name: string;
  category: string;
  /** Feature flags this feature is behind (the names the app's code and the account's flag list use). */
  flags?: string[];
  /** Sidebar views (their labels). */
  views?: string[];
  /** Settings sections (their ids in the settings modal). */
  settings?: string[];
  /** Backend route groups, "<service>:/<first path segment>", as in services/manifest.json. */
  routes?: string[];
  /** Set for features that are never automated, with the reason. */
  exempt?: string;
  notes?: string;
}

export interface Inventory {
  categories: string[];
  ignoredFlags: Record<string, string>;
  ignoredRoutes: Record<string, string>;
  flagsSeenInAccount: string[];
  features: FeatureDef[];
}

/** A test as `playwright test --list` or the run's result file describes it. */
export interface TestRef {
  title: string;
  file: string;
  tags: string[];
  features: { id: string; depth: Depth | null; raw: string }[];
  outcome?: 'passed' | 'failed' | 'flaky' | 'skipped';
}

/** What the sources say exists. */
export interface Sources {
  flags: string[];
  settings: string[];
  views: string[];
  routeGroups: string[];
}

export type Cell = { tests: number; depth: Depth | null; summary: string };

export interface Row {
  feature: FeatureDef;
  ui: Cell;
  api: Cell;
  /** Backend checks that look at the services behind this feature, by id. */
  services: { ids: string[]; summary: string };
  /** 'not run' when no results were given. */
  last: string;
  /** 'tested' | 'services only' | 'none' | 'not automated'. */
  status: 'tested' | 'services only' | 'none' | 'not automated';
  note: string;
}

export interface CoverageResult {
  rows: Row[];
  problems: string[];
  totals: { features: number; tested: number; servicesOnly: number; none: number; notAutomated: number };
}
