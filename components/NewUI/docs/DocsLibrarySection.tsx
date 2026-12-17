import {
  IconEye,
  IconLoader2,
  IconPencil,
  IconPlus,
  IconTrash,
  IconUpload,
} from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { createDoc, deleteDoc, listDocs, renameDoc, type DocMeta } from '@/services/docsService';

import { blankDocxBytes } from './blankDocx';
import { blankPptxBytes } from './blankPptx';
import { blankXlsxBytes } from './blankXlsx';
import { DocKindIcon } from './DocKindIcon';
import { ACCEPT_ALL, DOC_KINDS, kindOfDoc, kindOfFile, type DocKind } from './docKinds';
import { DOC_PANEL_CLOSED_EVENT, openDocPanel } from './DocPanel';
import { docNameFromFile, formatSize } from './docsLibraryModel';

const BLANK: Record<DocKind, () => Promise<Uint8Array>> = { docx: blankDocxBytes, xlsx: blankXlsxBytes, pptx: blankPptxBytes };

export function useLibraryDocs(enabled: boolean) {
  const [docs, setDocs] = useState<DocMeta[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const res = await listDocs();
    if (res.success) {
      setDocs(res.data.docs);
      setError(null);
    } else {
      setError(res.message);
    }
  }, [enabled]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener(DOC_PANEL_CLOSED_EVENT, refresh);
    return () => window.removeEventListener(DOC_PANEL_CLOSED_EVENT, refresh);
  }, [enabled, refresh]);

  const create = useCallback(async (name: string, bytes: Uint8Array, source: 'blank' | 'upload', kind: DocKind) => {
    setBusy(true);
    try {
      const res = await createDoc(name, bytes, source, kind);
      if (!res.success) {
        toast.error(res.message);
        return;
      }
      setDocs((cur) => [res.data.doc, ...(cur ?? [])]);
      openDocPanel(res.data.doc.docId);
    } finally {
      setBusy(false);
    }
  }, []);

  const createBlank = useCallback(
    async (kind: DocKind) => create(DOC_KINDS[kind].untitled, await BLANK[kind](), 'blank', kind),
    [create],
  );

  const upload = useCallback(async (file: File) => {
    const kind = kindOfFile(file);
    if (!kind) {
      toast.error('Only Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) files can be opened in the editor.');
      return;
    }
    await create(docNameFromFile(file.name, DOC_KINDS[kind].untitled), new Uint8Array(await file.arrayBuffer()), 'upload', kind);
  }, [create]);

  const rename = useCallback(async (doc: DocMeta, name: string): Promise<boolean> => {
    const res = await renameDoc(doc.docId, name);
    if (!res.success) {
      toast.error(res.message);
      return false;
    }
    setDocs((cur) => cur?.map((d) => (d.docId === doc.docId ? res.data.doc : d)) ?? cur);
    return true;
  }, []);

  const remove = useCallback(async (doc: DocMeta) => {
    if (!window.confirm(`Delete "${doc.name}" and all its versions? This can't be undone.`)) return;
    const res = await deleteDoc(doc.docId);
    if (!res.success) {
      toast.error(res.message);
      return;
    }
    setDocs((cur) => cur?.filter((d) => d.docId !== doc.docId) ?? cur);
  }, []);

  return { docs, error, busy, refresh, createBlank, upload, rename, remove };
}

export function NewDocButtons({ busy, onUpload, onNew }: { busy: boolean; onUpload: (file: File) => void; onNew: (kind: DocKind) => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const item = (kind: DocKind, label: string) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        setMenuOpen(false);
        onNew(kind);
      }}
      className="w-full text-left px-3 py-1.5 text-[12px] flex items-center gap-2"
      style={{ color: 'var(--text-primary)' }}
    >
      <DocKindIcon kind={kind} size={14} /> {label}
    </button>
  );

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => fileInputRef.current?.click()}
        title="Upload a Word, Excel or PowerPoint file to edit"
        className="h-8 px-2.5 rounded-[7px] border text-[12px] flex items-center gap-1.5 disabled:opacity-60"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
      >
        <IconUpload size={14} /> Upload
      </button>
      <div className="relative" ref={menuRef}>
        <button
          type="button"
          disabled={busy}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
          className="h-8 px-2.5 rounded-[7px] text-[12px] flex items-center gap-1.5 disabled:opacity-60"
          style={{ color: 'var(--accent-fg)', backgroundColor: 'var(--accent)' }}
        >
          {busy ? <IconLoader2 size={14} className="motion-safe:animate-spin motion-reduce:animate-none" /> : <IconPlus size={14} />} New
        </button>
        {menuOpen && (
          <div
            role="menu"
            aria-label="New file"
            onKeyDown={(e) => { if (e.key === 'Escape') setMenuOpen(false); }}
            className="absolute right-0 mt-1 z-10 rounded-[8px] border py-1 min-w-[170px]"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-raised)', boxShadow: '0 8px 24px rgba(0,0,0,0.18)' }}
          >
            {item('docx', 'Document')}
            {item('xlsx', 'Spreadsheet')}
            {item('pptx', 'Presentation')}
          </div>
        )}
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPT_ALL}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onUpload(file);
        }}
      />
    </>
  );
}

