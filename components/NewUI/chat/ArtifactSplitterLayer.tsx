/**
 * ArtifactSplitterLayer — draggable vertical divider between the chat column
 * and the artifact panel column.
 *
 * Layout model (post-rewrite):
 *   The CSS grid is `minmax(480px, 1fr)  var(--nui-panel-w, 50%)`.
 *   The RIGHT column (panel) has an explicit width; the LEFT column (chat)
 *   fills the remainder. This guarantees the panel is always anchored to the
 *   right edge and the chat column never collapses below its minimum.
 *
 * CSS variable written on the shell element (the only one):
 *   --nui-panel-w       right-column width, whole device pixels, e.g. "640px"
 * The header / composer / jump-button insets are derived from it in CSS
 * (`--nui-artifact-panel-w` on .new-ui-chat-shell), so there is a single source of truth.
 *
 * Responsibilities:
 *   1. Listen for openArtifactsTrigger to show/hide.
 *   2. On open: read stored ratio from localStorage, compute pixel width, apply.
 *   3. Drag via Pointer Capture API (no global event listeners).
 *      Drag-right = narrower panel (less `--nui-panel-w`).
 *      Drag-left  = wider panel   (more `--nui-panel-w`).
 *   4. Clamp: panel ≥ MIN_PANEL_WIDTH, chat ≥ MIN_CHAT_WIDTH.
 *   5. ResizeObserver on the shell: re-clamp on window resize using stored ratio.
 *   6. Double-click: reset to 50/50, store ratio 0.5.
 *   7. Keyboard: Tab-focusable, Left/Right arrows ± KEYBOARD_STEP_PX.
 *   8. Set data-resizing="true" on shell during drag so CSS disables iframes.
 *   9. Hide in fullscreen mode.
 */

