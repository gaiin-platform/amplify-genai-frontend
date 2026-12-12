import React, { useEffect, useState } from 'react';

import { getDoc } from '@/services/docsService';

import { DOC_PANEL_CLOSED_EVENT } from '../DocPanel';
import { kindOfFile, type DocKind } from '../docKinds';
import { attachmentKey, downloadAttachment, findSourceDoc, type AttachmentLike } from '../openAttachment';
import { buildOfficePreview, type OfficePreview } from './officePreview';

const KIND_STYLE: Record<DocKind, { label: string; color: string }> = {
  docx: { label: 'Word', color: '#2b579a' },
  xlsx: { label: 'Excel', color: '#217346' },
  pptx: { label: 'PowerPoint', color: '#c43e1c' },
};

const cache = new Map<string, Promise<OfficePreview | null>>();
let listening = false;
const changeListeners = new Set<() => void>();
function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener(DOC_PANEL_CLOSED_EVENT, () => {
    cache.clear();
    changeListeners.forEach((fn) => fn());
  });
}

async function loadBytes(attachment: AttachmentLike): Promise<Uint8Array | null> {
  const doc = await findSourceDoc(attachmentKey(attachment));
  if (doc) {
    const res = await getDoc(doc.docId);
    if (res.success) return res.data.bytes;
  }
  return downloadAttachment(attachment);
}

export function loadOfficePreview(attachment: AttachmentLike): Promise<OfficePreview | null> {
  const kind = kindOfFile(attachment);
  const key = attachmentKey(attachment);
  if (!kind || !key) return Promise.resolve(null);
  let p = cache.get(key);
  if (!p) {
    p = loadBytes(attachment)
      .then((bytes) => (bytes ? buildOfficePreview(bytes, kind) : null))
      .catch(() => null);
    cache.set(key, p);
  }
  return p;
}

const page: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  background: 'var(--bg-raised, #f3f4f6)',
  overflow: 'hidden',
  fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
  color: '#1f2937',
  textAlign: 'left',
  pointerEvents: 'none',
};
const clip = (lines: number): React.CSSProperties => ({
  display: '-webkit-box',
  WebkitLineClamp: lines,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
});

