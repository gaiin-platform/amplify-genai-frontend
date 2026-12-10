/**
 * RichComposer — a contentEditable-based composer that supports inline code blocks.
 *
 * Behaviour:
 *   - Normal text input: works exactly like a textarea
 *   - Three backticks (```) + Shift+Enter → inserts a full-width code block between
 *     the current text and a continuation line (matches the screenshot reference)
 *   - Enter (no shift) → calls onSend with the full markdown string
 *   - Shift+Enter inside normal text → newline
 *   - Shift+Enter inside a code block → newline inside the block
 *   - Escape while inside a code block → moves cursor to the line after the block
 *   - Paste → strips rich formatting, inserts plain text
 *
 * Output (getMarkdown): converts the DOM back to a markdown string:
 *   - Regular divs → their text
 *   - .rich-code-block divs → wrapped in ``` ... ```
 *
 * This is a REUSABLE component — used by NewHome; can be used anywhere a
 * markdown-aware composer is needed.
 */
import React, {
  useRef,
  useState,
  useEffect,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from 'react';
import { EDITOR_LINE_PX } from './composerLayout';

// ── Constants ──────────────────────────────────────────────────────────────
const CODE_BLOCK_CLS = 'rich-code-block';
const ZWS = '​'; // zero-width space used to anchor cursor inside empty blocks

/**
 * 4,000 characters — see attachmentTypes.ts PASTE_AS_FILE_THRESHOLD for rationale.
 * Intentionally duplicated here so RichComposer has zero dependency on the attachment
 * system; the parent wires them together via the onLargePaste prop.
 */
const PASTE_AS_FILE_THRESHOLD = 4_000;

// ── Types ──────────────────────────────────────────────────────────────────

export interface RichComposerHandle {
  clear: () => void;
  focus: () => void;
  getValue: () => string;
  /** Snapshot the editor's raw HTML for later restoration (e.g. cancel-pending-send). */
  getHTML: () => string;
  /** Restore a previously-snapshotted HTML state. */
  setHTML: (html: string) => void;
  /** Append plain text as composer content without invoking clipboard paste handling. */
  appendText: (text: string) => void;
  /**
   * Replace the content with a markdown string (the format getValue returns): lines become
   * text, ``` fenced sections become code blocks. The DOM is built from text nodes only, so
   * markup in the string stays inert text. Fires onChange but never onSend.
   */
  setText: (markdown: string) => void;
}

interface RichComposerProps {
  onSend: (markdown: string) => boolean | void;
  /** Called every time the content changes (with the current raw text value) */
  onChange?: (value: string) => void;
  /**
   * Called when the user pastes text that exceeds PASTE_AS_FILE_THRESHOLD (4,000 chars).
   * When this fires, the composer is NOT updated — the text is intercepted and the parent
   * should convert it to an attachment card (spec §6).
   */
  onLargePaste?: (text: string) => void;
  /**
   * Called when the user pastes an image (any clipboard item with type starting 'image/').
   * The composer never tries to insert image data as text — always intercepted and forwarded.
   */
  onImagePaste?: (file: File) => void;
  placeholder?: string;
  /** Additional className for the editable div */
  editorClassName?: string;
  /** Additional className for the wrapper around the editor. */
  rootClassName?: string;
  /**
   * Keep up to this many lines visible when a height-capped parent squeezes the
   * composer (the editor then scrolls). The floor is `min(lines, actual lines)`,
   * so an empty or short editor stays exactly as tall as its text — it never
   * reserves empty space. Omit for no floor.
   */
  minVisibleLines?: number;
  /**
   * Reports the editor's full content height (px) whenever the text or its
   * width changes — whether or not the editor is currently squeezed. Parents
   * use it to size a card-level floor that matches {@link minVisibleLines}.
   */
  onContentHeightChange?: (px: number) => void;
  /** Fires when the editor's scroll position leaves/returns to the top (drives the attachment-row divider). */
  onScrolledChange?: (scrolled: boolean) => void;
  autoFocus?: boolean;
  /**
   * When true, Enter sends even if the editor's own text is empty — e.g. the
   * user pasted a large block that became an attachment chip and typed nothing
   * else. The parent owns this state; RichComposer just acts on it.
   */
  hasExternalContent?: boolean;
}

// ── Helpers ────────────────────────────────────────────────────────────────

/** Walk a node up to (but not including) rootNode, return first ancestor matching predicate */
function findAncestor(
  node: Node | null,
  rootNode: Node,
  predicate: (n: Node) => boolean
): HTMLElement | null {
  let cur = node;
  while (cur && cur !== rootNode) {
    if (predicate(cur)) return cur as HTMLElement;
    cur = cur.parentNode;
  }
  return null;
}

/** Find the direct child of editor that contains (or is) `node` */
function topLevelChild(node: Node | null, editor: HTMLElement): Node | null {
  let cur = node;
  while (cur && cur.parentNode !== editor) {
    cur = cur.parentNode;
  }
  return cur;
}

/** Extract markdown from the editor's current DOM.
 *  Three node kinds:
 *  - .rich-code-block div  → ```\ncontent\n```
 *  - any other div         → its innerText (may span multiple lines via \n)
 *  - bare text node        → its textContent (occurs when user hasn't triggered a block yet)
 */
function domToMarkdown(editor: HTMLElement): string {
  const parts: string[] = [];
  const clean = (s: string) => s.replace(new RegExp(ZWS, 'g'), '');

  editor.childNodes.forEach((node) => {
    if (node instanceof HTMLElement && node.classList.contains(CODE_BLOCK_CLS)) {
      // Drop one trailing newline (a just-typed Shift+Enter) so the closing
      // fence doesn't land after a spurious blank line.
      const content = clean(node.innerText || '').replace(/\n$/, '');
      parts.push('```\n' + content + '\n```');
    } else if (node instanceof HTMLElement) {
      // innerText handles nested <br> → '\n' correctly
      const text = clean(node.innerText || '');
      if (text) parts.push(text);
    } else if (node.nodeType === Node.TEXT_NODE) {
      const text = clean(node.textContent || '');
      if (text) parts.push(text);
    }
  });

  return parts.join('\n').trim();
}

/**
 * Build editor DOM from a markdown string (inverse of domToMarkdown). Everything is
 * created with createElement/createTextNode, so the string is never parsed as HTML.
 * A ``` line with a later closing ``` line becomes a code block; an unclosed one stays text.
 */
function markdownToNodes(markdown: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let textLines: string[] = [];
  const flushText = () => {
    if (textLines.length === 0) return;
    const div = document.createElement('div');
    textLines.forEach((line, index) => {
      if (index > 0) div.appendChild(document.createElement('br'));
      if (line) div.appendChild(document.createTextNode(line));
    });
    frag.appendChild(div);
    textLines = [];
  };
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '```') {
      const close = lines.findIndex((line, j) => j > i && line.trim() === '```');
      if (close !== -1) {
        flushText();
        const block = document.createElement('div');
        block.className = CODE_BLOCK_CLS;
        block.setAttribute('spellcheck', 'false');
        block.setAttribute('data-placeholder', 'Type code here…');
        block.textContent = ZWS + lines.slice(i + 1, close).join('\n');
        frag.appendChild(block);
        i = close;
        continue;
      }
    }
    textLines.push(lines[i]);
  }
  flushText();
  return frag;
}