const DOC_BADGE: Record<DocKind, { text: string; color: string; bg: string }> = {
  docx: { text: 'Doc', color: '#2b579a', bg: 'rgba(43, 87, 154, 0.14)' },
  xlsx: { text: 'Sheet', color: '#217346', bg: 'rgba(33, 115, 70, 0.14)' },
  pptx: { text: 'Slides', color: '#c43e1c', bg: 'rgba(196, 62, 28, 0.14)' },
};

export function DocLibraryRow({ doc, onRename, onDelete }: { doc: DocMeta; onRename: (name: string) => Promise<boolean>; onDelete: () => void }) {
  const kind = kindOfDoc(doc);
  const [isRenaming, setIsRenaming] = useState(false);
  const [draft, setDraft] = useState(doc.name);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isRenaming) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [isRenaming]);

  const cancel = () => {
    if (savingRef.current) return;
    setDraft(doc.name);
    setIsRenaming(false);
  };
  const commit = async () => {
    if (savingRef.current) return;
    const next = draft.trim().slice(0, 200);
    if (!next || next === doc.name) {
      cancel();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      if (await onRename(next)) setIsRenaming(false);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const edited = new Date(doc.updatedAt);
  const hasTime = !Number.isNaN(edited.getTime());
  const date = hasTime ? edited.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const time = hasTime ? edited.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }) : '';
  const buttonStyle = { color: 'var(--text-secondary)', borderColor: 'var(--border-subtle)' };

  return (
    <div
      className="group flex items-center gap-3 rounded-[9px] border px-4 py-3"
      data-new-ui-doc-row={doc.docId}
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-raised)' }}
    >
      <div className="h-9 w-9 flex-shrink-0 flex items-center justify-center rounded-[8px]" title={DOC_KINDS[kind].label} style={{ color: 'var(--accent)', backgroundColor: 'var(--bg-active)' }}>
        <DocKindIcon kind={kind} />
      </div>
      <div className="min-w-0 flex-1">
        {isRenaming ? (
          <input
            ref={inputRef}
            value={draft}
            maxLength={200}
            disabled={saving}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void commit();
              }
              if (e.key === 'Escape') cancel();
            }}
            onBlur={() => void commit()}
            aria-label={'Rename ' + doc.name}
            className="w-full min-w-0 rounded-[4px] border px-1 text-[13px] font-medium focus:outline-none focus-visible:ring-2"
            style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-app)', color: 'var(--text-primary)' }}
          />
        ) : (
          <div className="flex items-center gap-1 min-w-0">
            <p className="truncate text-[13px] font-medium" style={{ color: 'var(--text-primary)' }} title={doc.name}>{doc.name}</p>
            <span
              data-new-ui-doc-badge={kind}
              title={`${DOC_KINDS[kind].label}: open it to edit, or edit it from chat`}
              className="flex-shrink-0 inline-flex items-center gap-1 h-[18px] px-1.5 rounded-[5px] text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: DOC_BADGE[kind].color, backgroundColor: DOC_BADGE[kind].bg }}
            >
              <DocKindIcon kind={kind} size={11} /> {DOC_BADGE[kind].text}
            </span>
            <button
              type="button"
              aria-label={'Rename ' + doc.name}
              title="Rename"
              onClick={() => { setDraft(doc.name); setIsRenaming(true); }}
              className="flex-shrink-0 flex items-center justify-center h-5 w-5 rounded-[4px] opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
              style={{ color: 'var(--text-muted)' }}
            >
              <IconPencil size={13} />
            </button>
          </div>
        )}
        <p className="truncate text-[12px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
          {DOC_KINDS[kind].label} · v{doc.latestVersion}{doc.latestVersion > 1 ? ` · ${doc.latestVersion} versions` : ''} · {formatSize(doc.sizeBytes)}
        </p>
      </div>
      {hasTime && (
        <time dateTime={edited.toISOString()} title={`Last edited ${date} at ${time}`} className="flex-shrink-0 w-[92px] text-right leading-tight">
          <span className="block text-[12px]" style={{ color: 'var(--text-secondary)' }}>{date}</span>
          <span className="block text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>{time}</span>
        </time>
      )}
      <button type="button" onClick={onDelete} aria-label={'Delete ' + doc.name} title="Delete" className="inline-flex items-center justify-center h-8 w-8 rounded-[7px] border" style={buttonStyle}>
        <IconTrash size={14} />
      </button>
      <button type="button" onClick={() => openDocPanel(doc.docId)} className="inline-flex items-center gap-1 h-8 px-2.5 rounded-[7px] text-[12px]" style={{ color: 'var(--accent-fg)', backgroundColor: 'var(--accent)' }}>
        <IconEye size={14} /> Open
      </button>
    </div>
  );
}
