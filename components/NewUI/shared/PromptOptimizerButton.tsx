/**
 * PromptOptimizerButton — "Optimize" control for a text field in the new UI.
 *
 * Sends the field's text to the ADVANCED default model through
 * `utils/app/promptOptimizer#runPromptOptimizer` and replaces the text with the
 * result. Rendered only when the `promptOptimizer` feature flag is on.
 *
 * Behaviour:
 *   - Disabled while the field is empty. While a request runs it shows a spinner,
 *     is `aria-disabled`, and ignores further clicks (it keeps focus).
 *   - Any failure, including a result that lost or changed a `{{...}}` placeholder,
 *     is a toast and the same message inline beside the button (`role="alert"`),
 *     since a toast can sit behind a dialog portalled after #__next. The field is
 *     left exactly as it was. The inline message clears on the next click and
 *     when the field text changes.
 *   - If the text changed while the request ran, the result is discarded with the
 *     same toast-plus-inline message rather than overwriting the newer text.
 *   - After a replacement, "Undo" restores the previous text once and moves focus to
 *     the Optimize button (Undo unmounts). It is offered only while the field still
 *     holds the optimized text.
 *   - After unmount nothing is updated. `promptForData` takes no abort signal, so
 *     the request itself runs to completion and its result is ignored.
 */
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { IconArrowBackUp, IconWand } from '@tabler/icons-react';
import toast from 'react-hot-toast';

import HomeContext from '@/components/Home/home.context';
import { GeneratingSpinner } from '@/components/NewUI/shared/GeneratingSpinner';
import { useStableFeatureFlags } from '@/components/NewUI/shared/useStableFeatureFlags';
import { MessageType, newMessage } from '@/types/chat';
import { DefaultModels } from '@/types/model';
import { promptForData } from '@/utils/app/llm';
import { OptimizerMode, runPromptOptimizer } from '@/utils/app/promptOptimizer';

const ACCESSIBLE_NAME: Record<OptimizerMode, string> = {
  chat: 'Optimize prompt',
  assistantInstructions: 'Optimize instructions',
  promptTemplate: 'Optimize prompt template',
};

const CHANGED_WHILE_RUNNING =
  'Your text changed while it was being optimized, so the optimized version was not applied.';

const buttonClass = `
  inline-flex items-center gap-[5px] h-7 px-2.5 rounded-md flex-shrink-0
  border border-[--border-subtle] bg-transparent
  text-xs font-medium text-[--text-secondary]
  hover:bg-[--bg-hover] hover:border-[--accent] hover:text-[--text-primary]
  focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent]
  motion-safe:transition-colors
  disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent
  disabled:hover:border-[--border-subtle] disabled:hover:text-[--text-secondary]
`;

export interface PromptOptimizerButtonProps {
  /** Selects the optimizer instructions and the placeholder rules. */
  mode: OptimizerMode;
  /** The field's current text. */
  value: string;
  /** Replaces the field's text (used for the optimized text and for Undo). */
  onChange: (text: string) => void;
  /** Style for the wrapper (placement in the host's label row). */
  style?: React.CSSProperties;
}

export const PromptOptimizerButton: React.FC<PromptOptimizerButtonProps> = ({
  mode,
  value,
  onChange,
  style,
}) => {
  const featureFlags = useStableFeatureFlags();
  const {
    state: { chatEndpoint, defaultAccount },
    getDefaultModel,
  } = useContext(HomeContext);

  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<{ previous: string; applied: string } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [error, setError] = useState('');

  // Refs read inside the async handler, where render-time values are stale.
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  const valueRef = useRef(value);
  valueRef.current = value;
  const optimizeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setError('');
  }, [value]);

  // Re-armed in the effect body so StrictMode's simulated unmount does not latch it false.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const handleOptimize = useCallback(async () => {
    const original = valueRef.current;
    if (busyRef.current || !original.trim()) return;

    setError('');
    busyRef.current = true;
    setBusy(true);
    setAnnouncement('Optimizing…');

    const outcome = await runPromptOptimizer(mode, original, {
      promptForData,
      chatEndpoint,
      model: getDefaultModel(DefaultModels.ADVANCED),
      account: defaultAccount,
      makeMessage: (content) => newMessage({ role: 'user', content, type: MessageType.PROMPT }),
    });

    busyRef.current = false;
    if (!aliveRef.current) return;
    setBusy(false);

    if (!outcome.ok) {
      setAnnouncement('');
      setError(outcome.message);
      toast.error(outcome.message);
      return;
    }
    if (valueRef.current !== original) {
      setAnnouncement('');
      setError(CHANGED_WHILE_RUNNING);
      toast.error(CHANGED_WHILE_RUNNING);
      return;
    }

    onChange(outcome.text);
    setUndo({ previous: original, applied: outcome.text });
    setAnnouncement('Text optimized. Undo is available.');
  }, [mode, chatEndpoint, defaultAccount, getDefaultModel, onChange]);

  const handleUndo = () => {
    if (!undo) return;
    onChange(undo.previous);
    setUndo(null);
    setAnnouncement('Optimization undone.');
    optimizeRef.current?.focus();
  };

  if (!featureFlags.promptOptimizer) return null;

  const empty = !value.trim();
  const canUndo = !busy && undo !== null && value === undo.applied;

  return (
    <span className="inline-flex items-center gap-1.5" style={style}>
      {error && (
        <span role="alert" className="text-xs text-[#e05252] max-w-[280px]">
          {error}
        </span>
      )}
      {canUndo && (
        <button
          type="button"
          onClick={handleUndo}
          aria-label="Undo optimization"
          title="Restore the text from before optimizing"
          className={buttonClass}
        >
          <IconArrowBackUp size={13} stroke={2} aria-hidden="true" />
          Undo
        </button>
      )}
      <button
        ref={optimizeRef}
        type="button"
        onClick={handleOptimize}
        disabled={empty}
        aria-disabled={busy || empty}
        aria-busy={busy}
        aria-label={ACCESSIBLE_NAME[mode]}
        title={empty ? 'Write something to optimize first' : 'Rewrite this text so it works better with AI'}
        className={`${buttonClass} ${busy ? 'cursor-progress' : ''}`}
      >
        {busy ? (
          <span aria-hidden="true" className="inline-flex text-[--accent]">
            <GeneratingSpinner size={13} />
          </span>
        ) : (
          <IconWand size={13} stroke={2} aria-hidden="true" />
        )}
        {busy ? 'Optimizing…' : 'Optimize'}
      </button>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </span>
  );
};

export default PromptOptimizerButton;
