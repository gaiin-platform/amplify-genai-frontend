/**
 * The janitor: find and delete test data that a crashed or interrupted run left behind.
 *
 * It only ever acts on a conversation whose FIRST message starts with the exact run prefix
 * `e2e-<yyyymmdd>-<4 hex>-`. Everything else is left alone and only counted. It is a dry run unless
 * `apply` is set, refuses to delete more than `max` items without `force`, and verifies the app's
 * own confirmation dialog names the conversation before it confirms.
 */
import type { Page } from '@playwright/test';
import { deleteAssistant, listAssistantNames, openMyAssistants } from './ui/assistants.ts';
import { deleteSkill, listSkillNames, openSkills } from './ui/skills.ts';
import { deleteScheduledTask, listTaskNames, openScheduled } from './ui/scheduled.ts';
import { deleteActionSet, listActionSetNames, openActionSets } from './ui/scheduledActionSets.ts';
import { deleteFile, listFileNames, openFiles, searchFiles } from './ui/library.ts';
import { closeSettings, deleteInstructionsWhere, listInstructionNames, openCustomInstructions } from './ui/customInstructions.ts';
import { deleteVerifiedRow, scanConversations, startsWithRunPrefix, tagConversationRows, type Found } from './ui/conversations.ts';

export interface JanitorOptions {
  apply: boolean;
  /** Refuse to delete more than this many without `force`. */
  max: number;
  force: boolean;
  /** Only act on this run's data (prefix `<runId>-`). Default: any run's. */
  runId?: string;
  /** Which kinds of data to clean. Default: all. */
  kinds?: JanitorKind[];
  log?: (line: string) => void;
}

export type JanitorKind = 'conversations' | 'instructions' | 'assistants' | 'files' | 'skills' | 'scheduled' | 'actionsets';
export const ALL_KINDS: JanitorKind[] = ['conversations', 'instructions', 'assistants', 'files', 'skills', 'scheduled', 'actionsets'];

export interface JanitorReport {
  scanned: number;
  unreadable: number;
  leftAlone: number;
  leftovers: Found[];
  deleted: number;
  skipped?: number;
  refused?: string;
  /** Custom instructions (saved to the account; the active one is added to every chat). Names only. */
  instructions: { found: string[]; deleted: number; refused?: string };
  /** Assistants this suite created (name starts with a run prefix). Others are only counted. */
  assistants: { found: string[]; deleted: number; leftAlone: number; refused?: string };
  /** Library files this suite uploaded (name starts with a run prefix). Others are only counted. */
  files: { found: string[]; deleted: number; leftAlone: number; refused?: string };
  /** Skills this suite created (name starts with a run prefix). Others are only counted. */
  skills: { found: string[]; deleted: number; leftAlone: number; refused?: string };
  /** Scheduled tasks this suite created (name starts with a run prefix). Others are only counted. Never run, never edited. */
  scheduled: { found: string[]; deleted: number; leftAlone: number; refused?: string };
  /** Action sets this suite created for scheduled tasks (name starts with a run prefix). Others are only counted. */
  actionSets: { found: string[]; deleted: number; leftAlone: number; refused?: string };
}

/** Everything the janitor found that should not be there, across kinds. */
export const leftoverCount = (r: JanitorReport): number => r.leftovers.length + r.instructions.found.length + r.assistants.found.length + r.files.found.length + r.skills.found.length + r.scheduled.found.length + r.actionSets.found.length;

const short = (s: string) => s.replace(/\s+/g, ' ').slice(0, 70);

export async function runJanitor(page: Page, opts: JanitorOptions): Promise<JanitorReport> {
  const kinds = opts.kinds ?? ALL_KINDS;
  const log = opts.log ?? (() => {});
  const wanted = (msg: string) => startsWithRunPrefix(msg) && (!opts.runId || msg.trim().startsWith(`${opts.runId}-`));
  const report: JanitorReport = { scanned: 0, unreadable: 0, leftAlone: 0, leftovers: [], deleted: 0, instructions: { found: [], deleted: 0 }, assistants: { found: [], deleted: 0, leftAlone: 0 }, files: { found: [], deleted: 0, leftAlone: 0 }, skills: { found: [], deleted: 0, leftAlone: 0 }, scheduled: { found: [], deleted: 0, leftAlone: 0 }, actionSets: { found: [], deleted: 0, leftAlone: 0 } };
  if (kinds.includes('conversations')) await cleanConversations(page, opts, wanted, report, log);
  if (kinds.includes('instructions')) await cleanInstructions(page, opts, wanted, report, log);
  // Scheduled tasks go before assistants: a task points at an assistant, so the task is removed first.
  if (kinds.includes('scheduled')) await cleanScheduled(page, opts, wanted, report, log);
  // Action sets go after the tasks that use them.
  if (kinds.includes('actionsets')) await cleanActionSets(page, opts, wanted, report, log);
  if (kinds.includes('assistants')) await cleanAssistants(page, opts, wanted, report, log);
  if (kinds.includes('files')) await cleanFiles(page, opts, wanted, report, log);
  if (kinds.includes('skills')) await cleanSkills(page, opts, wanted, report, log);
  return report;
}

