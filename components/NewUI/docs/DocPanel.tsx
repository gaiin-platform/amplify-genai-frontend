import { IconDownload, IconMaximize, IconMinimize, IconX } from '@tabler/icons-react';
import dynamic from 'next/dynamic';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';

import HomeContext from '@/components/Home/home.context';

import { createDoc, getDoc, renameDoc, saveDocVersion, type DocMeta, type DocVersion } from '@/services/docsService';

import { applyDocEdits, buildDocContextPrompt, resolveParagraph, toModelText, type DocEdit, type DocEditsBlock } from './docEdits';
import { DocKindIcon } from './DocKindIcon';
import { DOC_KINDS, kindOfDoc } from './docKinds';
import { createDocSaver, discardPrompt, type DocSaver, type SaveStatus } from './docSaver';
import type { DocEditorHandle } from './DocEditor';
import { clearOpenDoc, setOpenDoc, type AcceptResult, type OpenDocController } from './openDocRegistry';
import type { SheetEditorHandle } from './SheetEditor';
import type { SlideEditorHandle } from './SlideEditor';
import { VersionMenu } from './VersionMenu';
import { editorLabel, formatVersionTime } from './versionLabels';
import { applySlideEdits, buildSlideContextPrompt, readDeck, revealSlideEdit, type SlideEdit, type SlideEditsBlock } from './slides/slideEdits';
import { applySheetEdits, buildSheetContextPrompt, revealSheetEdit, type SheetEdit, type SheetEditsBlock } from './sheets/sheetEdits';
import { MAX_COMPARE_CELLS, readWorkbook } from './sheets/xlsxRead';

const DocEditor = dynamic(() => import('./DocEditor'), {
  ssr: false,
  loading: () => <PanelMessage text="Loading editor…" />,
});
const SheetEditor = dynamic(() => import('./SheetEditor'), {
  ssr: false,
  loading: () => <PanelMessage text="Loading spreadsheet…" />,
});
const SlideEditor = dynamic(() => import('./SlideEditor'), {
  ssr: false,
  loading: () => <PanelMessage text="Loading presentation…" />,
});

export const OPEN_DOC_PANEL_EVENT = 'openDocPanel';
export const DOC_PANEL_CLOSED_EVENT = 'docPanelClosed';
const AUTOSAVE_DELAY_MS = 3000;
const RETRY_DELAY_MS = 10000;
const SHEET_CONTEXT_TIMEOUT_MS = 1500;
const STALE_SHEET_NOTE =
  'Note: the spreadsheet editor did not respond in time, so the cells above come from the last saved copy. The newest edits are not included; say so if the answer depends on them.';
const noop = () => {};

export const openDocPanel = (docId: string) =>
  window.dispatchEvent(new CustomEvent(OPEN_DOC_PANEL_EVENT, { detail: { docId } }));

export const CLOSE_DOC_PANEL_EVENT = 'closeDocPanel';
export const closeDocPanel = () => window.dispatchEvent(new CustomEvent(CLOSE_DOC_PANEL_EVENT));

export const DOC_PANEL_CHANGED_EVENT = 'docPanelChanged';
let panelDocId: string | null = null;
export const getPanelDocId = () => panelDocId;

export function usePanelDocId(enabled = true): string | null {
  const [docId, setDocId] = useState<string | null>(() => getPanelDocId());
  useEffect(() => {
    if (!enabled) return;
    const onChange = () => setDocId(getPanelDocId());
    onChange();
    window.addEventListener(DOC_PANEL_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(DOC_PANEL_CHANGED_EVENT, onChange);
  }, [enabled]);
  return docId;
}

const STATUS_TEXT: Record<SaveStatus, string> = {
  saved: 'Saved',
  unsaved: 'Unsaved changes',
  saving: 'Saving…',
  conflict: 'Changed in another tab or window.',
  error: 'Save failed. Retrying…',
};

type Loaded = { doc: DocMeta; bytes: Uint8Array };

const PANEL_BG = 'var(--bg-app, #ffffff)';
const PANEL_TEXT = 'var(--text-primary, #1a1a1a)';
const PANEL_MUTED = 'var(--text-muted, #6e6e6e)';
const PANEL_DANGER = 'var(--text-error, #b42318)';
const PANEL_BORDER = 'var(--border-subtle, #e5e5e4)';
const EDITOR_THEME = `
[data-doc-panel] :is(.docx-editor, .xlsx-editor, .pptx-editor) {
  --doc-surface: var(--bg-app, #fff);
  --doc-bg: var(--bg-raised, #f2f2f0);
}
[data-doc-panel] :is(.docx-editor, .xlsx-editor, .pptx-editor):is(.dark, .dark *) {
  --background: 0 0% 8%;
  --doc-surface: var(--bg-app, #151515);
  --doc-bg: var(--bg-elevated, #1d1d1c);
}
`;
const HEADER_BAR: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  height: 52,
  padding: '0 12px 0 16px',
  flexShrink: 0,
  background: 'var(--bg-raised)',
  borderBottom: `1px solid ${PANEL_BORDER}`,
};
const iconButton: React.CSSProperties = { padding: 4, borderRadius: 6, color: PANEL_TEXT, background: 'transparent', display: 'inline-flex' };
const linkButton: React.CSSProperties = { fontSize: 12, textDecoration: 'underline', color: PANEL_TEXT, background: 'transparent' };

