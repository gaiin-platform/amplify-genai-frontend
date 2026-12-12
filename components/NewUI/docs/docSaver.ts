import {
  saveDocVersion,
  type DocEditor,
  type DocMeta,
  type Result,
  type SaveVersionOptions,
} from '@/services/docsService';

const aiSessionId = (group: string) =>
  `ai-${(group || 'edit').replace(/[^A-Za-z0-9-]/g, '')}`.padEnd(8, '0').slice(0, 64);

export const SESSION_VERSION_MS = 30 * 60 * 1000;

const newSessionId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export type SaveStatus = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error';

export interface DocSaverDeps {
  serialize: () => Promise<ArrayBuffer | Uint8Array | null>;
  save?: (
    docId: string,
    version: number,
    bytes: Uint8Array,
    editedBy: DocEditor,
    options: SaveVersionOptions,
  ) => Promise<Result<{ doc: DocMeta }>>;
  onStatus: (status: SaveStatus, message?: string) => void;
  onSaved?: (doc: DocMeta, bytes: Uint8Array) => void;
  now?: () => number;
  sessionId?: string;
}

export const isConflict = (res: { message: string; code?: string }): boolean =>
  res.code === 'conflict' || /version conflict/i.test(res.message);

export function createDocSaver(initial: DocMeta, deps: DocSaverDeps) {
  const save = deps.save ?? saveDocVersion;
  let doc = initial;
  let dirty = false;
  let inFlight: Promise<void> | null = null;
  let blocked = false;
  const now = deps.now ?? Date.now;
  const sessionId = deps.sessionId ?? newSessionId();
  let sessionVersion: number | null = null;
  let sessionVersionStartedAt = 0;
  let aiPending: string | null = null;
  let aiVersion: { group: string; version: number } | null = null;
  let savedBytes: Uint8Array | null = null;

  const run = async (): Promise<void> => {
    while (dirty && !blocked) {
      dirty = false;
      deps.onStatus('saving');
      let raw: ArrayBuffer | Uint8Array | null = null;
      try {
        raw = await deps.serialize();
      } catch {
        raw = null;
      }
      if (!raw) {
        dirty = true;
        deps.onStatus('error', 'The editor is not ready yet.');
        return;
      }
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      const group = aiPending;
      aiPending = null;
      const editedBy: DocEditor = group !== null ? 'ai' : 'user';
      const replace =
        editedBy === 'user'
          ? sessionVersion === doc.latestVersion && now() - sessionVersionStartedAt < SESSION_VERSION_MS
          : aiVersion?.group === group && aiVersion.version === doc.latestVersion;
      const version = replace ? doc.latestVersion : doc.latestVersion + 1;
      const saveSession = group !== null ? aiSessionId(group) : sessionId;
      let res: Result<{ doc: DocMeta }>;
      try {
        res = await save(doc.docId, version, bytes, editedBy, { sessionId: saveSession, replace });
      } catch (e) {
        res = { success: false, message: (e as Error)?.message || 'Save failed.' };
      }
      if (res.success) {
        doc = res.data.doc;
        if (group !== null) {
          sessionVersion = null;
          aiVersion = { group, version: doc.latestVersion };
        } else if (!replace) {
          sessionVersion = doc.latestVersion;
          sessionVersionStartedAt = now();
        }
        savedBytes = bytes;
        deps.onSaved?.(doc, bytes);
      } else if (isConflict(res)) {
        if (group !== null) aiPending = group;
        dirty = true;
        blocked = true;
        deps.onStatus('conflict', res.message);
        return;
      } else {
        if (group !== null) aiPending = group;
        dirty = true;
        deps.onStatus('error', res.message);
        return;
      }
    }
    if (!blocked) deps.onStatus(dirty ? 'unsaved' : 'saved');
  };

  return {
    markDirty() {
      dirty = true;
      if (blocked) return;
      if (!inFlight) deps.onStatus('unsaved');
    },
    markAiEdit(group = '') {
      if (blocked) return;
      dirty = true;
      aiPending = group;
      if (!inFlight) deps.onStatus('unsaved');
    },
    flush(): Promise<void> {
      if (inFlight) return inFlight;
      if (!dirty || blocked) return Promise.resolve();
      inFlight = run().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    get doc() {
      return doc;
    },
    get hasUnsavedChanges() {
      return dirty || inFlight !== null;
    },
    get isBlocked() {
      return blocked;
    },
    get lastSavedBytes() {
      return savedBytes;
    },
  };
}

export type DocSaver = ReturnType<typeof createDocSaver>;

export function discardPrompt(
  saver: Pick<DocSaver, 'hasUnsavedChanges' | 'isBlocked'> | null | undefined,
  statusMessage: string | undefined,
  action: string,
): string | null {
  if (!saver?.hasUnsavedChanges) return null;
  const why = saver.isBlocked ? 'this document changed elsewhere' : statusMessage || 'the save failed';
  const reason = why.replace(/\.$/, '').replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
  return `Your latest edits were not saved because ${reason}. ${action} and discard them?`;
}