/** Place cursor at the end of `el` */
function setCursorAtEnd(el: Node) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  let n: Node | null;
  while ((n = walker.nextNode())) last = n as Text;
  if (last) {
    range.setStart(last, last.length);
  } else {
    range.setStart(el, el.childNodes.length);
  }
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Place cursor at the start of `el` */
function setCursorAtStart(el: Node) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  // If element is empty or only has a <br>, place cursor at position 0 in the element
  const firstChild = el.firstChild;
  if (firstChild && firstChild.nodeType === Node.TEXT_NODE) {
    range.setStart(firstChild, 0);
  } else {
    range.setStart(el, 0);
  }
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Get text on the current line before the cursor (within a text node) */
function lineBeforeCursor(range: Range): string {
  const { startContainer, startOffset } = range;
  if (startContainer.nodeType !== Node.TEXT_NODE) return '';
  const text = startContainer.textContent ?? '';
  const before = text.slice(0, startOffset);
  const nlIdx = before.lastIndexOf('\n');
  return nlIdx >= 0 ? before.slice(nlIdx + 1) : before;
}

const isCodeBlock = (n: Node): boolean =>
  n instanceof HTMLElement && n.classList.contains(CODE_BLOCK_CLS);

/**
 * Insert plain text (newlines included) at the caret as a raw text node.
 *
 * Every multi-line edit inside a code block goes through here. The browser's
 * own handling of Enter / Shift+Enter / multi-line `insertText` in a
 * contentEditable *splits the block element* and clones its class onto each
 * fragment — which is how one block turned into many one-line blocks. The
 * block is `white-space: pre-wrap`, so a literal "\n" in a text node renders
 * and round-trips through `innerText` as a real line break.
 */
