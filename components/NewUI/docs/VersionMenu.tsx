import React, { useCallback, useEffect, useRef, useState } from 'react';

import { listDocVersions, type DocVersion } from '@/services/docsService';

import { editorLabel, formatVersionTime } from './versionLabels';

export { editorLabel, formatVersionTime };

const MUTED = 'var(--text-muted, #6e6e6e)';
const TEXT = 'var(--text-primary, #1a1a1a)';


interface Props {
  docId: string;
  latestVersion: number;
  viewing: number | null;
  onSelect: (version: number, info: DocVersion | undefined) => void;
}

export function VersionMenu({ docId, latestVersion, viewing, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<DocVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setError(null);
    const res = await listDocVersions(docId);
    if (res.success) setVersions([...res.data.versions].sort((a, b) => b.version - a.version));
    else setError(res.message);
  }, [docId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load, latestVersion]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const shown = viewing ?? latestVersion;
  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Version ${shown}. Show all versions`}
        title="Version history"
        onClick={() => setOpen((o) => !o)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          fontSize: 12,
          padding: '2px 6px',
          borderRadius: 6,
          border: `1px solid ${viewing !== null ? 'var(--accent, #3b82f6)' : 'var(--border-subtle, #e5e5e4)'}`,
          color: viewing !== null ? 'var(--accent, #3b82f6)' : MUTED,
          background: 'transparent',
          cursor: 'pointer',
        }}
      >
        v{shown}
        {viewing !== null && <span> of {latestVersion}</span>}
        <span aria-hidden="true" style={{ fontSize: 9 }}>▾</span>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Versions"
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 4px)',
            zIndex: 70,
            width: 250,
            maxHeight: 320,
            overflowY: 'auto',
            background: 'var(--bg-elevated, #fff)',
            color: TEXT,
            border: '1px solid var(--border-subtle, #e5e5e4)',
            borderRadius: 8,
            boxShadow: '0 8px 24px rgba(0,0,0,.16)',
            padding: 4,
            fontSize: 12,
          }}
        >
          {error && <div style={{ padding: 8, color: 'var(--text-error, #b42318)' }}>{error}</div>}
          {!error && !versions && <div style={{ padding: 8, color: MUTED }}>Loading versions…</div>}
          {versions?.map((v) => {
            const selected = v.version === shown;
            return (
              <button
                key={v.version}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  setOpen(false);
                  onSelect(v.version, v);
                }}
                style={{
                  display: 'flex',
                  width: '100%',
                  alignItems: 'baseline',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 6,
                  textAlign: 'left',
                  background: selected ? 'var(--bg-active, #e2e2e0)' : 'transparent',
                  color: TEXT,
                  cursor: 'pointer',
                  border: 'none',
                }}
                onMouseEnter={(e) => {
                  if (!selected) e.currentTarget.style.background = 'var(--bg-hover, #ebebeb)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = selected ? 'var(--bg-active, #e2e2e0)' : 'transparent';
                }}
              >
                <span style={{ fontWeight: 600, minWidth: 28 }}>v{v.version}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  {editorLabel(v)}
                  {v.version === latestVersion && <span style={{ color: MUTED }}> · current</span>}
                </span>
                <span style={{ color: MUTED, whiteSpace: 'nowrap' }}>{formatVersionTime(v.createdAt)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default VersionMenu;
