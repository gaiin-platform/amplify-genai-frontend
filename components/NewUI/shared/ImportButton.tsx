/**
 * ImportButton — the labelled accent "Import" action at the end of a shared-item row
 * (Shared With Me prompt templates, pending shared assistants).
 *
 * It is a real <button>, so render it as a sibling of the row's text, never inside
 * another button. `label` is the accessible name (for example "Import <template name>").
 * While `loading` it shows a spinner and ignores clicks; `disabled` is for the other
 * rows while one import is running.
 */
import React from 'react';
import { IconDownload, IconLoader2 } from '@tabler/icons-react';

interface ImportButtonProps {
    /** Accessible name, e.g. `Import "Weekly report"`. */
    label: string;
    onClick: () => void;
    /** This row's import is running. */
    loading?: boolean;
    /** Another row's import is running (or the action is unavailable). */
    disabled?: boolean;
}

export const ImportButton: React.FC<ImportButtonProps> = ({ label, onClick, loading = false, disabled = false }) => {
    const inert = loading || disabled;
    return (
        <button
            type="button"
            aria-label={label}
            aria-busy={loading || undefined}
            disabled={inert}
            onClick={() => { if (!inert) onClick(); }}
            className={`flex-shrink-0 inline-flex items-center gap-1.5 h-[28px] px-3 rounded-[6px] text-[12px] font-medium transition-opacity duration-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[--accent] ${
                inert ? 'cursor-default' : 'cursor-pointer hover:opacity-90'
            }`}
            style={{
                background: loading ? 'var(--bg-active)' : 'var(--accent)',
                color: loading ? 'var(--text-muted)' : 'var(--accent-fg)',
                opacity: disabled && !loading ? 0.5 : 1,
            }}
        >
            {loading
                ? <IconLoader2 size={13} aria-hidden="true" className="motion-safe:animate-spin motion-reduce:animate-none" />
                : <IconDownload size={13} aria-hidden="true" />}
            Import
        </button>
    );
};

export default ImportButton;
