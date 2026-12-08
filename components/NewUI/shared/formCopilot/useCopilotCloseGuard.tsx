/**
 * useCopilotCloseGuard — keeps AI builder work from vanishing on an accidental close.
 *
 * Returns the two CreationModalShell props plus the dialog to render beside it:
 *   • escapeGuard   — Escape while the AI is writing stops the reply instead of closing.
 *   • onBeforeClose — when AI changes are applied and unsaved, asks first
 *                     ("Discard changes from the AI builder?"). Resolves false to stay open.
 *
 * The ConfirmDialog portals to document.body at z-index 10000 and consumes Escape with
 * stopImmediatePropagation, so the shell behind it does not close too.
 */

import React, { useCallback, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/NewUI/shared/ConfirmDialog';
import type { UseFormCopilot } from './useFormCopilot';

export interface CopilotCloseGuard {
    escapeGuard: () => boolean;
    onBeforeClose: () => boolean | Promise<boolean>;
    /** Ask the same question for close paths outside the shell (e.g. switching tasks). */
    confirmDiscard: () => Promise<boolean>;
    dialog: React.ReactNode;
}

export function useCopilotCloseGuard(copilot: UseFormCopilot, enabled: boolean): CopilotCloseGuard {
    const [open, setOpen] = useState(false);
    const resolveRef = useRef<((ok: boolean) => void) | null>(null);
    const copilotRef = useRef(copilot);
    copilotRef.current = copilot;

    const settle = useCallback((ok: boolean) => {
        setOpen(false);
        const r = resolveRef.current;
        resolveRef.current = null;
        r?.(ok);
    }, []);

    const confirmDiscard = useCallback((): Promise<boolean> => {
        const c = copilotRef.current;
        if (!enabled || (!c.hasUnsavedAiChanges && !c.isStreaming)) return Promise.resolve(true);
        resolveRef.current?.(false);
        return new Promise<boolean>((resolve) => {
            resolveRef.current = (ok) => {
                if (ok) copilotRef.current.stop();
                resolve(ok);
            };
            setOpen(true);
        });
    }, [enabled]);

    const escapeGuard = useCallback(() => {
        if (enabled && copilotRef.current.isStreaming) {
            copilotRef.current.stop();
            return true;
        }
        return false;
    }, [enabled]);

    const dialog = (
        <ConfirmDialog
            isOpen={open}
            title="Discard changes from the AI builder?"
            message="The AI filled in parts of this form and they haven’t been saved. If you close now, those changes and the chat are lost."
            confirmLabel="Discard"
            cancelLabel="Keep editing"
            variant="warning"
            onConfirm={() => settle(true)}
            onCancel={() => settle(false)}
        />
    );

    return { escapeGuard, onBeforeClose: confirmDiscard, confirmDiscard, dialog };
}
