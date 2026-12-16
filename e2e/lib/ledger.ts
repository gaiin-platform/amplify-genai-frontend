/**
 * Ledger of what a run creates, written BEFORE the creating action happens so a crash still leaves
 * a record. The janitor (and a human) can use it to find and remove leftovers.
 *
 * Location: <session dir>/runs/<runId>/created.jsonl  (dir 700, file 600, outside the repo).
 * It records names and the matching prefix only, never message content, tokens or credentials.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SESSION_DIR } from './config.ts';
import { hasRunPrefix } from './runId.ts';

export type CreatedKind = 'conversation' | 'folder' | 'assistant' | 'prompt' | 'custom-instruction' | 'file' | 'skill' | 'artifact' | 'api-key' | 'scheduled-task' | 'action-set' | 'other';

export interface LedgerEntry {
  runId: string;
  kind: CreatedKind;
  /**
   * How to recognise it later. For chats the sidebar title is rewritten by the app, so we match the
   * first message instead. Must start with the run prefix.
   */
  matchText: string;
  at: string;
  note?: string;
}

export const runDir = (runId: string, base: string = SESSION_DIR): string => join(base, 'runs', runId);
export const ledgerPath = (runId: string, base: string = SESSION_DIR): string => join(runDir(runId, base), 'created.jsonl');

export function recordCreated(entry: Omit<LedgerEntry, 'at'>, base: string = SESSION_DIR): LedgerEntry {
  if (!hasRunPrefix(entry.matchText)) {
    throw new Error(`Refusing to record "${entry.matchText.slice(0, 40)}": it does not start with the run prefix.`);
  }
  const full: LedgerEntry = { ...entry, at: new Date().toISOString() };
  const dir = runDir(entry.runId, base);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = ledgerPath(entry.runId, base);
  appendFileSync(file, JSON.stringify(full) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return full;
}

export function readLedger(file: string): LedgerEntry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LedgerEntry);
}
