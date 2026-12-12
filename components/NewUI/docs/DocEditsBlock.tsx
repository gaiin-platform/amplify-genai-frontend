import { IconArrowBackUp, IconCheck, IconEye, IconFileText, IconX } from '@tabler/icons-react';
import { useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import HomeContext from '@/components/Home/home.context';

import { describeEdit, parseDocEdits } from './docEdits';
import { parseSheetEdits, type SheetEdit } from './sheets/sheetEdits';
import { parseSlideEdits, type SlideEdit } from './slides/slideEdits';
import { DOC_KINDS } from './docKinds';
import { isDocsEditorEnabled } from './docsFlag';
import { openDocPanel } from './DocPanel';
import type { EditsBlock } from './editsFormat';
import { getOpenDoc, waitForOpenDoc, type AnyEdit, type OpenDocController } from './openDocRegistry';
import {
  claimAutoApply,
  getSuggestion,
  noteStreaming,
  registerSuggestion,
  retainSuggestion,
  setEditStatus,
  streamedRecently,
  subscribeSuggestions,
  suggestionIdFor,
  suggestionsRevision,
  type EditStatus,
} from './suggestionsStore';

interface Props {
  content: string;
  ready: boolean;
  kind?: 'docx' | 'xlsx' | 'pptx';
}

type Block = EditsBlock<AnyEdit>;

const isSlideEdit = (e: AnyEdit): e is SlideEdit => typeof (e as SlideEdit).op === 'string';
const isSheetEdit = (e: AnyEdit): e is SheetEdit => !isSlideEdit(e) && (e as SheetEdit).cell !== undefined;
const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

function describeSlideEdit(edit: SlideEdit): { label: string; before?: string; after?: string; color: string; strike: boolean } {
  switch (edit.op) {
    case 'text':
      return { label: 'Slide text', before: edit.from || undefined, after: edit.to || '(empty)', color: TYPE_COLOR.replace, strike: true };
    case 'cell':
      return { label: `Table cell, row ${edit.row}, column ${edit.col}`, before: edit.from || undefined, after: edit.to || '(empty)', color: TYPE_COLOR.replace, strike: true };
    case 'notes':
      return { label: 'Speaker notes', before: edit.from || undefined, after: edit.to || '(no notes)', color: TYPE_COLOR.replace, strike: true };
    case 'addSlide':
      return {
        label: `New slide${edit.layout ? ` (${edit.layout})` : ''}`,
        after: [edit.title, edit.body].filter(Boolean).join('\n') || '(empty slide)',
        color: TYPE_COLOR.insertAfter,
        strike: false,
      };
    case 'deleteSlide':
      return { label: 'Delete slide', before: edit.title ? short(edit.title) : '(untitled slide)', color: TYPE_COLOR.delete, strike: true };
  }
}

function describe(edit: AnyEdit): { label: string; before?: string; after?: string; color: string; strike: boolean } {
  if (isSlideEdit(edit)) return describeSlideEdit(edit);
  if (isSheetEdit(edit)) {
    return {
      label: `${edit.sheet} › ${edit.cell}`,
      before: edit.from || undefined,
      after: edit.to === '' ? '(cleared)' : edit.to,
      color: TYPE_COLOR.replace,
      strike: true,
    };
  }
  const d = describeEdit(edit);
  return {
    label: d.label,
    before: d.before && edit.type === 'insertAfter' ? `After: ${d.before}` : d.before,
    after: d.after,
    color: TYPE_COLOR[edit.type],
    strike: edit.type !== 'insertAfter',
  };
}

const box: React.CSSProperties = {
  border: '1px solid var(--border-subtle, #ddd)',
  borderRadius: 10,
  padding: 12,
  margin: '8px 0',
  background: 'var(--bg-raised, transparent)',
};
const muted: React.CSSProperties = { color: 'var(--text-muted, #777)', fontSize: 12 };
const button: React.CSSProperties = {
  fontSize: 12,
  padding: '3px 9px',
  borderRadius: 6,
  border: '1px solid var(--border-subtle, #ddd)',
  background: 'var(--bg-active, #f3f3f3)',
  color: 'var(--text-primary, #111)',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  cursor: 'pointer',
};
const STATUS_LABEL: Record<EditStatus, string> = {
  pending: '',
  accepted: 'Applied',
  rejected: 'Rejected',
  failed: 'Not applied',
};
const TYPE_COLOR: Record<string, string> = {
  replace: 'rgba(245, 158, 11, 0.9)',
  delete: 'rgba(239, 68, 68, 0.9)',
  insertAfter: 'rgba(34, 197, 94, 0.9)',
};

async function ensureOpen(docId: string): Promise<OpenDocController | null> {
  const open = getOpenDoc();
  if (open?.info()?.docId === docId) return open;
  openDocPanel(docId);
  return waitForOpenDoc(docId);
}

export function DocEditsBlock({ content, ready, kind = 'docx' }: Props) {
  const sheet = kind === 'xlsx';
  const slides = kind === 'pptx';
  const noun = DOC_KINDS[kind].shortLabel.toLowerCase();
  const {
    state: { featureFlags },
  } = useContext(HomeContext);
  const parsed = useMemo(
    () => (sheet ? parseSheetEdits(content) : slides ? parseSlideEdits(content) : parseDocEdits(content)),
    [content, sheet, slides],
  );
  const id = useMemo(() => suggestionIdFor(content), [content]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastVersion, setLastVersion] = useState<number | null>(null);
  useSyncExternalStore(subscribeSuggestions, suggestionsRevision, suggestionsRevision);

  const block: Block | null = parsed.ok ? (parsed.block as Block) : null;
  useEffect(() => {
    if (!ready || !block) return;
    registerSuggestion(id, block);
    return retainSuggestion(id);
  }, [ready, block, id]);

  const enabled = isDocsEditorEnabled(featureFlags);
  const accept = async (indexes: number[]) => {
    if (!block || !indexes.length) return;
    setBusy(true);
    setError(null);
    try {
      const doc = await ensureOpen(block.docId);
      if (!doc) {
        setError(`Could not open the ${noun}. Open it from the Library and try again.`);
        return;
      }
      registerSuggestion(id, block);
      if (doc.info()?.kind !== kind) {
        setError(`That file is not a ${noun}.`);
        return;
      }
      const res = await doc.acceptEdits(id, block, indexes);
      if (res.error) {
        setError(res.error);
        return;
      }
      res.outcomes.forEach((o) => setEditStatus(id, o.index, o.ok ? 'accepted' : 'failed', o.message));
      if (res.version) setLastVersion(res.version);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!ready) noteStreaming();
  }, [ready, content]);

  useEffect(() => {
    if (!ready || !enabled || !block || busy || !streamedRecently()) return;
    const current = getSuggestion(id);
    const open = (current?.status ?? block.edits.map(() => 'pending')).flatMap((st, i) => (st === 'pending' ? [i] : []));
    if (!open.length || !claimAutoApply(id)) return;
    void accept(open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, enabled, block, id]);

  if (!parsed.ok || !block) {
    if (!ready) return <div style={box}><span style={muted}>Preparing {noun} edits…</span></div>;
    return (
      <div style={box} data-doc-edits="invalid">
        <span style={muted}>The AI suggested {noun} edits, but they could not be read: {parsed.ok ? '' : parsed.error} Ask it to try again.</span>
      </div>
    );
  }

  const suggestion = getSuggestion(id);
  const status: EditStatus[] = suggestion?.status ?? block.edits.map(() => 'pending');
  const messages = suggestion?.messages ?? [];
  const pending = status.flatMap((s, i) => (s === 'pending' ? [i] : []));
  const anyAccepted = status.includes('accepted');
  const canAct = enabled && ready && !busy;

  const reject = (indexes: number[]) => {
    registerSuggestion(id, block);
    indexes.forEach((i) => setEditStatus(id, i, 'rejected'));
  };

  const show = async (index: number) => {
    setError(null);
    const doc = await ensureOpen(block.docId);
    const shown = !!doc && doc.reveal(block.edits[index]);
    if (!shown) setError(sheet ? 'Could not find that cell.' : slides ? 'That slide is no longer in the presentation.' : 'That text is no longer in the document.');
  };

  const undo = async () => {
    setError(null);
    const doc = getOpenDoc();
    if (!doc || doc.info()?.docId !== block.docId || !(await doc.undoSuggestion(id))) {
      setError(`Could not undo: the ${noun} changed after these edits. Use the editor’s undo instead.`);
      return;
    }
    status.forEach((s, i) => {
      if (s === 'accepted') setEditStatus(id, i, 'pending');
    });
    setLastVersion(null);
  };

  return (
    <div style={box} data-doc-edits={pending.length ? 'pending' : 'done'}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <IconFileText size={16} />
        <strong style={{ fontSize: 13, flex: 1 }}>{block.summary || `Suggested ${noun} edits`}</strong>
        <span style={muted}>
          {pending.length ? (busy ? `Applying ${pending.length}…` : `${pending.length} of ${block.edits.length} not applied`) : anyAccepted ? `Applied to your ${noun}` : 'Dismissed'}
        </span>
      </div>

      <ol style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
        {block.edits.map((edit, i) => {
          const d = describe(edit);
          const s = status[i];
          return (
            <li
              key={i}
              style={{
                fontSize: 12,
                borderLeft: `3px solid ${d.color}`,
                paddingLeft: 8,
                opacity: s === 'rejected' ? 0.5 : 1,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ ...muted, flex: 1 }}>{d.label}</span>
                {s === 'pending' || s === 'failed' ? (
                  <>
                    {s === 'pending' && (
                      <button type="button" style={button} disabled={!enabled} onClick={() => show(i)} title={`Show in ${noun}`} aria-label={`Show in ${noun}`}>
                        <IconEye size={13} />
                      </button>
                    )}
                    {s === 'failed' && <span style={muted}>{STATUS_LABEL[s]}</span>}
                    <button type="button" style={button} disabled={!canAct} onClick={() => reject([i])}>
                      <IconX size={13} /> {s === 'failed' ? 'Dismiss' : 'Reject'}
                    </button>
                    <button type="button" style={button} disabled={!canAct} onClick={() => accept([i])}>
                      <IconCheck size={13} /> {s === 'failed' ? 'Try again' : 'Accept'}
                    </button>
                  </>
                ) : (
                  <span style={muted}>{STATUS_LABEL[s]}</span>
                )}
              </div>
              {d.before && (
                <div style={{ textDecoration: d.strike ? 'line-through' : 'none', opacity: 0.7, whiteSpace: 'pre-wrap' }}>{d.before}</div>
              )}
              {d.after && <div style={{ whiteSpace: 'pre-wrap' }}>{d.after}</div>}
              {s === 'failed' && messages[i] && <div style={{ ...muted, color: 'var(--text-danger, #b42318)' }}>{messages[i]}</div>}
            </li>
          );
        })}
      </ol>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
        {!enabled && <span style={muted}>The docs editor is turned off.</span>}
        {enabled && pending.length > 1 && (
          <>
            <button type="button" style={button} disabled={!canAct} onClick={() => accept(pending)}>
              <IconCheck size={13} /> Accept all
            </button>
            <button type="button" style={button} disabled={!canAct} onClick={() => reject(pending)}>
              <IconX size={13} /> Reject all
            </button>
          </>
        )}
        {busy && <span style={muted}>Applying…</span>}
        {anyAccepted && lastVersion !== null && <span style={muted}>Saved as v{lastVersion}</span>}
        {enabled && anyAccepted && lastVersion !== null && (
          <button type="button" style={button} disabled={busy} onClick={undo}>
            <IconArrowBackUp size={13} /> Undo changes
          </button>
        )}
        {error && <span style={{ ...muted, color: 'var(--text-danger, #b42318)' }}>{error}</span>}
      </div>
    </div>
  );
}

export default DocEditsBlock;