const MAIN_CONTENT_ID = 'main-content';
const PANEL_WIDTH_KEY = 'docs-panel-width';
const ARTIFACT_RATIO_KEY = 'nui-artifact-panel-ratio';
const ARTIFACTS_EVENT = 'openArtifactsTrigger';
const MIN_PANEL_PX = 420;
const MIN_CHAT_PX = 420;
const RENAME_DELAY_MS = 800;

function clampPanelWidth(px: number): number {
  if (typeof window === 'undefined') return px;
  const main = document.getElementById(MAIN_CONTENT_ID);
  const sidebar = main ? main.getBoundingClientRect().left : 0;
  const max = Math.max(MIN_PANEL_PX, window.innerWidth - sidebar - MIN_CHAT_PX);
  return Math.round(Math.min(Math.max(px, MIN_PANEL_PX), max));
}

function contentWidth(): number {
  const main = document.getElementById(MAIN_CONTENT_ID);
  return window.innerWidth - (main ? main.getBoundingClientRect().left : 0);
}

function initialPanelWidth(): number {
  if (typeof window === 'undefined') return 640;
  let ratio = NaN;
  let stored = NaN;
  try {
    ratio = Number(localStorage.getItem(ARTIFACT_RATIO_KEY));
    stored = Number(localStorage.getItem(PANEL_WIDTH_KEY));
  } catch {
  }
  if (ratio > 0 && ratio < 1) return clampPanelWidth(ratio * contentWidth());
  return clampPanelWidth(stored > 0 ? stored : window.innerWidth * 0.45);
}

let artifactPanelOpen = false;
if (typeof window !== 'undefined') {
  window.addEventListener(ARTIFACTS_EVENT, (e) => {
    const isOpen = (e as CustomEvent).detail?.isOpen;
    if (typeof isOpen === 'boolean') artifactPanelOpen = isOpen;
  });
}
const closeArtifactPanel = () => {
  if (artifactPanelOpen) window.dispatchEvent(new CustomEvent(ARTIFACTS_EVENT, { detail: { isOpen: false } }));
};

const isSizeError = (message?: string) => !!message && /The limit is \d+ MB/.test(message);

function PanelMessage({ text }: { text: string }) {
  return <div style={{ padding: 24, color: 'var(--text-secondary, #666)' }}>{text}</div>;
}