async function cleanInstructions(page: Page, opts: JanitorOptions, wanted: (s: string) => boolean, report: JanitorReport, log: (l: string) => void): Promise<void> {
  await openCustomInstructions(page);
  try {
    const names = await listInstructionNames(page);
    const found = names.filter(wanted);
    report.instructions.found = found;
    log(`scanned ${names.length} custom instruction(s): ${found.length} test leftover(s), ${names.length - found.length} left alone`);
    for (const n of found) log(`  leftover instruction: "${short(n)}"`);
    if (!opts.apply || found.length === 0) return;
    if (found.length > opts.max && !opts.force) {
      report.instructions.refused = `refusing to delete ${found.length} custom instructions (limit ${opts.max}); re-run with --force if that is really intended`;
      return;
    }
    // deleteInstructionsWhere confirms each delete only when the app's dialog names exactly the instruction it matched.
    const removed = await deleteInstructionsWhere(page, wanted);
    report.instructions.deleted = removed.length;
    for (const n of removed) log(`  deleted instruction "${short(n)}"`);
  } finally {
    await closeSettings(page);
  }
}

async function cleanConversations(page: Page, opts: JanitorOptions, wanted: (s: string) => boolean, report: JanitorReport, log: (l: string) => void): Promise<void> {
  const { found, scanned, unreadable } = await scanConversations(page, wanted);
  Object.assign(report, { scanned, unreadable, leftAlone: scanned - unreadable - found.length, leftovers: found });
  log(`scanned ${scanned} conversation(s): ${found.length} test leftover(s), ${report.leftAlone} left alone, ${unreadable} unreadable`);
  for (const f of found) log(`  leftover: "${f.title}"  <-  ${short(f.firstMessage)}`);

  if (!opts.apply || found.length === 0) return;
  if (found.length > opts.max && !opts.force) {
    report.refused = `refusing to delete ${found.length} conversations (limit ${opts.max}); re-run with --force if that is really intended`;
    return;
  }

  // Delete from the highest row down: removing row i never renumbers the rows above it, so one scan is enough.
  // Every row is re-read and re-verified immediately before it is deleted: if the sidebar shifted since the
  // scan, or the text is not what we expect, skip it. Deleting the wrong chat is far worse than leaving one.
  for (const target of [...found].sort((x, y) => y.index - x.index)) {
    await tagConversationRows(page);
    const res = await deleteVerifiedRow(page, target.index, wanted);
    if (!res.deleted) {
      log(`  skipped "${target.title}": ${res.reason}`);
      report.skipped = (report.skipped ?? 0) + 1;
      continue;
    }
    report.deleted++;
    log(`  deleted "${res.title}"`);
  }
}

/**
 * Assistants are matched by NAME: a test names its assistant with the run prefix, and the name is what the list shows.
 * Only a name that starts with a run prefix is ever deleted; every other assistant is counted and left alone.
 */
async function cleanAssistants(page: Page, opts: JanitorOptions, wanted: (s: string) => boolean, report: JanitorReport, log: (l: string) => void): Promise<void> {
  await openMyAssistants(page);
  const names = await listAssistantNames(page);
  const found = names.filter(wanted);
  Object.assign(report.assistants, { found, leftAlone: names.length - found.length });
  log(`scanned ${names.length} assistant(s): ${found.length} test leftover(s), ${names.length - found.length} left alone`);
  for (const n of found) log(`  leftover assistant: "${short(n)}"`);
  if (!opts.apply || found.length === 0) return;
  if (found.length > opts.max && !opts.force) {
    report.assistants.refused = `refusing to delete ${found.length} assistants (limit ${opts.max}); re-run with --force if that is really intended`;
    return;
  }
  for (const name of found) {
    await deleteAssistant(page, name); // refuses unless exactly one card has this name and the dialog names it
    report.assistants.deleted++;
    log(`  deleted assistant "${short(name)}"`);
  }
}

/**
 * Library files are matched by NAME, found through the library's own search for "e2e-" so that a long list cannot hide one.
 * Only a name that starts with a run prefix is ever deleted; every other file is counted and left alone.
 */
