/**
 * NewUIMessageEditor — the inline editor for a sent user message (new UI only).
 *
 * Rendered by the classic `ChatMessage` in place of `UserMessageEditor` when
 * `isNewUI` is true. It looks like the composer: a `--bg-composer` card with a
 * 1px `--border-subtle` border and 14px radius that darkens to
 * `--border-composer-active` on hover / focus-within, a borderless transparent
 * textarea, and a footer with a muted hint, a ghost Cancel and a primary
 * "Save & Submit".
 *
 * Keyboard: Esc cancels (and restores the original text), Enter saves,
 * Shift+Enter inserts a newline, IME composition is respected, and on touch
 * devices Enter inserts a newline (there is no Shift key to reach for).
 *
 * `NewUIMessageActionsLayer.retryFromUserMessageEl` drives this editor through
 * the DOM — `#editPrompt` opens it, then it reads `textarea#editResponse` and
 * clicks `button#saveTextChange`. Those ids (and `#cancelTextChange`) are a
 * contract; change them only together with that bridge.
 *
 * Props mirror `UserMessageEditor` so `ChatMessage` can swap one for the other.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import type { Message } from '@/types/chat';

/** Same user-agent test `ChatInput` uses to decide that Enter should not send. */
export const isTouchDevice = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|mobile|CriOS/i.test(
    navigator.userAgent,
  );
};

interface Props {
  message: Message;
  handleEditMessage: () => void;
  setIsEditing: (isEditing: boolean) => void;
  messageContent: string;
  setMessageContent: (content: string) => void;
}

const BUTTON_BASE =
  'h-[34px] shrink-0 rounded-[8px] px-4 text-[13.5px] font-medium focus:outline-none focus-visible:ring-2 motion-safe:transition-colors';

export const NewUIMessageEditor: React.FC<Props> = ({
  message,
  handleEditMessage,
  setIsEditing,
  messageContent,
  setMessageContent,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const [isComposing, setIsComposing] = useState(false);
  const [touch] = useState(isTouchDevice);
  const hintId = useId();

  const canSave = messageContent.trim().length > 0;

  const cancel = () => {
    setMessageContent(message.content);
    setIsEditing(false);
  };

  // Grow with the text; the `max-h-[288px]` class caps it and the textarea scrolls inside.
  // Runs on every content change so programmatic edits (Retry) resize too.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [messageContent]);

  // On open: focus with the caret at the end, and bring the footer into view
  // if a long message pushed it off-screen.
  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
    const timer = setTimeout(() => {
      const footer = footerRef.current;
      if (!footer || typeof footer.scrollIntoView !== 'function') return;
      const rect = footer.getBoundingClientRect();
      if (rect.top >= 0 && rect.bottom <= window.innerHeight) return;
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      footer.scrollIntoView({
        behavior: reduceMotion ? 'auto' : 'smooth',
        block: 'nearest',
        inline: 'nearest',
      });
    }, 100);
    return () => clearTimeout(timer);
  }, []);

  const composing = (e: React.KeyboardEvent) =>
    isComposing || e.nativeEvent.isComposing || e.keyCode === 229;

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || touch || composing(e)) return;
    e.preventDefault();
    if (canSave) handleEditMessage();
  };

  // Esc lives on the card, not the textarea, so it also works with focus on a button.
  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || composing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };

  return (
    <div
      className="new-ui-message-editor flex w-full flex-col rounded-[14px] border border-[color:var(--border-subtle)] bg-[color:var(--bg-composer)] hover:border-[color:var(--border-composer-active)] focus-within:border-[color:var(--border-composer-active)] motion-safe:transition-colors"
      onKeyDown={handleCardKeyDown}
    >
      <textarea
        ref={textareaRef}
        id="editResponse"
        aria-label="Edit message"
        aria-describedby={touch ? undefined : hintId}
        rows={1}
        className="block max-h-[288px] w-full resize-none overflow-y-auto whitespace-pre-wrap border-0 bg-transparent px-4 pb-1 pt-3.5 text-[color:var(--text-primary)] outline-none focus:outline-none focus:ring-0"
        style={{
          fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
          fontSize: 16,
          lineHeight: 1.65,
        }}
        value={messageContent}
        onChange={(e) => setMessageContent(e.target.value)}
        onKeyDown={handleTextareaKeyDown}
        onCompositionStart={() => setIsComposing(true)}
        onCompositionEnd={() => setIsComposing(false)}
      />

      <div ref={footerRef} className="flex items-center gap-2 px-3 pb-3 pt-1">
        {!touch && (
          <span id={hintId} className="hidden min-w-0 truncate text-[12px] text-[color:var(--text-muted)] sm:block">
            Esc to cancel · Enter to save
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            id="cancelTextChange"
            onClick={cancel}
            className={`${BUTTON_BASE} bg-transparent text-[color:var(--text-secondary)] hover:bg-[color:var(--bg-hover)] hover:text-[color:var(--text-primary)] focus-visible:ring-[color:var(--text-secondary)]`}
          >
            Cancel
          </button>
          <button
            type="button"
            id="saveTextChange"
            onClick={handleEditMessage}
            disabled={!canSave}
            className={`${BUTTON_BASE} bg-[color:var(--accent)] text-[color:var(--accent-fg)] hover:opacity-90 focus-visible:ring-[color:var(--accent)] disabled:cursor-not-allowed disabled:bg-[color:var(--bg-active)] disabled:text-[color:var(--text-muted)] disabled:hover:opacity-100`}
          >
            Save &amp; Submit
          </button>
        </div>
      </div>
    </div>
  );
};

export default NewUIMessageEditor;