function insertTextInBlock(range: Range, sel: Selection, text: string) {
  const normalized = text.replace(/\r\n?/g, '\n');
  if (!range.collapsed) range.deleteContents();
  const tn = document.createTextNode(normalized);
  range.insertNode(tn);

  // pre-wrap collapses a trailing newline at the very end of a block, so the
  // caret would not visibly drop to the new line. Anchor it with a ZWS (which
  // domToMarkdown strips) placed *after* the caret so Backspace removes the
  // newline in one press.
  if (normalized.endsWith('\n')) {
    let after = '';
    for (let n = tn.nextSibling; n; n = n.nextSibling) after += n.textContent ?? '';
    if (after === '') tn.after(document.createTextNode(ZWS));
  }

  range.setStartAfter(tn);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

// ── Component ──────────────────────────────────────────────────────────────

export const RichComposer = forwardRef<RichComposerHandle, RichComposerProps>(
  ({ onSend, onChange, onLargePaste, onImagePaste, placeholder = 'Ask anything…', editorClassName = '', rootClassName = '', minVisibleLines, onContentHeightChange, onScrolledChange, autoFocus = false, hasExternalContent = false }, ref) => {
    const editorRef = useRef<HTMLDivElement>(null);
    const scrolledRef = useRef(false);
    const handleScroll = useCallback(
      (e: React.UIEvent<HTMLDivElement>) => {
        const scrolled = e.currentTarget.scrollTop > 0;
        if (scrolled === scrolledRef.current) return;
        scrolledRef.current = scrolled;
        onScrolledChange?.(scrolled);
      },
      [onScrolledChange],
    );
    const [hasContent, setHasContent] = useState(false);

    // Full content height of the editor (scrollHeight is the unsqueezed height).
    const [contentHeight, setContentHeight] = useState(EDITOR_LINE_PX);
    const onContentHeightChangeRef = useRef(onContentHeightChange);
    onContentHeightChangeRef.current = onContentHeightChange;
    useEffect(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const measure = () => {
        const h = editor.scrollHeight;
        setContentHeight((prev) => (prev === h ? prev : h));
      };
      measure();
      // Text edits (typing, paste, code blocks, imperative setHTML/clear) and
      // width changes (re-wrapping) both alter the content height.
      const mo = new MutationObserver(measure);
      mo.observe(editor, { childList: true, subtree: true, characterData: true });
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
      ro?.observe(editor);
      return () => {
        mo.disconnect();
        ro?.disconnect();
      };
    }, []);
    useEffect(() => {
      onContentHeightChangeRef.current?.(contentHeight);
    }, [contentHeight]);

    // Keep imperative updates on the same state/change path as user input. This
    // deliberate insertion does not dispatch a paste event or run paste thresholds.
    // Keep the caret line visible when the editor is a capped, scrolling box.
    // Browsers only do this natively for some edits (not Enter on a trailing
    // empty line, not programmatic insertion), so do it explicitly.
    const scrollCaretIntoView = useCallback(() => {
      const editor = editorRef.current;
      const sel = window.getSelection();
      if (!editor || !sel || !sel.rangeCount) return;
      if (editor.scrollHeight <= editor.clientHeight) return;
      const range = sel.getRangeAt(0);
      if (!editor.contains(range.endContainer)) return;
      let rect: DOMRect | undefined = range.getClientRects()[0] ?? range.getBoundingClientRect();
      if (!rect || (rect.height === 0 && rect.top === 0)) {
        // A collapsed range on an empty line reports an empty rect — use its element.
        const node = range.endContainer;
        const el = node instanceof HTMLElement ? node : node.parentElement;
        if (!el) return;
        rect = el.getBoundingClientRect();
      }
      const box = editor.getBoundingClientRect();
      const pad = 4;
      if (rect.bottom > box.bottom - pad) {
        editor.scrollTop += rect.bottom - box.bottom + pad;
      } else if (rect.top < box.top + pad) {
        editor.scrollTop -= box.top - rect.top + pad;
      }
    }, []);

    const updateHasContent = useCallback(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const text = (editor.textContent ?? '').replace(new RegExp(ZWS, 'g'), '').trim();
      setHasContent(text.length > 0);
      onChange?.(text);

      const lastChild = editor.lastChild;
      if (lastChild instanceof HTMLElement && lastChild.classList.contains(CODE_BLOCK_CLS)) {
        const newLine = document.createElement('div');
        newLine.innerHTML = '<br>';
        editor.appendChild(newLine);
      }
      scrollCaretIntoView();
    }, [onChange, scrollCaretIntoView]);

    // Expose imperative handle so parent can clear/focus/get value
    useImperativeHandle(ref, () => ({
      clear: () => {
        if (editorRef.current) {
          editorRef.current.innerHTML = '';
          setHasContent(false);
          onChange?.('');
        }
      },
      focus: () => editorRef.current?.focus(),
      getValue: () => (editorRef.current ? domToMarkdown(editorRef.current) : ''),
      getHTML: () => editorRef.current?.innerHTML ?? '',
      setHTML: (html: string) => {
        if (editorRef.current) {
          editorRef.current.innerHTML = html;
          const t = (editorRef.current.textContent ?? '').replace(new RegExp(ZWS, 'g'), '').trim();
          setHasContent(t.length > 0);
          onChange?.(t);
        }
      },
      setText: (markdown: string) => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.replaceChildren(markdownToNodes(markdown));
        if (document.activeElement === editor) setCursorAtEnd(editor);
        updateHasContent();
      },
      appendText: (text: string) => {
        const editor = editorRef.current;
        if (!editor) return;
        if (!text) {
          editor.focus();
          return;
        }

        const hasPreviousText = domToMarkdown(editor).trim().length > 0;
        const addedBlock = document.createElement('div');
        if (hasPreviousText) addedBlock.appendChild(document.createElement('br'));
        text.split('\n').forEach((line, index) => {
          if (index > 0) addedBlock.appendChild(document.createElement('br'));
          if (line) addedBlock.appendChild(document.createTextNode(line));
        });
        editor.appendChild(addedBlock);
        editor.focus();
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.setStart(addedBlock, addedBlock.childNodes.length);
          range.collapse(true);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        updateHasContent();
        editor.scrollTop = editor.scrollHeight;
      },
    }));

    // Auto-focus on mount
    useEffect(() => {
      if (autoFocus) editorRef.current?.focus();
    }, [autoFocus]);

    // Keep track of whether editor has visible content (for placeholder visibility)
    // Also fires the optional onChange callback so parents can react to content changes.
    // ── Paste: strip formatting; intercept large pastes + images (spec §6) ──
    const handlePaste = useCallback((e: React.ClipboardEvent<HTMLDivElement>) => {
      // 1. Check clipboard items for image data first
      if (onImagePaste) {
        const items = Array.from(e.clipboardData.items);
        const imageItem = items.find((item) => item.type.startsWith('image/'));
        if (imageItem) {
          e.preventDefault();
          const file = imageItem.getAsFile();
          if (file) onImagePaste(file);
          return;
        }
      }

      const text = e.clipboardData.getData('text/plain');

      // 2. Large-paste interception: measure BEFORE inserting (spec §6.1)
      if (onLargePaste && text.length >= PASTE_AS_FILE_THRESHOLD) {
        e.preventDefault(); // never let the text land in the textarea
        onLargePaste(text);
        return;
      }

      // 3. Normal paste: strip rich formatting, insert plain text
      e.preventDefault();

      // When inside a code block, insert directly as a text node so that
      // newlines stay within the block (pre-wrap renders them correctly).
      // execCommand('insertText') can cause Chrome to split the block element
      // on newlines and clone the rich-code-block class onto each fragment.
      const sel = window.getSelection();
      if (sel && sel.rangeCount && editorRef.current) {
        const range = sel.getRangeAt(0);
        const inBlock = findAncestor(
          range.startContainer,
          editorRef.current,
          (n) => n instanceof HTMLElement && (n as HTMLElement).classList.contains(CODE_BLOCK_CLS)
        );
        if (inBlock) {
          insertTextInBlock(range, sel, text);
          updateHasContent();
          return;
        }
      }

      document.execCommand('insertText', false, text);
      updateHasContent();
    }, [updateHasContent, onLargePaste, onImagePaste]);

    // ── Insert code block ──────────────────────────────────────────────────
    // SURGICAL approach — never rebuild the entire DOM.
    // Only modifies the current line and inserts two new nodes after it.
    // This preserves all existing code blocks and surrounding text untouched.
    //
    // Steps:
    //   1. Strip the trailing ``` from the current text node
    //   2. Find (or create) the top-level block containing the cursor
    //   3. Wrap bare text nodes in a <div> so we have a stable insertion anchor
    //   4. Insert [div.rich-code-block] immediately after the current line
    //   5. Insert an empty [div] continuation line after the code block
    //   6. Place cursor inside the code block
    const insertCodeBlock = useCallback((range: Range) => {
      const editor = editorRef.current;
      if (!editor) return;
      const sel = window.getSelection();
      if (!sel) return;

      const { startContainer, startOffset } = range;

      // --- 1. Strip the ``` from the text node in place ---
      if (startContainer.nodeType === Node.TEXT_NODE) {
        const tn = startContainer as Text;
        const before = tn.textContent?.slice(0, startOffset) ?? '';
        const after  = tn.textContent?.slice(startOffset) ?? '';
        // Remove trailing ``` (and any spaces before the cursor)
        tn.textContent = before.replace(/```\s*$/, '').trimEnd() + after;
      }

      // --- 2. Find the top-level child of editor holding the cursor ---
      const rawTop = topLevelChild(startContainer, editor);

      // --- 3. Ensure we have a proper block-level element as anchor ---
      // If it's a bare text node at the root, wrap it in a <div> first.
      let currentLine: HTMLElement;
      if (rawTop && rawTop.nodeType === Node.TEXT_NODE) {
        const wrapper = document.createElement('div');
        editor.insertBefore(wrapper, rawTop);
        wrapper.appendChild(rawTop);
        currentLine = wrapper;
      } else if (rawTop instanceof HTMLElement) {
        currentLine = rawTop;
      } else {
        // Fallback: append a new empty div
        const wrapper = document.createElement('div');
        wrapper.innerHTML = '<br>';
        editor.appendChild(wrapper);
        currentLine = wrapper;
      }

      // --- 4. Build the code block ---
      const codeBlock = document.createElement('div');
      codeBlock.className = CODE_BLOCK_CLS;
      codeBlock.setAttribute('spellcheck', 'false');
      codeBlock.setAttribute('data-placeholder', 'Type code here…');
      codeBlock.textContent = ZWS;

      // --- 5. Insert an empty continuation line after the code block ---
      const afterDiv = document.createElement('div');
      afterDiv.innerHTML = '<br>';

      // Insert the code block: if the current line was ONLY the ``` trigger
      // (now empty after stripping), replace it directly so there is no extra
      // blank line above the code block. Otherwise the line had real content
      // before the ``` — keep it and insert the code block after it.
      const lineText = (currentLine.textContent ?? '').replace(new RegExp(ZWS, 'g'), '').trim();
      if (!lineText) {
        currentLine.replaceWith(codeBlock);
      } else {
        currentLine.after(codeBlock);
      }
      codeBlock.after(afterDiv);

      // --- 6. Place cursor inside the code block (after the ZWS) ---
      const newRange = document.createRange();
      const firstChild = codeBlock.firstChild;
      if (firstChild?.nodeType === Node.TEXT_NODE) {
        newRange.setStart(firstChild, 1); // skip the ZWS anchor
      } else {
        newRange.setStart(codeBlock, 0);
      }
      newRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(newRange);

      updateHasContent();
    }, [updateHasContent]);

    // ── Move cursor after a code block (Escape) ────────────────────────────
    const escapCodeBlock = useCallback((block: HTMLElement) => {
      const sel = window.getSelection();
      if (!sel) return;

      // Use the existing sibling after the block or create one
      let target = block.nextSibling as HTMLElement | null;
      if (!target || (target instanceof HTMLElement && target.classList.contains(CODE_BLOCK_CLS))) {
        const newLine = document.createElement('div');
        newLine.innerHTML = '<br>';
        block.after(newLine);
        target = newLine;
      }

      setCursorAtStart(target);
    }, []);

    // ── keydown handler ────────────────────────────────────────────────────
    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return;
        const range = sel.getRangeAt(0);

        // --- Backspace: remove an empty code block on the first press ---
        if (e.key === 'Backspace') {
          const editor = editorRef.current!;

          // Case A: cursor is inside an empty code block — remove the whole block.
          const block = findAncestor(
            range.startContainer,
            editor,
            (n) => n instanceof HTMLElement && (n as HTMLElement).classList.contains(CODE_BLOCK_CLS)
          );
          if (block) {
            const content = (block.textContent ?? '').replace(new RegExp(ZWS, 'g'), '').trim();
            if (!content) {
              e.preventDefault();
              const prev = block.previousSibling;
              block.remove();
              if (prev) setCursorAtEnd(prev);
              updateHasContent();
              return;
            }
          }

        }

        // --- Escape: exit code block ---
        if (e.key === 'Escape') {
          const block = findAncestor(
            range.startContainer,
            editorRef.current!,
            (n) => n instanceof HTMLElement && (n as HTMLElement).classList.contains(CODE_BLOCK_CLS)
          );
          if (block) {
            e.preventDefault();
            escapCodeBlock(block);
          }
          return;
        }

        // --- Enter (no Shift): send ---
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const editor = editorRef.current;
          if (!editor) return;
          const md = domToMarkdown(editor);
          // Allow send when the editor has typed text OR when the parent reports
          // external content (e.g. a pasted-text attachment chip) — in that case
          // the editor itself is empty but there is still something to send.
          if (md.trim() || hasExternalContent) {
            const didSend = onSend(md);
            if (didSend !== false) {
              editor.innerHTML = '';
              setHasContent(false);
            }
          }
          return;
        }

        // --- Shift+Enter ---
        if (e.key === 'Enter' && e.shiftKey) {
          // If already inside a code block, allow native newline
          const inBlock = findAncestor(
            range.startContainer,
            editorRef.current!,
            (n) => n instanceof HTMLElement && (n as HTMLElement).classList.contains(CODE_BLOCK_CLS)
          );
          if (inBlock) {
            // Don't leave this to the browser: it splits the block (see insertTextInBlock).
            e.preventDefault();
            insertTextInBlock(range, sel, '\n');
            updateHasContent();
            return;
          }

          // Check if current line ends with ``` (may have text before the backticks)
          const lineBefore = lineBeforeCursor(range);
          if (lineBefore.trimEnd().endsWith('```')) {
            e.preventDefault();
            insertCodeBlock(range);
            return;
          }

          // Normal shift+enter: let browser insert a newline
          return;
        }
      },
      [onSend, insertCodeBlock, escapCodeBlock, hasExternalContent, updateHasContent]
    );

    // Safety net for paths that bypass keydown/paste (IME, context-menu paste,
    // drag-drop, mobile keyboards): any paragraph/line-break/text insertion
    // inside a code block is redirected to a plain text-node insert so the
    // browser never splits the block.
    useEffect(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const onBeforeInput = (ev: InputEvent) => {
        const t = ev.inputType;
        const isBreak = t === 'insertParagraph' || t === 'insertLineBreak';
        const isText =
          (t === 'insertText' || t === 'insertFromPaste' || t === 'insertFromDrop') &&
          typeof ev.data === 'string' && ev.data.includes('\n');
        if (!isBreak && !isText) return;
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return;
        const range = sel.getRangeAt(0);
        if (!findAncestor(range.startContainer, editor, isCodeBlock)) return;
        ev.preventDefault();
        insertTextInBlock(range, sel, isBreak ? '\n' : (ev.data as string));
        updateHasContent();
      };
      editor.addEventListener('beforeinput', onBeforeInput);
      return () => editor.removeEventListener('beforeinput', onBeforeInput);
    }, [updateHasContent]);

    return (
      // Flex column with min-h-0 so a height-capped parent can shrink the editor
      // (which then scrolls internally) instead of the card growing past the viewport.
      <div
        className={`relative flex flex-col min-h-[1.5em] ${rootClassName}`}
        style={
          minVisibleLines
            ? { minHeight: Math.min(contentHeight, minVisibleLines * EDITOR_LINE_PX) }
            : undefined
        }
      >
        {/* Placeholder — shown when editor is empty */}
        {!hasContent && (
          <div
            className="absolute top-0 left-0 right-0 pointer-events-none select-none
                       text-[16px] leading-[1.5] text-[--text-muted]"
            aria-hidden="true"
          >
            {placeholder}
          </div>
        )}

        {/* The actual editable surface */}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          onKeyDown={handleKeyDown}
          onInput={updateHasContent}
          onScroll={handleScroll}
          onKeyUp={(e) => {
            // Arrow/Page/Home/End move the caret without an input event.
            if (/^(Arrow|Page|Home|End)/.test(e.key)) scrollCaretIntoView();
          }}
          onPaste={handlePaste}
          spellCheck
          className={`outline-none text-[16px] leading-[1.5] text-[--text-primary]
                      min-h-[1.5em] break-words overflow-y-auto ${editorClassName}`}
          aria-multiline="true"
          aria-label="Message input"
          role="textbox"
        />

        {/* Scoped styles for code blocks rendered inside this editor */}
        <style>{`
          .${CODE_BLOCK_CLS} {
            display: block;
            background: var(--bg-active, #3A3A38);
            border-radius: 8px;
            padding: 10px 14px;
            margin: 8px 0;       /* spacing above and below so it doesn't touch adjacent lines */
            font-family: 'Menlo', 'Monaco', 'Courier New', monospace;
            font-size: 13.5px;
            line-height: 1.6;
            color: var(--text-primary, #FAF9F5);
            min-height: 2em;
            white-space: pre-wrap;
            /* Wrap whole words; only split a word that can't fit on a line by itself */
            word-break: normal;
            overflow-wrap: break-word;
            cursor: text;
            position: relative;
          }
          .${CODE_BLOCK_CLS}:empty::before,
          .${CODE_BLOCK_CLS}:has(> br:only-child)::before {
            content: attr(data-placeholder);
            color: var(--text-muted, #8A8780);
            pointer-events: none;
            position: absolute;
            top: 10px;
            left: 14px;
          }
          /* Light mode override */
          :root:not(.dark) .${CODE_BLOCK_CLS} {
            background: var(--bg-active, #e2e2e0);
          }
        `}</style>
      </div>
    );
  }
);

RichComposer.displayName = 'RichComposer';
export default RichComposer;
