/**
 * FormCopilotPanel — the AI builder chat column shown beside a creation/edit form.
 *
 * Presentational: all behaviour comes from `useFormCopilot`. Not a normal chat —
 * nothing here touches the selected conversation or HomeContext streaming state.
 *
 * Keyboard: Enter sends, Shift+Enter adds a line. Escape while the AI is writing
 * stops the reply (the host passes `copilot.isStreaming` to the shell's
 * `escapeGuard`, so the modal stays open).
 */

import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { IconArrowBackUp, IconArrowUp, IconPlayerStopFilled, IconSparkles, IconX } from '@tabler/icons-react';
import { GeneratingSpinner } from '@/components/NewUI/shared/GeneratingSpinner';
import type { FormCopilotAdapter } from './formCopilotTypes';
import type { UseFormCopilot } from './useFormCopilot';

export interface FormCopilotPanelProps {
    adapter: FormCopilotAdapter;
    copilot: UseFormCopilot;
    onClose?: () => void;
}

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-[--accent]';

/** "accessType" → "Access type", for keys the AI sent that are not form fields. */
export const humanizeKey = (key: string): string => {
    const words = key.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase();
    return words ? words[0].toUpperCase() + words.slice(1) : key;
};

const chip: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999,
    fontSize: 11.5, lineHeight: '18px', border: '1px solid var(--border-subtle)', background: 'var(--bg-app)',
    color: 'var(--text-secondary)', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};

