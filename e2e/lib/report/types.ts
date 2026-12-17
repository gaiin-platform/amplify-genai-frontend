export type Outcome = 'passed' | 'failed' | 'flaky' | 'skipped';

export interface CostNote {
  model?: string;
  tier?: 'cheap' | 'mid' | 'expensive';
  effort?: string | null;
  promptChars: number;
  responseChars: number;
}

export interface UiTest {
  title: string;
  file: string;
  line: number;
  tags: string[];
  /** Backend services this test depends on (from its `svc` annotations), e.g. "lambda", "chat-billing". */
  svc: string[];
  /** Features this test says it covers (from its `feature` annotations, "id@depth"). */
  features: { id: string; depth: 'loads' | 'reads' | 'flow' | null; raw: string }[];
  outcome: Outcome;
  attempts: number;
  durationMs: number;
  skipReason?: string;
  error?: string;
  cost?: CostNote;
  cleanupFailed?: string;
  whatThePageShowed?: string;
  /** Trace/screenshot paths, relative to the run directory when possible. */
  attachments: { name: string; path: string }[];
}

export type ServiceStatus = 'PASS' | 'FAIL' | 'WARN' | 'SKIP';
export interface ServiceResult {
  id: string;
  status: ServiceStatus;
  detail: string;
  service?: string;
  tier?: string;
  critical?: boolean;
}

export interface ServicesRun {
  meta: { tiers: string[]; partial: boolean; awsAccount?: string | null; durationSec?: number; counts?: Record<string, number> };
  results: ServiceResult[];
}

export interface NotRunItem {
  what: string;
  why: string;
}

export interface Spend {
  daily: number;
  monthly: number;
}

export interface ReportInput {
  runId: string;
  startedAt: string;
  /** The environment this run targeted and what it was allowed to do. */
  target?: { name: string; kind: string; host: string; readOnly: boolean; account: string };
  finishedAt: string;
  /** The command line the user gave (flags only), so the report says what was asked for. */
  flags: string[];
  ui?: UiTest[];
  /** Why the UI half did not run, when it did not. */
  uiNotRunReason?: string;
  services?: ServicesRun;
  servicesNotRunReason?: string;
  /** What was selected to run but not executed because of --grep-invert etc. */
  deselected?: { title: string; tags: string[] }[];
  spendBefore?: Spend;
  spendAfter?: Spend;
  spendCapUsd: number;
  /** The feature coverage table, when it could be computed. */
  coverage?: import('../coverage/types.ts').CoverageResult;
  estimatedCeilingUsd?: number;
  /** Set when the run was stopped on purpose (cap exceeded, gate closed). */
  abortedReason?: string;
  gate?: { open: boolean; reason: string };
  artifact?: { scrub?: string; leak?: string; leakFound?: boolean };
  /** What the pre-run checks found and did (credentials, session, leftovers cleaned before the run). */
  preflight?: string[];
  /** What the account looked like after the run (leftovers, cleanup). */
  accountAfter?: string[];
  /** Areas nothing covers, with why. */
  notCovered: NotRunItem[];
}