export function DocPanel() {
  const [docId, setDocId] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useState(() => initialPanelWidth());
  const home = useContext(HomeContext);
  const colorMode: 'light' | 'dark' = home?.state?.lightMode === 'dark' ? 'dark' : 'light';
  const conversationId: string | null = home?.state?.selectedConversation?.id ?? null;
  const conversationRef = useRef(conversationId);
  conversationRef.current = conversationId;
  const [boundConversation, setBoundConversation] = useState<string | null>(null);
  const boundConversationRef = useRef(boundConversation);
  boundConversationRef.current = boundConversation;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [statusMessage, setStatusMessage] = useState<string | undefined>();
  const statusMessageRef = useRef<string | undefined>();
  statusMessageRef.current = statusMessage;
  const [reloadKey, setReloadKey] = useState(0);
  const [savingCopy, setSavingCopy] = useState(false);

  const editorRef = useRef<DocEditorHandle | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const saverRef = useRef<DocSaver | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedRef = useRef<Loaded | null>(null);
  loadedRef.current = loaded;
  const aiApplyingRef = useRef(false);

  const [viewing, setViewing] = useState<{ docId: string; version: number; bytes: Uint8Array; info?: DocVersion } | null>(null);
  const versionRequestRef = useRef(0);
  const viewingRef = useRef(viewing);
  viewingRef.current = viewing;
  const viewerRef = useRef<DocEditorHandle | null>(null);
  const [restoring, setRestoring] = useState(false);
  const OLD_VERSION_MESSAGE = 'You are looking at an older version. Go back to the latest version first.';

  const commitRef = useRef(false);
  const flushNow = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    commitRef.current = true;
    try {
      await (saverRef.current?.flush() ?? Promise.resolve());
    } finally {
      commitRef.current = false;
    }
  }, []);

  const confirmDiscard = useCallback(async (action: string) => {
    await flushNow();
    const prompt = discardPrompt(saverRef.current, statusMessageRef.current, action);
    return !prompt || window.confirm(prompt);
  }, [flushNow]);

  useEffect(() => {
    const onOpen = async (e: Event) => {
      const nextId = (e as CustomEvent).detail?.docId as string | undefined;
      if (!nextId) return;
      if (!(await confirmDiscard(nextId === panelDocId ? 'Reload it' : 'Open the other document'))) return;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      setBoundConversation(conversationRef.current);
      closeArtifactPanel();
      if (!panelDocId) setPanelWidth(initialPanelWidth());
      setDocId(nextId);
      setReloadKey((k) => k + 1);
    };
    window.addEventListener(OPEN_DOC_PANEL_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_DOC_PANEL_EVENT, onOpen);
  }, [confirmDiscard]);

  useEffect(() => {
    if (!docId) return;
    let cancelled = false;
    setLoaded(null);
    setLoadError(null);
    setViewing(null);
    versionRequestRef.current++;
    saverRef.current = null;
    getDoc(docId).then((res) => {
      if (cancelled) return;
      if (!res.success) {
        setLoadError(res.message);
        return;
      }
      saverRef.current = createDocSaver(res.data.doc, {
        serialize: () => editorRef.current?.save({ commit: () => commitRef.current }) ?? Promise.resolve(null),
        onStatus: (s, message) => {
          setStatus(s);
          setStatusMessage(message);
          if (s === 'error' && !timerRef.current && !isSizeError(message)) {
            timerRef.current = setTimeout(() => {
              timerRef.current = null;
              saverRef.current?.flush();
            }, RETRY_DELAY_MS);
          }
        },
        onSaved: (doc) => setLoaded((cur) => (cur ? { ...cur, doc } : cur)),
      });
      setStatus('saved');
      setStatusMessage(undefined);
      setLoaded({ doc: res.data.doc, bytes: res.data.bytes });
    });
    return () => {
      cancelled = true;
    };
  }, [docId, reloadKey]);

  const close = useCallback(async () => {
    if (!(await confirmDiscard('Close'))) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setDocId(null);
    setLoaded(null);
    setFullscreen(false);
    window.dispatchEvent(new CustomEvent(DOC_PANEL_CLOSED_EVENT));
  }, [confirmDiscard]);

  useEffect(() => {
    const onClose = () => void close();
    const onArtifacts = (e: Event) => {
      if ((e as CustomEvent).detail?.isOpen === true) void close();
    };
    window.addEventListener(CLOSE_DOC_PANEL_EVENT, onClose);
    window.addEventListener(ARTIFACTS_EVENT, onArtifacts);
    return () => {
      window.removeEventListener(CLOSE_DOC_PANEL_EVENT, onClose);
      window.removeEventListener(ARTIFACTS_EVENT, onArtifacts);
    };
  }, [close]);

  useEffect(() => {
    panelDocId = docId;
    window.dispatchEvent(new CustomEvent(DOC_PANEL_CHANGED_EVENT, { detail: { docId } }));
  }, [docId]);
  useEffect(() => () => {
    panelDocId = null;
  }, []);

  const selectVersion = useCallback(
    async (version: number, info?: DocVersion) => {
      const current = loadedRef.current;
      if (!current) return;
      const request = ++versionRequestRef.current;
      const stillCurrent = () =>
        request === versionRequestRef.current && loadedRef.current?.doc.docId === current.doc.docId;
      if (version === current.doc.latestVersion) {
        setViewing(null);
        return;
      }
      let latestBytes: Uint8Array | null = null;
      if (!viewingRef.current) {
        await flushNow();
        if (saverRef.current?.hasUnsavedChanges &&
            !window.confirm('Your latest edits are not saved yet. Look at the older version anyway? They stay in the editor until you come back.')) {
          return;
        }
        const raw = await editorRef.current?.save({ commit: true });
        if (raw) latestBytes = new Uint8Array(raw);
      }
      if (!stillCurrent()) return;
      setStatusMessage(undefined);
      const res = await getDoc(current.doc.docId, version);
      if (!stillCurrent()) return;
      if (!res.success) {
        setStatusMessage(res.message);
        return;
      }
      if (latestBytes) {
        const bytes = latestBytes;
        setLoaded((cur) => (cur && cur.doc.docId === current.doc.docId ? { ...cur, bytes } : cur));
      }
      setViewing({ docId: current.doc.docId, version, bytes: res.data.bytes, info });
    },
    [flushNow],
  );

  const restoreViewing = useCallback(async () => {
    const shown = viewingRef.current;
    const saver = saverRef.current;
    const current = loadedRef.current;
    if (!shown || !current || restoring || shown.docId !== current.doc.docId) return;
    setRestoring(true);
    try {
      const latest = saver?.doc.latestVersion ?? current.doc.latestVersion;
      const res = await saveDocVersion(current.doc.docId, latest + 1, shown.bytes, 'user');
      if (!res.success) {
        setStatusMessage(res.message);
        window.alert(`Could not restore version ${shown.version}. ${res.message}`);
        return;
      }
      saverRef.current = null;
      setViewing(null);
      setReloadKey((k) => k + 1);
    } finally {
      setRestoring(false);
    }
  }, [restoring]);

  const saveMineAsCopy = useCallback(async () => {
    if (!loaded || savingCopy) return;
    setSavingCopy(true);
    try {
      const raw = await editorRef.current?.save();
      if (!raw) {
        setStatusMessage('The editor is not ready yet. Try again.');
        return;
      }
      const res = await createDoc(`${loaded.doc.name} (my copy)`.slice(0, 200), new Uint8Array(raw), 'upload', kindOfDoc(loaded.doc));
      if (!res.success) {
        setStatusMessage(res.message);
        return;
      }
      saverRef.current = null;
      setDocId(res.data.doc.docId);
      setReloadKey((k) => k + 1);
    } finally {
      setSavingCopy(false);
    }
  }, [loaded, savingCopy]);

  const reloadDiscardingMine = useCallback(() => {
    if (saverRef.current?.hasUnsavedChanges &&
        !window.confirm('Reload the latest version? Your unsaved edits will be lost. Use "Keep my copy" to save them first.')) {
      return;
    }
    setReloadKey((k) => k + 1);
  }, []);

  const onEdit = useCallback(() => {
    if (aiApplyingRef.current) return;
    saverRef.current?.markDirty();
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      saverRef.current?.flush();
    }, AUTOSAVE_DELAY_MS);
  }, []);

  const undoPointsRef = useRef(new Map<string, { before: ArrayBuffer; after: unknown; beforeRev?: number }>());

  const aiQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const runExclusive = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = aiQueueRef.current.then(task, task);
    aiQueueRef.current = run.catch(() => undefined);
    return run;
  }, []);

  type Applied = readonly { ok: boolean; message?: string }[];
  const acceptCommon = useCallback(
    async <S extends { bytes: ArrayBuffer | null; rev?: number }>(
      noun: string,
      suggestionId: string,
      blockDocId: string,
      indexes: readonly number[],
      steps: {
        ready: () => boolean;
        beforeFlush?: () => Promise<unknown>;
        snapshot: (hasPoint: boolean) => Promise<S | string>;
        apply: (snap: S) => Applied;
        after: () => unknown;
      },
    ): Promise<AcceptResult> => {
      const none = (error: string): AcceptResult => ({ outcomes: [], error });
      if (viewingRef.current) return none(OLD_VERSION_MESSAGE);
      const saver = saverRef.current;
      const current = loadedRef.current;
      if (!saver || !current || !steps.ready()) return none(`The ${noun} is still opening. Try again in a moment.`);
      if (blockDocId !== current.doc.docId) return none(`These edits are for a different ${noun}.`);
      const blocked = `This ${noun} changed elsewhere. Reload it, then ask again.`;
      if (saver.isBlocked) return none(blocked);

      await steps.beforeFlush?.();
      await flushNow();
      if (saver.isBlocked) return none(blocked);
      const points = undoPointsRef.current;
      const prev = points.get(suggestionId);
      const snap = await steps.snapshot(!!prev);
      if (typeof snap === 'string') return none(snap);
      if (saver.hasUnsavedChanges) return none('Earlier changes are still saving. Try again in a moment.');

      aiApplyingRef.current = true;
      let results: Applied;
      try {
        results = steps.apply(snap);
      } finally {
        setTimeout(() => {
          aiApplyingRef.current = false;
        }, 0);
      }
      const outcomes = results.map((o, n) => ({ index: indexes[n], ok: o.ok, message: o.message }));
      if (!outcomes.some((o) => o.ok)) return { outcomes };

      saver.markAiEdit(suggestionId);
      await saver.flush();
      const before = prev?.before ?? snap.bytes;
      if (before) points.set(suggestionId, { before, beforeRev: prev ? prev.beforeRev : snap.rev, after: steps.after() });
      return { outcomes, version: saver.hasUnsavedChanges ? undefined : saver.doc.latestVersion };
    },
    [flushNow],
  );

  const acceptAiEdits = useCallback(
    (suggestionId: string, block: DocEditsBlock, indexes: readonly number[]): Promise<AcceptResult> => {
      const handle = editorRef.current;
      const editor = handle?.getEditor();
      return acceptCommon('document', suggestionId, block.docId, indexes, {
        ready: () => !!handle && !!editor,
        snapshot: async (hasPoint) => ({ bytes: hasPoint ? null : await handle!.save() }),
        apply: () => applyDocEdits(editor!, indexes.map((i) => block.edits[i])).outcomes,
        after: () => editor!.getDocumentHandle(),
      });
    },
    [acceptCommon],
  );

  const undoAiSuggestion = useCallback(async (suggestionId: string): Promise<boolean> => {
    if (viewingRef.current) return false;
    const point = undoPointsRef.current.get(suggestionId);
    const saver = saverRef.current;
    const live = editorRef.current?.getEditor();
    if (!point || !saver || !live) return false;
    const res = live.exec({ type: 'replaceDocument', docx: point.before, expected: point.after });
    if (!res.ok) return false;
    undoPointsRef.current.delete(suggestionId);
    saver.markDirty();
    await saver.flush();
    return true;
  }, []);

  const sheetHandle = (): SheetEditorHandle | null =>
    loadedRef.current && kindOfDoc(loadedRef.current.doc) === 'xlsx' ? (editorRef.current as SheetEditorHandle | null) : null;
  const slideHandle = (): SlideEditorHandle | null =>
    loadedRef.current && kindOfDoc(loadedRef.current.doc) === 'pptx' ? (editorRef.current as SlideEditorHandle | null) : null;

  const acceptSheetEdits = useCallback(
    (suggestionId: string, block: SheetEditsBlock, indexes: readonly number[]): Promise<AcceptResult> => {
      const handle = sheetHandle();
      return acceptCommon('spreadsheet', suggestionId, block.docId, indexes, {
        ready: () => !!handle?.getSheetEditor(),
        beforeFlush: async () => (handle!.getSheetEditor()?.snapshot().editing ? handle!.save({ commit: true }) : null),
        snapshot: async () => {
          const bytes = await handle!.save({ commit: true });
          if (!bytes) return 'The spreadsheet cannot be saved right now, so the edits were not applied.';
          return { bytes, rev: handle!.revision(), workbook: await readWorkbook(bytes, { maxCellsPerSheet: MAX_COMPARE_CELLS }) };
        },
        apply: (snap) => applySheetEdits(handle!.getSheetEditor()!, snap.workbook, indexes.map((i) => block.edits[i])),
        after: () => handle!.revision(),
      });
    },
    [acceptCommon],
  );

  const acceptSlideEdits = useCallback(
    (suggestionId: string, block: SlideEditsBlock, indexes: readonly number[]): Promise<AcceptResult> => {
      const handle = slideHandle();
      return acceptCommon('presentation', suggestionId, block.docId, indexes, {
        ready: () => !!handle?.getAutomation(),
        snapshot: async () => {
          const bytes = await handle!.save();
          if (!bytes) return 'The presentation cannot be saved right now, so the edits were not applied.';
          const host = handle!.getAutomation();
          if (!host) return 'The presentation is still opening. Try again in a moment.';
          return { bytes, rev: handle!.revision(), host };
        },
        apply: (snap) => applySlideEdits(snap.host, indexes.map((i) => block.edits[i]), `${suggestionId}:${Date.now()}`),
        after: () => handle!.revision(),
      });
    },
    [acceptCommon],
  );

  const revealSlide = useCallback((edit: SlideEdit): boolean => {
    const host = slideHandle()?.getAutomation();
    return host ? revealSlideEdit(host, edit) : false;
  }, []);

  const undoSheetSuggestion = useCallback(async (suggestionId: string): Promise<boolean> => {
    if (viewingRef.current) return false;
    const point = undoPointsRef.current.get(suggestionId);
    const saver = saverRef.current;
    const handle = sheetHandle() ?? slideHandle();
    if (!point || !saver || !handle || handle.revision() !== point.after) return false;
    aiApplyingRef.current = true;
    let ok = false;
    try {
      ok = await handle.replace(point.before);
    } finally {
      aiApplyingRef.current = false;
    }
    if (!ok) return false;
    undoPointsRef.current.delete(suggestionId);
    undoPointsRef.current.forEach((p) => {
      if (point.beforeRev !== undefined && p.after === point.beforeRev) p.after = handle.revision();
    });
    saver.markDirty();
    await saver.flush();
    return true;
  }, []);

  const revealCell = useCallback((edit: SheetEdit): boolean => {
    const editor = sheetHandle()?.getSheetEditor();
    return editor ? revealSheetEdit(editor, edit) : false;
  }, []);

  const revealEdit = useCallback((edit: DocEdit): boolean => {
    const editor = editorRef.current?.getEditor();
    if (!editor) return false;
    const target = resolveParagraph(edit, editor.getParagraphs());
    if ('error' in target) return false;
    const match = editor.findMatches(toModelText(edit.find), { matchCase: true }).find((m) => m.blockId === target.blockId);
    return match ? editor.selectMatch(match).ok : false;
  }, []);

  const ai = { acceptAiEdits, undoAiSuggestion, revealEdit, acceptSheetEdits, undoSheetSuggestion, revealCell, acceptSlideEdits, revealSlide, runExclusive };
  const aiRef = useRef(ai);
  aiRef.current = ai;

  useEffect(() => {
    if (!docId) return;
    undoPointsRef.current.clear();
    const controller: OpenDocController = {
      info: () => {
        const l = loadedRef.current;
        if (!l || viewingRef.current) return null;
        const kind = kindOfDoc(l.doc);
        const ready =
          kind === 'xlsx' ? !!sheetHandle()?.getSheetEditor() : kind === 'pptx' ? !!slideHandle()?.getAutomation() : !!editorRef.current?.getEditor();
        return ready ? { docId: l.doc.docId, name: l.doc.name, version: l.doc.latestVersion, kind } : null;
      },
      conversationId: () => boundConversationRef.current,
      contextPrompt: async () => {
        const l = loadedRef.current;
        if (!l) return null;
        const info = { docId: l.doc.docId, name: l.doc.name, version: l.doc.latestVersion };
        if (kindOfDoc(l.doc) === 'docx') {
          const editor = editorRef.current?.getEditor();
          return editor ? buildDocContextPrompt(info, editor.getParagraphs()) : null;
        }
        if (kindOfDoc(l.doc) === 'pptx') {
          const host = slideHandle()?.getAutomation();
          return host ? buildSlideContextPrompt(info, readDeck(host)) : null;
        }
        const live = await Promise.race([
          sheetHandle()?.save() ?? Promise.resolve(null),
          new Promise<null>((r) => setTimeout(() => r(null), SHEET_CONTEXT_TIMEOUT_MS)),
        ]);
        if (live) return buildSheetContextPrompt(info, await readWorkbook(live));
        const saver = saverRef.current;
        const prompt = buildSheetContextPrompt(info, await readWorkbook(saver?.lastSavedBytes ?? l.bytes));
        return saver?.hasUnsavedChanges ? `${prompt}\n\n${STALE_SHEET_NOTE}` : prompt;
      },
      acceptEdits: (id, block, indexes) =>
        aiRef.current.runExclusive(() => {
          const a = aiRef.current;
          const kind = loadedRef.current ? kindOfDoc(loadedRef.current.doc) : 'docx';
          if (kind === 'xlsx') return a.acceptSheetEdits(id, block as SheetEditsBlock, indexes);
          if (kind === 'pptx') return a.acceptSlideEdits(id, block as SlideEditsBlock, indexes);
          return a.acceptAiEdits(id, block as DocEditsBlock, indexes);
        }),
      undoSuggestion: (id) =>
        aiRef.current.runExclusive(() =>
          sheetHandle() || slideHandle() ? aiRef.current.undoSheetSuggestion(id) : aiRef.current.undoAiSuggestion(id),
        ),
      reveal: (edit) => {
        const kind = loadedRef.current ? kindOfDoc(loadedRef.current.doc) : 'docx';
        if (kind === 'xlsx') return aiRef.current.revealCell(edit as SheetEdit);
        if (kind === 'pptx') return aiRef.current.revealSlide(edit as SlideEdit);
        return aiRef.current.revealEdit(edit as DocEdit);
      },
    };
    setOpenDoc(controller);
    return () => clearOpenDoc(controller);
  }, [docId, reloadKey]);

  useEffect(() => {
    if (!docId) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        flushNow();
        return;
      }
      if (e.key !== 'Escape') return;
      const popupOpen = Array.from(document.querySelectorAll('[role="dialog"], [role="menu"]'))
        .some((el) => el !== panelRef.current);
      if (popupOpen) return;
      e.stopImmediatePropagation();
      if (fullscreen) setFullscreen(false);
      else close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [docId, fullscreen, close, flushNow]);

  useEffect(() => {
    if (!docId) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!saverRef.current?.hasUnsavedChanges) return;
      flushNow();
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [docId, flushNow]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const docked = !!docId && !fullscreen;
  useEffect(() => {
    const main = document.getElementById(MAIN_CONTENT_ID);
    if (!main || !docked) return;
    const before = main.style.marginRight;
    main.style.marginRight = `${panelWidth}px`;
    return () => {
      main.style.marginRight = before;
    };
  }, [docked, panelWidth]);
  useEffect(() => {
    const onResize = () => setPanelWidth((w) => clampPanelWidth(w));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const startResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = panelRef.current?.offsetWidth ?? panelWidth;
    let latest = startW;
    const move = (ev: PointerEvent) => {
      latest = clampPanelWidth(startW + (startX - ev.clientX));
      setPanelWidth(latest);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      try {
        localStorage.setItem(PANEL_WIDTH_KEY, String(latest));
        const ratio = latest / contentWidth();
        if (ratio > 0 && ratio < 1) localStorage.setItem(ARTIFACT_RATIO_KEY, String(ratio));
      } catch {
      }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }, [panelWidth]);

  const renameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onTitleChange = useCallback((title: string) => {
    const current = loadedRef.current;
    if (!current) return;
    const id = current.doc.docId;
    setLoaded((cur) => (cur && cur.doc.docId === id ? { ...cur, doc: { ...cur.doc, name: title } } : cur));
    if (renameTimerRef.current) clearTimeout(renameTimerRef.current);
    renameTimerRef.current = setTimeout(() => {
      renameTimerRef.current = null;
      const name = title.trim().slice(0, 200);
      if (name) renameDoc(id, name).then((res) => { if (!res.success) setStatusMessage(res.message); });
    }, RENAME_DELAY_MS);
  }, []);
  useEffect(() => () => {
    if (renameTimerRef.current) clearTimeout(renameTimerRef.current);
  }, []);

  const [downloading, setDownloading] = useState(false);
  const download = useCallback(async () => {
    const current = loadedRef.current;
    if (!current) return;
    setDownloading(true);
    try {
      const shown = viewingRef.current;
      const bytes = shown ? shown.bytes : (await editorRef.current?.save({ commit: () => true })) ?? current.bytes;
      const info = DOC_KINDS[kindOfDoc(current.doc)];
      const url = URL.createObjectURL(new Blob([bytes], { type: info.mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${current.doc.name || info.untitled}${shown ? ` (v${shown.version})` : ''}.${info.extension}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setDownloading(false);
    }
  }, []);

  if (!docId) return null;

  const kind = loaded ? kindOfDoc(loaded.doc) : null;
  const editorKey = loaded ? `${loaded.doc.docId}:${reloadKey}${viewing ? `:v${viewing.version}` : ''}` : '';
  const kindLabel = kind ? DOC_KINDS[kind].shortLabel : 'Document';

  const panelStyle: React.CSSProperties = fullscreen
    ? { position: 'fixed', inset: 0, zIndex: 60 }
    : { position: 'fixed', top: 0, right: 0, bottom: 0, width: panelWidth, zIndex: 60 };

  const kindIcon = kind && (
    <span title={DOC_KINDS[kind].label} style={{ width: 26, height: 26, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 7, color: 'var(--accent)', background: 'var(--bg-active)' }}>
      <DocKindIcon kind={kind} size={15} />
    </span>
  );

  const sharedWithChat = boundConversation !== null && boundConversation === conversationId;
  const controls = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: PANEL_TEXT, fontSize: 12 }}>
      {loaded && !sharedWithChat && conversationId && (
        <button
          onClick={() => setBoundConversation(conversationId)}
          title="The AI in this chat cannot see this file until you share it."
          style={linkButton}
        >
          Use in this chat
        </button>
      )}
      {loaded && (
        <VersionMenu docId={loaded.doc.docId} latestVersion={loaded.doc.latestVersion} viewing={viewing?.version ?? null} onSelect={selectVersion} />
      )}
      {loaded && !viewing && (
        <span aria-live="polite" title={statusMessage} style={{ color: status === 'error' || status === 'conflict' ? PANEL_DANGER : PANEL_MUTED }}>
          {status === 'error' && isSizeError(statusMessage) ? `Not saved: ${statusMessage}` : STATUS_TEXT[status]}
        </span>
      )}
      {status === 'conflict' && (
        <>
          <button onClick={saveMineAsCopy} disabled={savingCopy} style={linkButton}>
            {savingCopy ? 'Saving copy…' : 'Keep my copy'}
          </button>
          <button onClick={reloadDiscardingMine} style={linkButton}>
            Reload latest
          </button>
        </>
      )}
      {loaded && (
        <button
          aria-label={`Download ${kindLabel.toLowerCase()}`}
          title={`Download .${DOC_KINDS[kindOfDoc(loaded.doc)].extension}`}
          onClick={() => void download()}
          disabled={downloading}
          style={{ ...iconButton, opacity: downloading ? 0.5 : 1 }}
        >
          <IconDownload size={16} />
        </button>
      )}
      <button
        aria-label={fullscreen ? 'Exit fullscreen' : 'Expand to fullscreen'}
        title={fullscreen ? 'Exit fullscreen' : 'Expand to fullscreen'}
        onClick={() => setFullscreen((f) => !f)}
        style={iconButton}
      >
        {fullscreen ? <IconMinimize size={16} /> : <IconMaximize size={16} />}
      </button>
      <button aria-label={`Close ${kindLabel.toLowerCase()}`} title="Close" onClick={close} style={iconButton}>
        <IconX size={16} />
      </button>
    </div>
  );

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={loaded ? `${kindLabel}: ${loaded.doc.name}` : 'Document'}
      data-doc-panel={fullscreen ? 'fullscreen' : 'half'}
      style={{
        ...panelStyle,
        display: 'flex',
        flexDirection: 'column',
        background: PANEL_BG,
        color: PANEL_TEXT,
        borderLeft: fullscreen ? 'none' : `1px solid ${PANEL_BORDER}`,
        boxShadow: fullscreen ? 'none' : '-4px 0 16px rgba(0,0,0,0.08)',
      }}
    >
      <style>{EDITOR_THEME}</style>
      {!fullscreen && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize document panel"
          title="Drag to resize"
          onPointerDown={startResize}
          style={{ position: 'absolute', left: -4, top: 0, bottom: 0, width: 8, cursor: 'col-resize', zIndex: 1 }}
        />
      )}
      {!loaded && (
        <div style={HEADER_BAR}>
          <strong style={{ flex: 1, fontSize: 14, fontWeight: 500 }}>Document</strong>
          {controls}
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {loaded && viewing && (
          <div
            role="status"
            style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 12px', fontSize: 12, background: 'color-mix(in srgb, var(--accent, #3b82f6) 12%, transparent)', borderBottom: `1px solid ${PANEL_BORDER}`, color: PANEL_TEXT }}
          >
            <span style={{ flex: 1, minWidth: 200 }}>
              Viewing <strong>version {viewing.version}</strong>
              {viewing.info && ` (${editorLabel(viewing.info) === 'You' ? 'your edit' : 'AI edit'}, ${formatVersionTime(viewing.info.createdAt)})`}. Read only.
            </span>
            <button type="button" onClick={restoreViewing} disabled={restoring} style={{ ...linkButton, textDecoration: 'none', padding: '3px 10px', borderRadius: 6, background: 'var(--accent, #3b82f6)', color: 'var(--accent-fg, #fff)' }}>
              {restoring ? 'Restoring…' : 'Restore this version'}
            </button>
            <button type="button" onClick={() => setViewing(null)} style={linkButton}>
              Back to latest
            </button>
          </div>
        )}
        <div style={{ flex: 1, minHeight: 0 }}>
        {loadError && <PanelMessage text={loadError} />}
        {!loadError && !loaded && <PanelMessage text="Opening document…" />}
        {loaded && (kind === 'xlsx' || kind === 'pptx') && (() => {
          const shared = {
            colorMode,
            handleRef: viewing ? viewerRef : editorRef,
            docId: loaded.doc.docId,
            bytes: viewing ? viewing.bytes : loaded.bytes,
            readOnly: !!viewing,
            onEdit: viewing ? noop : onEdit,
            suppressEdits: () => aiApplyingRef.current,
            titleBar: (
              <div style={HEADER_BAR}>
                {kindIcon}
                <input
                  aria-label={`${DOC_KINDS[kind].shortLabel} name`}
                  value={loaded.doc.name}
                  maxLength={200}
                  onChange={(e) => onTitleChange(e.target.value)}
                  style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 500, color: PANEL_TEXT, background: 'transparent', border: 'none', outline: 'none' }}
                />
                {controls}
              </div>
            ),
          };
          return kind === 'xlsx'
            ? <SheetEditor key={editorKey} {...shared} onSaveRequest={flushNow} />
            : <SlideEditor key={editorKey} {...shared} />;
        })()}
        {loaded && kind === 'docx' && (
          <DocEditor
            colorMode={colorMode}
            key={editorKey}
            docId={loaded.doc.docId}
            handleRef={viewing ? viewerRef : editorRef}
            bytes={viewing ? viewing.bytes : loaded.bytes}
            readOnly={!!viewing}
            title={loaded.doc.name}
            onTitleChange={onTitleChange}
            titleBarLeft={kindIcon}
            titleBarRight={controls}
            onEdit={viewing ? noop : onEdit}
            onSaveRequest={flushNow}
          />
        )}
        </div>
      </div>
    </div>
  );
}

export default DocPanel;