async function cleanFiles(page: Page, opts: JanitorOptions, wanted: (s: string) => boolean, report: JanitorReport, log: (l: string) => void): Promise<void> {
  await openFiles(page);
  await searchFiles(page, 'e2e-');
  const names = await listFileNames(page);
  const found = names.filter(wanted);
  Object.assign(report.files, { found, leftAlone: names.length - found.length });
  log(`scanned ${names.length} library file(s) matching "e2e-": ${found.length} test leftover(s), ${names.length - found.length} left alone`);
  for (const n of found) log(`  leftover file: "${short(n)}"`);
  if (!opts.apply || found.length === 0) return;
  if (found.length > opts.max && !opts.force) {
    report.files.refused = `refusing to delete ${found.length} library files (limit ${opts.max}); re-run with --force if that is really intended`;
    return;
  }
  for (const name of found) {
    await deleteFile(page, name); // refuses unless exactly one row has this name and the dialog names it
    report.files.deleted++;
    log(`  deleted file "${short(name)}"`);
  }
}

/** Skills are matched by NAME. Only a name that starts with a run prefix is deleted; the others are counted and left alone. */
async function cleanSkills(page: Page, opts: JanitorOptions, wanted: (s: string) => boolean, report: JanitorReport, log: (l: string) => void): Promise<void> {
  await openSkills(page);
  try {
    const names = await listSkillNames(page);
    const found = names.filter(wanted);
    Object.assign(report.skills, { found, leftAlone: names.length - found.length });
    log(`scanned ${names.length} skill(s): ${found.length} test leftover(s), ${names.length - found.length} left alone`);
    for (const n of found) log(`  leftover skill: "${short(n)}"`);
    if (!opts.apply || found.length === 0) return;
    if (found.length > opts.max && !opts.force) {
      report.skills.refused = `refusing to delete ${found.length} skills (limit ${opts.max}); re-run with --force if that is really intended`;
      return;
    }
    for (const name of found) {
      await deleteSkill(page, name); // confirms the native dialog only when it names this skill
      report.skills.deleted++;
      log(`  deleted skill "${short(name)}"`);
    }
  } finally {
    await closeSettings(page);
  }
}

/**
 * Scheduled tasks are matched by NAME. Only a name that starts with a run prefix is deleted; the others are counted and left alone.
 * Deleting has no confirmation in the app, so deleteScheduledTask clicks only the button named exactly "Delete <name>" and then
 * re-reads the list from the server. "Run Task" is never touched.
 */
async function cleanScheduled(page: Page, opts: JanitorOptions, wanted: (s: string) => boolean, report: JanitorReport, log: (l: string) => void): Promise<void> {
  await openScheduled(page);
  const names = await listTaskNames(page);
  const found = names.filter(wanted);
  Object.assign(report.scheduled, { found, leftAlone: names.length - found.length });
  log(`scanned ${names.length} scheduled task(s): ${found.length} test leftover(s), ${names.length - found.length} left alone`);
  for (const n of found) log(`  leftover scheduled task: "${short(n)}"`);
  if (!opts.apply || found.length === 0) return;
  if (found.length > opts.max && !opts.force) {
    report.scheduled.refused = `refusing to delete ${found.length} scheduled tasks (limit ${opts.max}); re-run with --force if that is really intended`;
    return;
  }
  for (const name of found) {
    await deleteScheduledTask(page, name); // one copy per call; returns only after a fresh read no longer lists it
    report.scheduled.deleted++;
    log(`  deleted scheduled task "${short(name)}"`);
  }
}

/**
 * Action sets (made for scheduled tasks) are matched by NAME. Only a name that starts with a run prefix is deleted; the others are
 * counted and left alone. The app's delete confirmation does not name the set, so deleteActionSet pins the exact-name row and then
 * checks that the sets that are not ours did not change.
 */
async function cleanActionSets(page: Page, opts: JanitorOptions, wanted: (s: string) => boolean, report: JanitorReport, log: (l: string) => void): Promise<void> {
  await openActionSets(page);
  const names = await listActionSetNames(page);
  const found = names.filter(wanted);
  Object.assign(report.actionSets, { found, leftAlone: names.length - found.length });
  log(`scanned ${names.length} action set(s): ${found.length} test leftover(s), ${names.length - found.length} left alone`);
  for (const n of found) log(`  leftover action set: "${short(n)}"`);
  if (!opts.apply || found.length === 0) return;
  if (found.length > opts.max && !opts.force) {
    report.actionSets.refused = `refusing to delete ${found.length} action sets (limit ${opts.max}); re-run with --force if that is really intended`;
    return;
  }
  for (const name of found) {
    await deleteActionSet(page, name); // one copy per call; returns only after a fresh read shows it gone and the others unchanged
    report.actionSets.deleted++;
    log(`  deleted action set "${short(name)}"`);
  }
}