import React, {
  MutableRefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { snapToDevicePixel } from './artifactPanelWidth';

// ── Constants ────────────────────────────────────────────────────────────────
/** Minimum width of the left (chat) column in pixels. */
const MIN_CHAT_WIDTH = 480;
/** Minimum width of the right (artifact panel) column in pixels. */
const MIN_PANEL_WIDTH = 400;
/** localStorage key for the persisted panel ratio (0.0–1.0). */
const STORAGE_KEY = 'nui-artifact-panel-ratio';
/** Default panel ratio when no stored value exists. */
const DEFAULT_RATIO = 0.5;
/** Arrow-key step size in pixels. */
const KEYBOARD_STEP_PX = 24;

interface Props {
  shellRef: MutableRefObject<HTMLDivElement | null>;
}

export const ArtifactSplitterLayer: React.FC<Props> = ({ shellRef }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Tracks the current ratio without causing re-renders on every frame.
  const panelRatioRef = useRef(DEFAULT_RATIO);

  // Whether a drag is in progress. A ref (not just `isDragging` state) so the teardown paths
  // (pointer up / cancel / lost capture / unmount) are idempotent and never act on stale closures.
  const draggingRef = useRef(false);

  // Drag start state
  const dragStartXRef = useRef(0);
  const dragStartPanelWRef = useRef(0);

  // ── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Clamp panelPx to [MIN_PANEL_WIDTH, totalWidth − MIN_CHAT_WIDTH], snap it to whole
   * device pixels and write --nui-panel-w onto the shell synchronously.
   */
  const applySplit = useCallback(
    (panelPx: number) => {
      const shell = shellRef.current;
      if (!shell) return;
      const totalWidth = shell.clientWidth;
      const clamped = snapToDevicePixel(
        Math.max(MIN_PANEL_WIDTH, Math.min(totalWidth - MIN_CHAT_WIDTH, panelPx)),
        window.devicePixelRatio,
      );
      panelRatioRef.current = clamped / totalWidth;
      shell.style.setProperty('--nui-panel-w', `${clamped}px`);
    },
    [shellRef],
  );

  /** Returns the current panel width in pixels from the CSS variable. */
  const getCurrentPanelW = useCallback((): number => {
    const shell = shellRef.current;
    if (!shell) return 0;
    const raw = shell.style.getPropertyValue('--nui-panel-w');
    if (raw) return parseFloat(raw);
    return shell.clientWidth * panelRatioRef.current;
  }, [shellRef]);

  // ── Open / close ──────────────────────────────────────────────────────────

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.isOpen === false) setIsOpen(false);
      else if (detail?.isOpen === true) setIsOpen(true);
    };
    window.addEventListener('openArtifactsTrigger', handler);
    return () => window.removeEventListener('openArtifactsTrigger', handler);
  }, []);

  // On open: read stored ratio and apply
  useEffect(() => {
    if (!isOpen) {
      // Clean up on close
      const shell = shellRef.current;
      if (shell) {
        shell.style.removeProperty('--nui-panel-w');
      }
      return;
    }

    // Read stored ratio or default
    let ratio = DEFAULT_RATIO;
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored !== null) {
        const parsed = parseFloat(stored);
        if (isFinite(parsed) && parsed > 0 && parsed < 1) ratio = parsed;
      }
    } catch {
      /* localStorage unavailable */
    }
    panelRatioRef.current = ratio;

    // Apply after one RAF so the shell has its final clientWidth
    const raf = requestAnimationFrame(() => {
      const shell = shellRef.current;
      if (!shell) return;
      applySplit(ratio * shell.clientWidth);
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen, shellRef, applySplit]);

  // ── Fullscreen detection ──────────────────────────────────────────────────

  useEffect(() => {
    if (!isOpen) return;
    const check = () => {
      const panel = document.getElementById('artifactsTab');
      setIsFullscreen(panel?.hasAttribute('data-artifact-fullscreen') ?? false);
    };
    check();
    const observer = new MutationObserver(check);
    const panel = document.getElementById('artifactsTab');
    if (panel) observer.observe(panel, { attributes: true, attributeFilter: ['data-artifact-fullscreen'] });
    return () => observer.disconnect();
  }, [isOpen]);

  // ── ResizeObserver: re-clamp on window / shell resize ────────────────────

  useEffect(() => {
    if (!isOpen) return;
    const shell = shellRef.current;
    if (!shell) return;

    const clamp = () => {
      applySplit(panelRatioRef.current * shell.clientWidth);
    };

    const ro = new ResizeObserver(clamp);
    ro.observe(shell);
    return () => ro.disconnect();
  }, [isOpen, shellRef, applySplit]);

  // ── Drag — Pointer Capture API ────────────────────────────────────────────

  /**
   * Single teardown for every way a drag can end: pointer up, pointer cancel, lost pointer
   * capture (e.g. a zoom change or an interrupted gesture mid-drag), a move with no button held,
   * or the splitter unmounting. Idempotent: pointer up releases capture, which fires
   * lostpointercapture, which lands here a second time.
   */
  const endDrag = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setIsDragging(false);
    document.body.style.userSelect = '';
    shellRef.current?.removeAttribute('data-resizing');

    // Persist the ratio the user ended up with
    try {
      localStorage.setItem(STORAGE_KEY, String(panelRatioRef.current));
    } catch {
      /* localStorage unavailable */
    }
  }, [shellRef]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);

      dragStartXRef.current = e.clientX;
      dragStartPanelWRef.current = getCurrentPanelW();

      draggingRef.current = true;
      setIsDragging(true);
      document.body.style.userSelect = 'none';

      // Signal CSS to disable iframes inside the artifact panel
      shellRef.current?.setAttribute('data-resizing', 'true');
    },
    [shellRef, getCurrentPanelW],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) return;
      // No button held: the release was missed (capture lost, button released outside the window).
      if (e.buttons === 0) {
        endDrag();
        return;
      }
      const delta = e.clientX - dragStartXRef.current;
      // Drag right → chat gets wider → panel gets narrower (delta > 0 → smaller panelW)
      applySplit(dragStartPanelWRef.current - delta);
    },
    [applySplit, endDrag],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      endDrag();
    },
    [endDrag],
  );

  // The splitter renders null when the panel closes or goes fullscreen; end any drag in flight
  // so `data-resizing` and `body.userSelect` are never left behind by a removed element.
  const splitterVisible = isOpen && !isFullscreen;
  useEffect(() => {
    if (!splitterVisible) endDrag();
  }, [splitterVisible, endDrag]);
  useEffect(() => endDrag, [endDrag]);

  // ── Double-click: reset to 50/50 ─────────────────────────────────────────

  const handleDoubleClick = useCallback(() => {
    const shell = shellRef.current;
    if (!shell) return;
    panelRatioRef.current = DEFAULT_RATIO;
    applySplit(shell.clientWidth * DEFAULT_RATIO);
    try {
      localStorage.setItem(STORAGE_KEY, String(DEFAULT_RATIO));
    } catch {
      /* localStorage unavailable */
    }
  }, [shellRef, applySplit]);

  // ── Keyboard navigation ───────────────────────────────────────────────────

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const current = getCurrentPanelW();
      // ArrowLeft  → move boundary left → panel gets wider
      // ArrowRight → move boundary right → panel gets narrower
      const next = e.key === 'ArrowLeft'
        ? current + KEYBOARD_STEP_PX
        : current - KEYBOARD_STEP_PX;
      applySplit(next);
      try {
        localStorage.setItem(STORAGE_KEY, String(panelRatioRef.current));
      } catch {
        /* localStorage unavailable */
      }
    },
    [getCurrentPanelW, applySplit],
  );

  // ── Derived aria values ───────────────────────────────────────────────────

  const shell = shellRef.current;
  const totalWidth = shell?.clientWidth ?? 0;
  const panelW = getCurrentPanelW();
  const chatW = totalWidth - panelW; // aria-valuenow = chat column width

  // ── Render ────────────────────────────────────────────────────────────────

  if (!isOpen || isFullscreen) return null;

  return (
    <div
      className="new-ui-artifact-splitter"
      data-dragging={isDragging ? 'true' : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize chat and artifact panels"
      aria-valuenow={Math.round(chatW)}
      aria-valuemin={MIN_CHAT_WIDTH}
      aria-valuemax={totalWidth - MIN_PANEL_WIDTH}
      tabIndex={0}
    >
      <div className="new-ui-artifact-splitter-line" />
    </div>
  );
};

export default ArtifactSplitterLayer;
