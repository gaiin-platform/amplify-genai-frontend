import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react';
import { XlsxEditor, type XlsxEditorRef, type XlsxEditorSnapshot } from '@xlsx-editor.dev/react';
import '@xlsx-editor.dev/react/styles.css';

import { toArrayBuffer, toBytes, useEditTracker, usePendingEdits, type OfficeEditorProps, type ReloadableHandle } from './editorShared';
import type { SheetEdit, SheetEditorLike } from './sheets/sheetEdits';
import { computeWorkbook, formatComputed, sameAsStored, withComputedValues } from './sheets/sheetFormulas';
import SheetOverlay, { type OverlayValue } from './sheets/SheetOverlay';
import { readWorkbook } from './sheets/xlsxRead';

export interface SheetEditorHandle extends ReloadableHandle {
  getSheetEditor: () => SheetEditorLike | null;
}

interface Props extends OfficeEditorProps {
  onSaveRequest: () => void;
}

const EDIT_WAIT_MS = 60_000;
const RECALC_DELAY_MS = 300;

type StaleResults = Map<string, Map<string, OverlayValue>>;

export default function SheetEditor({ docId, bytes, onEdit, suppressEdits, onSaveRequest, titleBar, handleRef, colorMode = 'light', readOnly = false }: Props) {
  const editorRef = useRef<XlsxEditorRef>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const edits = useEditTracker(onEdit, suppressEdits);

  const [opened, setOpened] = useState<Uint8Array | null>(null);
  useEffect(() => {
    let live = true;
    setOpened(null);
    withComputedValues(bytes).then((b) => live && setOpened(b));
    return () => {
      live = false;
    };
  }, [bytes]);

  const [stale, setStale] = useState<StaleResults>(new Map());
  const [view, setView] = useState<{ sheet: string; editingCell: string | null; zoom: number }>({
    sheet: '',
    editingCell: null,
    zoom: 1,
  });
  const recalcTimer = useRef<ReturnType<typeof setTimeout>>();
  const recalcRun = useRef(0);
  const recalcWaiting = useRef(false);

  const recalc = useCallback(async () => {
    const editor = editorRef.current;
    if (!editor) return;
    const snap = editor.snapshot();
    if (snap.status !== 'ready') return;
    if (snap.editing) {
      recalcWaiting.current = true;
      return;
    }
    recalcWaiting.current = false;
    const run = ++recalcRun.current;
    const out = editor.save();
    if (!out) return;
    try {
      const wb = await readWorkbook(out, { maxCellsPerSheet: 200_000 });
      const computed = computeWorkbook(wb);
      if (run !== recalcRun.current) return;
      const next: StaleResults = new Map();
      for (const sheet of wb.sheets) {
        const cells = new Map<string, OverlayValue>();
        computed.get(sheet.name)?.forEach((v, ref) => {
          const cell = sheet.cells.get(ref);
          if (v === null || sameAsStored(v, cell)) return;
          const align = typeof v === 'number' ? 'right' : typeof v === 'string' ? 'left' : 'center';
          cells.set(ref, { text: formatComputed(v, cell?.format), align });
        });
        if (cells.size) next.set(sheet.name, cells);
      }
      setStale(next);
    } catch {
    }
  }, []);

  const scheduleRecalc = useCallback(() => {
    clearTimeout(recalcTimer.current);
    recalcTimer.current = setTimeout(recalc, RECALC_DELAY_MS);
  }, [recalc]);
  useEffect(() => () => clearTimeout(recalcTimer.current), []);

  const onSnapshot = (snapshot: XlsxEditorSnapshot) => {
    const sheet = snapshot.sheets[snapshot.activeSheet]?.name ?? '';
    const editingCell = snapshot.editing ? snapshot.activeCell?.ref ?? null : null;
    const zoom = snapshot.zoom || 1;
    setView((v) => (v.sheet === sheet && v.editingCell === editingCell && v.zoom === zoom ? v : { sheet, editingCell, zoom }));
    if (!snapshot.editing && recalcWaiting.current) {
      recalcWaiting.current = false;
      scheduleRecalc();
    }
  };

  const pending = usePendingEdits<SheetEdit>(docId);

  const highlights = useMemo(
    () => pending.filter((e) => e.sheet.trim().toLowerCase() === view.sheet.toLowerCase()).map((e) => e.cell.toUpperCase().replace(/\$/g, '')),
    [pending, view.sheet],
  );
  const shownValues = useMemo(() => stale.get(view.sheet) ?? new Map<string, OverlayValue>(), [stale, view.sheet]);

  useImperativeHandle(handleRef as RefObject<SheetEditorHandle | null>, () => ({
    save: async (options) => {
      const editor = editorRef.current;
      if (!editor) return null;
      const commit = () => (typeof options?.commit === 'function' ? options.commit() : !!options?.commit);
      const started = Date.now();
      while (!commit() && editor.snapshot().editing && Date.now() - started < EDIT_WAIT_MS) {
        await new Promise((r) => setTimeout(r, 300));
      }
      if (!commit() && editor.snapshot().editing) return null;
      const out = editor.save();
      return out ? toArrayBuffer(await withComputedValues(out)) : null;
    },
    getEditor: () => null,
    getSheetEditor: () => {
      const ed = editorRef.current?.getEditor();
      return ed && ed.snapshot().status === 'ready' ? ed : null;
    },
    revision: () => edits.revision(editorRef.current?.snapshot().revision ?? 0),
    replace: async (next) => {
      edits.reloading();
      const prepared = await withComputedValues(toBytes(next));
      const snap = await editorRef.current?.load(prepared);
      edits.reloaded(0);
      setStale(new Map());
      return snap?.status === 'ready';
    },
  }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {titleBar}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {!opened && (
          <div style={{ padding: 16, color: '#6b7280', fontSize: 13 }}>Calculating formulas…</div>
        )}
        {opened && (
          <div ref={rootRef} style={{ height: '100%' }}>
            <XlsxEditor
              ref={editorRef}
              document={opened}
              mode={readOnly ? 'view' : 'edit'}
              colorMode={colorMode}
              style={{ height: '100%' }}
              onSave={() => onSaveRequest()}
              onChange={(snapshot) => {
                onSnapshot(snapshot);
                if (edits.changed(snapshot.status === 'ready', snapshot.revision)) scheduleRecalc();
              }}
            />
          </div>
        )}
        {opened && (
          <SheetOverlay rootRef={rootRef} values={shownValues} highlights={highlights} editingCell={view.editingCell} zoom={view.zoom} />
        )}
      </div>
    </div>
  );
}