export const FormCopilotPanel: React.FC<FormCopilotPanelProps> = ({ adapter, copilot, onClose }) => {
    const { messages, isStreaming, send, stop, undo, resolveSuggestion, available } = copilot;
    const [draft, setDraft] = useState('');
    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const labelOf = (name: string) => adapter.fields.find((f) => f.name === name)?.label ?? humanizeKey(name);

    useEffect(() => {
        const el = listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [messages]);

    const submit = (text = draft) => {
        if (!text.trim() || isStreaming) return;
        send(text);
        setDraft('');
        inputRef.current?.focus();
    };

    return (
        <section
            aria-label="AI builder"
            style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', background: 'var(--bg-app)' }}
        >
            <header style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0 }}>
                <IconSparkles size={16} aria-hidden="true" style={{ color: 'var(--accent)' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                    <h3 style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)' }}>Build with AI</h3>
                    <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-muted)' }}>Describe what you want. You can still edit the form, and you save it yourself.</p>
                </div>
                {onClose && (
                    <button type="button" aria-label="Hide AI builder" onClick={onClose} className={FOCUS}
                        style={{ width: 28, height: 28, borderRadius: 6, border: 'none', background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                        <IconX size={16} />
                    </button>
                )}
            </header>

            <div ref={listRef} role="log" aria-live="polite" aria-label="AI builder conversation"
                style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {messages.length === 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                            {adapter.intro ?? (adapter.mode === 'create'
                                ? `Tell me what this ${adapter.objectLabel} should do and I’ll fill in the form.`
                                : `I can see the current ${adapter.objectLabel}. What would you like to change?`)}
                        </p>
                        {(adapter.starters ?? []).map((s) => (
                            <button key={s} type="button" onClick={() => submit(s)} disabled={!available} className={`${FOCUS} disabled:opacity-50`}
                                style={{ textAlign: 'left', fontSize: 12.5, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--bg-raised)', color: 'var(--text-primary)', cursor: 'pointer' }}>
                                {s}
                            </button>
                        ))}
                    </div>
                )}

                {messages.map((m) => m.role === 'user' ? (
                    <div key={m.id} style={{ alignSelf: 'flex-end', maxWidth: '88%', padding: '8px 11px', borderRadius: '12px 12px 4px 12px', background: 'var(--accent)', color: 'var(--accent-fg, #fff)', fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                        {m.content}
                    </div>
                ) : (
                    <div key={m.id} style={{ alignSelf: 'flex-start', maxWidth: '94%', minWidth: 0, padding: '8px 11px', borderRadius: '12px 12px 12px 4px', background: 'var(--bg-raised)', border: '1px solid var(--border-subtle)', color: 'var(--text-primary)', fontSize: 13, overflowWrap: 'anywhere' }}>
                        {m.content
                            ? <div className="form-copilot-md"><ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown></div>
                            : m.pending ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text-muted)' }}><GeneratingSpinner /> Thinking…</span> : null}
                        {m.pending && m.content && <span style={{ display: 'inline-flex', marginTop: 4, color: 'var(--text-muted)', fontSize: 11.5, gap: 6, alignItems: 'center' }}><GeneratingSpinner size={10} /> Writing…</span>}
                        {m.summary && <TurnChips summary={m.summary} undone={!!m.undone} labelOf={labelOf}
                            onUndo={!m.undone && m.summary.applied.length > 0 && !isStreaming ? () => undo(m.id) : undefined} />}
                        {m.suggestions && m.suggestions.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                                {m.suggestions.map((sug) => {
                                    const spec = adapter.suggestions?.find((x) => x.kind === sug.kind);
                                    return (
                                        <div key={`${sug.kind}:${sug.id}`} style={{ border: '1px solid var(--border-subtle)', borderRadius: 8, padding: '8px 10px', background: 'var(--bg-app)', opacity: sug.status === 'dismissed' ? 0.55 : 1 }}>
                                            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.3 }}>{spec?.label ?? 'Suggestion'}</div>
                                            <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)', marginTop: 2, overflowWrap: 'anywhere' }}>{sug.title}</div>
                                            {sug.detail && <div style={{ fontSize: 12, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{sug.detail}</div>}
                                            {sug.reason && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>{sug.reason}</div>}
                                            <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
                                                {sug.status === 'pending' ? (
                                                    <>
                                                        <button type="button" onClick={() => resolveSuggestion(m.id, sug.kind, sug.id, 'add')} disabled={isStreaming} className={`${FOCUS} disabled:opacity-50`}
                                                            style={{ height: 26, padding: '0 10px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: 'var(--accent-fg, #fff)', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>
                                                            Add
                                                        </button>
                                                        <button type="button" onClick={() => resolveSuggestion(m.id, sug.kind, sug.id, 'dismiss')} className={FOCUS}
                                                            style={{ height: 26, padding: '0 10px', borderRadius: 6, border: '1px solid var(--border-subtle)', background: 'transparent', color: 'var(--text-secondary)', fontSize: 12, cursor: 'pointer' }}>
                                                            Dismiss
                                                        </button>
                                                    </>
                                                ) : (
                                                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{sug.status === 'added' ? 'Added' : 'Dismissed'}</span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                        {m.error && <p role="alert" style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--text-error)' }}>{m.error}</p>}
                    </div>
                ))}
            </div>

            <form onSubmit={(e) => { e.preventDefault(); submit(); }}
                style={{ flexShrink: 0, padding: 10, borderTop: '1px solid var(--border-subtle)', display: 'flex', gap: 8, alignItems: 'flex-end' }}>
                <label htmlFor="form-copilot-input" className="sr-only">Message the AI builder</label>
                <textarea
                    id="form-copilot-input"
                    ref={inputRef}
                    rows={2}
                    value={draft}
                    disabled={!available}
                    placeholder={available ? 'Describe what you want…' : 'The AI builder isn’t available right now.'}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
                    }}
                    className={FOCUS}
                    style={{ flex: 1, minWidth: 0, resize: 'none', maxHeight: 160, borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--bg-raised)', color: 'var(--text-primary)', padding: '8px 10px', fontSize: 13, fontFamily: 'inherit' }}
                />
                {isStreaming ? (
                    <button type="button" onClick={stop} aria-label="Stop the AI reply" className={FOCUS}
                        style={{ width: 34, height: 34, borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--bg-raised)', color: 'var(--text-primary)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <IconPlayerStopFilled size={14} />
                    </button>
                ) : (
                    <button type="submit" aria-label="Send" disabled={!draft.trim() || !available} className={`${FOCUS} disabled:opacity-40`}
                        style={{ width: 34, height: 34, borderRadius: 8, border: 'none', background: 'var(--accent)', color: 'var(--accent-fg, #fff)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <IconArrowUp size={16} />
                    </button>
                )}
            </form>
        </section>
    );
};

const TurnChips: React.FC<{
    summary: NonNullable<import('./formCopilotTypes').CopilotMessage['summary']>;
    undone: boolean;
    labelOf: (f: string) => string;
    onUndo?: () => void;
}> = ({ summary, undone, labelOf, onUndo }) => {
    const rejected = Object.entries(summary.rejected);
    if (!summary.applied.length && !summary.keptUserEdit.length && !rejected.length && !summary.truncated.length) return null;
    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8, alignItems: 'center' }}>
            {summary.applied.map((f) => (
                <span key={f} style={{ ...chip, textDecoration: undone ? 'line-through' : undefined, opacity: undone ? 0.6 : 1 }}>
                    <span aria-hidden="true" style={{ color: 'var(--accent)' }}>✓</span> {labelOf(f)}
                </span>
            ))}
            {summary.keptUserEdit.map((f) => (
                <span key={`k-${f}`} style={chip} title="You edited this field, so the AI left it alone.">Kept your edit: {labelOf(f)}</span>
            ))}
            {summary.truncated.map((f) => (
                <span key={`t-${f}`} style={{ ...chip, color: 'var(--text-error)' }} title="The reply was cut off, so this field was left unchanged.">Not changed: {labelOf(f)}</span>
            ))}
            {rejected.map(([f, why]) => (
                <span key={`r-${f}`} style={{ ...chip, color: 'var(--text-error)' }} title={why}>Skipped: {labelOf(f)}</span>
            ))}
            {undone && <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Undone</span>}
            {onUndo && (
                <button type="button" onClick={onUndo} className={FOCUS}
                    style={{ ...chip, cursor: 'pointer', color: 'var(--text-primary)' }}>
                    <IconArrowBackUp size={12} aria-hidden="true" /> Undo
                </button>
            )}
        </div>
    );
};
