/**
 * ArtifactSplitterLayer — draggable vertical divider between the chat column
 * and the artifact panel column.
 *
 * Layout model (post-rewrite):
 *   The CSS grid is `minmax(min(480px, 55%), 1fr)  var(--nui-panel-w, 50%)`.
 *   The RIGHT column (panel) has an explicit width; the LEFT column (chat)
 *   fills the remainder. This guarantees the panel is always anchored to the
 *   right edge and the chat column never collapses below its minimum.
 *   The floors (480px chat / 400px panel) are capped at 55% / 45% of the shell, so they always
 *   fit. Below OVERLAY_BREAKPOINT shell width there is no second column at all: the panel is a
 *   full-screen overlay (`data-artifact-overlay` on the shell) and this splitter is hidden.
 *
 * Written on the shell element:
 *   --nui-panel-w       right-column width, whole device pixels, e.g. "640px" (not set in overlay mode)
 *   data-artifact-overlay   "true" when the shell is too narrow for two columns
 *   data-chat-col           "narrow" | "tight" when the chat column is <= 560 / 480px (compact CSS)
 * The header / composer / jump-button insets are derived from it in CSS
 * (`--nui-artifact-panel-w` on .new-ui-chat-shell), so there is a single source of truth.
 *
 * Responsibilities:
 *   1. Listen for openArtifactsTrigger to show/hide.
 *   2. On open: read stored ratio from localStorage, compute pixel width, apply.
 *   3. Drag via Pointer Capture API (no global event listeners).
 *      Drag-right = narrower panel (less `--nui-panel-w`).
 *      Drag-left  = wider panel   (more `--nui-panel-w`).
 *   4. Clamp: panel ≥ panel floor, chat ≥ chat floor (see getSplitFloors).
 *   5. ResizeObserver on the shell: re-clamp on window resize using the PREFERRED ratio. Clamping
 *      never overwrites the preference, so zooming in and back out restores the user's split.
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

import {
  clampPanelWidth,
  getChatColumnSize,
  getSplitFloors,
  shouldOverlayPanel,
  snapToDevicePixel,
} from './artifactPanelWidth';

// ── Constants ────────────────────────────────────────────────────────────────
/** localStorage key for the persisted panel ratio (0.0–1.0). */
const STORAGE_KEY = 'nui-artifact-panel-ratio';
/** Default panel ratio when no stored value exists. */
const DEFAULT_RATIO = 0.5;
/** Arrow-key step size in pixels. */
const KEYBOARD_STEP_PX = 24;

const setChatColumnSize = (shell: HTMLElement, chatWidth: number) => {
  const size = getChatColumnSize(chatWidth);
  if (size) shell.setAttribute('data-chat-col', size);
  else shell.removeAttribute('data-chat-col');
};

interface Props {
  shellRef: MutableRefObject<HTMLDivElement | null>;
}

export const ArtifactSplitterLayer: React.FC<Props> = ({ shellRef }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isOverlay, setIsOverlay] = useState(false);

  // The user's PREFERRED panel ratio (stored value, or what they last dragged / keyed / reset to).
  // Only user actions write it; clamping to a narrow shell must not (see applySplit).
  const panelRatioRef = useRef(DEFAULT_RATIO);

  // Whether a drag is in progress. A ref (not just `isDragging` state) so the teardown paths
  // (pointer up / cancel / lost capture / unmount) are idempotent and never act on stale closures.
  const draggingRef = useRef(false);

  // Drag start state
  const dragStartXRef = useRef(0);
  const dragStartPanelWRef = useRef(0);

  // ── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Clamp panelPx to the split floors, snap it to whole device pixels and write --nui-panel-w
   * onto the shell synchronously. With `remember`, also record the result as the user's preferred
   * ratio; a clamp forced by a narrow shell (resize / zoom) passes `false` so it is not ratcheted in.
   */
  const applySplit = useCallback(
    (panelPx: number, remember = false) => {
      const shell = shellRef.current;
      if (!shell) return;
      const totalWidth = shell.clientWidth;
      const clamped = snapToDevicePixel(
        clampPanelWidth(totalWidth, panelPx),
        window.devicePixelRatio,
      );
      if (remember && totalWidth > 0) panelRatioRef.current = clamped / totalWidth;
      shell.style.setProperty('--nui-panel-w', `${clamped}px`);
      setChatColumnSize(shell, totalWidth - clamped);
    },
    [shellRef],
  );

  /**
   * Re-derive the layout mode from the shell's own width: overlay (no second column) or split at
   * the preferred ratio.
   */
  const syncLayout = useCallback(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const totalWidth = shell.clientWidth;
    if (shouldOverlayPanel(totalWidth)) {
      shell.setAttribute('data-artifact-overlay', 'true');
      shell.style.removeProperty('--nui-panel-w');
      setChatColumnSize(shell, totalWidth);
      setIsOverlay(true);
      return;
    }
    shell.removeAttribute('data-artifact-overlay');
    setIsOverlay(false);
    applySplit(panelRatioRef.current * totalWidth);
  }, [shellRef, applySplit]);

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
        shell.removeAttribute('data-artifact-overlay');
        shell.removeAttribute('data-chat-col');
      }
      setIsOverlay(false);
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

    // Decide the mode immediately (avoids a frame of a two-column layout on a narrow shell), then
    // again after one RAF so the shell has its final clientWidth
    syncLayout();
    const raf = requestAnimationFrame(syncLayout);
    return () => cancelAnimationFrame(raf);
  }, [isOpen, shellRef, syncLayout]);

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

    const ro = new ResizeObserver(syncLayout);
    ro.observe(shell);
    return () => ro.disconnect();
  }, [isOpen, shellRef, syncLayout]);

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
      applySplit(dragStartPanelWRef.current - delta, true);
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
  const splitterVisible = isOpen && !isFullscreen && !isOverlay;
  useEffect(() => {
    if (!splitterVisible) endDrag();
  }, [splitterVisible, endDrag]);
  useEffect(() => endDrag, [endDrag]);

  // ── Double-click: reset to 50/50 ─────────────────────────────────────────

  const handleDoubleClick = useCallback(() => {
    const shell = shellRef.current;
    if (!shell) return;
    applySplit(shell.clientWidth * DEFAULT_RATIO, true);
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
      applySplit(next, true);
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
  const { chatMin, panelMin } = getSplitFloors(totalWidth);

  // ── Render ────────────────────────────────────────────────────────────────

  if (!splitterVisible) return null;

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
      aria-valuemin={Math.round(chatMin)}
      aria-valuemax={Math.round(totalWidth - panelMin)}
      tabIndex={0}
    >
      <div className="new-ui-artifact-splitter-line" />
    </div>
  );
};

export default ArtifactSplitterLayer;