function DocxFace({ preview }: { preview: Extract<OfficePreview, { type: 'docx' }> }) {
  return (
    <div style={{ position: 'absolute', left: 14, right: 14, top: 22, bottom: 0, background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.15)', padding: '8px 9px', overflow: 'hidden' }}>
      {preview.blocks.map((b, i) =>
        b.kind === 'table' ? (
          <table key={i} style={{ width: '100%', borderCollapse: 'collapse', fontSize: 4.5, margin: '2px 0' }}>
            <tbody>
              {b.rows!.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} style={{ border: '0.5px solid #c7cbd1', padding: '0 1px', whiteSpace: 'nowrap', overflow: 'hidden', maxWidth: 40 }}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div
            key={i}
            style={{
              fontSize: b.kind === 'title' ? 9 : b.kind === 'heading' ? 6.5 : 4.8,
              fontWeight: b.kind === 'title' || b.kind === 'heading' ? 600 : 400,
              color: b.kind === 'heading' ? '#1e3a8a' : '#1f2937',
              lineHeight: 1.3,
              margin: b.kind === 'heading' ? '3px 0 1px' : '0 0 1.5px',
              paddingLeft: b.kind === 'bullet' ? 5 : 0,
              ...clip(b.kind === 'paragraph' ? 3 : 2),
            }}
          >
            {b.kind === 'bullet' ? `• ${b.text}` : b.text}
          </div>
        ),
      )}
    </div>
  );
}

function XlsxFace({ preview }: { preview: Extract<OfficePreview, { type: 'xlsx' }> }) {
  const cols = preview.cells[0]?.length ?? 0;
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, top: 21, bottom: 0, background: '#fff', borderTop: '1px solid #e5e7eb' }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 5.5, tableLayout: 'fixed', width: '100%' }}>
        <colgroup>
          <col style={{ width: 10 }} />
          {Array.from({ length: cols }, (_, i) => <col key={i} />)}
        </colgroup>
        <thead>
          <tr>
            <th style={{ background: '#f3f4f6', border: '0.5px solid #d1d5db' }} />
            {Array.from({ length: cols }, (_, i) => (
              <th key={i} style={{ background: '#f3f4f6', border: '0.5px solid #d1d5db', fontWeight: 500, color: '#6b7280' }}>{String.fromCharCode(65 + i)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {preview.cells.map((row, r) => (
            <tr key={r}>
              <td style={{ background: '#f3f4f6', border: '0.5px solid #d1d5db', color: '#6b7280', textAlign: 'center' }}>{r + 1}</td>
              {row.map((cell, c) => (
                <td
                  key={c}
                  style={{
                    border: '0.5px solid #e5e7eb',
                    padding: '0 2px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'clip',
                    height: 9,
                    fontWeight: r === 0 ? 600 : 400,
                    textAlign: /^[-$€£(]?[\d.,]+%?\)?$/.test(cell) ? 'right' : 'left',
                  }}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PptxFace({ preview }: { preview: Extract<OfficePreview, { type: 'pptx' }> }) {
  const title = preview.shapes.find((s) => s.role === 'title');
  const rest = preview.shapes.filter((s) => s !== title);
  const titleOnly = !rest.some((s) => s.role === 'body') && !preview.table;
  return (
    <div style={{ position: 'absolute', left: 10, right: 10, top: 22, aspectRatio: '16 / 9', background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.18)', padding: '6px 9px', overflow: 'hidden', display: 'flex', flexDirection: 'column', justifyContent: titleOnly ? 'center' : 'flex-start', alignItems: titleOnly ? 'center' : 'stretch' }}>
      {title && <div style={{ fontSize: titleOnly ? 10 : 8, fontWeight: 600, lineHeight: 1.2, marginBottom: 3, textAlign: titleOnly ? 'center' : 'left', ...clip(2) }}>{title.lines.join(' ')}</div>}
      {rest.map((s, i) => (
        <div key={i} style={{ fontSize: s.role === 'subtitle' ? 5.5 : 4.8, color: s.role === 'subtitle' ? '#6b7280' : '#1f2937', lineHeight: 1.35, textAlign: titleOnly ? 'center' : 'left' }}>
          {s.lines.slice(0, 5).map((l, j) => (
            <div key={j} style={clip(1)}>{s.role === 'body' ? `• ${l}` : l}</div>
          ))}
        </div>
      ))}
      {preview.table && (
        <table style={{ borderCollapse: 'collapse', fontSize: 4.5, marginTop: 2 }}>
          <tbody>
            {preview.table.map((row, r) => (
              <tr key={r} style={{ background: r === 0 ? '#4472c4' : r % 2 ? '#cfd5ea' : '#e9ebf5', color: r === 0 ? '#fff' : '#1f2937' }}>
                {row.map((c, j) => <td key={j} style={{ padding: '0 2px', whiteSpace: 'nowrap' }}>{c}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const describe = (p: OfficePreview | null): string | null => {
  if (!p) return null;
  if (p.type === 'pptx') return `${p.slideCount} slide${p.slideCount === 1 ? '' : 's'}`;
  if (p.type === 'xlsx') return p.sheetCount > 1 ? `${p.sheet} +${p.sheetCount - 1}` : p.sheet;
  return null;
};

interface Props {
  attachment: AttachmentLike;
  open?: boolean;
}

export function OfficeThumbnail({ attachment, open }: Props) {
  const kind = kindOfFile(attachment);
  const [preview, setPreview] = useState<OfficePreview | null | undefined>(undefined);
  const [epoch, setEpoch] = useState(0);
  const key = attachmentKey(attachment);

  useEffect(() => {
    listen();
    const bump = () => setEpoch((e) => e + 1);
    changeListeners.add(bump);
    return () => {
      changeListeners.delete(bump);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadOfficePreview(attachment).then((p) => {
      if (!cancelled) setPreview(p);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, epoch]);

  if (!kind) return null;
  const style = KIND_STYLE[kind];
  const detail = describe(preview ?? null);

  return (
    <div style={page} data-office-thumbnail={kind}>
      {preview?.type === 'docx' && <DocxFace preview={preview} />}
      {preview?.type === 'xlsx' && <XlsxFace preview={preview} />}
      {preview?.type === 'pptx' && <PptxFace preview={preview} />}
      {preview === undefined && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: '#9ca3af' }}>Loading preview…</div>
      )}
      {preview === null && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, fontWeight: 700, color: style.color, opacity: 0.85 }}>
          {style.label}
        </div>
      )}
      <div style={{ position: 'absolute', top: 5, left: 5, display: 'flex', gap: 4 }}>
        <span style={{ background: style.color, color: '#fff', fontSize: 9, fontWeight: 600, borderRadius: 4, padding: '1px 5px' }}>{style.label}</span>
        {detail && <span style={{ background: 'rgba(255,255,255,.92)', color: '#374151', fontSize: 9, borderRadius: 4, padding: '1px 5px', border: '1px solid #e5e7eb' }}>{detail}</span>}
        {open && <span style={{ background: 'var(--accent, #2563eb)', color: '#fff', fontSize: 9, fontWeight: 600, borderRadius: 4, padding: '1px 6px' }}>Open</span>}
      </div>
      {open && <div style={{ position: 'absolute', inset: 0, boxShadow: 'inset 0 0 0 2px var(--accent, #2563eb)', borderRadius: 'inherit' }} />}
    </div>
  );
}

export default OfficeThumbnail;
