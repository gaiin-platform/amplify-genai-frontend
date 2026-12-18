/** Attribute ArtifactPanelLayer sets on #artifactsTab while the panel is fullscreen. */
export const ARTIFACT_FULLSCREEN_ATTR = 'data-artifact-fullscreen';

/**
 * Round a CSS-pixel length to a whole number of device pixels. A fractional --nui-panel-w puts the
 * grid track edge, the splitter (right: var(--nui-panel-w) + translateX(50%)) and the header/composer
 * insets on sub-device-pixel positions at fractional zoom levels, where their edges anti-alias
 * differently. At devicePixelRatio 1 this is plain integer rounding.
 */
export const snapToDevicePixel = (cssPx: number, devicePixelRatio: number): number => {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.round(cssPx * dpr) / dpr;
};

// ── Split layout (chat column | artifact panel) ──────────────────────────────

/** Preferred minimum widths. They apply in full only when the shell is wide enough; see getSplitFloors. */
export const MAX_CHAT_MIN_WIDTH = 480;
export const MAX_PANEL_MIN_WIDTH = 400;
/** Fractions of the shell width each floor may claim. They sum to 1, so both floors always fit. */
export const CHAT_MIN_FRACTION = 0.55;
export const PANEL_MIN_FRACTION = 0.45;
/**
 * Below this shell width (not viewport width: the sidebar takes 280px of it) the two columns would
 * be cramped (chat <= ~420px), so the panel becomes a full-screen overlay instead.
 */
export const OVERLAY_BREAKPOINT = 768;
/** Chat column widths at or below which the header/composer switch to compact variants. */
export const CHAT_NARROW_MAX = 560;
export const CHAT_TIGHT_MAX = 480;

/**
 * Minimum widths for the two columns of a shell `totalWidth` wide: the preferred 480px / 400px,
 * capped at 55% / 45% of the shell so that both can always be satisfied at once.
 */
export const getSplitFloors = (totalWidth: number): { chatMin: number; panelMin: number } => ({
  chatMin: Math.min(MAX_CHAT_MIN_WIDTH, totalWidth * CHAT_MIN_FRACTION),
  panelMin: Math.min(MAX_PANEL_MIN_WIDTH, totalWidth * PANEL_MIN_FRACTION),
});

/** Clamp a desired panel width so neither column drops below its floor. */
export const clampPanelWidth = (totalWidth: number, panelPx: number): number => {
  const { chatMin, panelMin } = getSplitFloors(totalWidth);
  return Math.max(panelMin, Math.min(totalWidth - chatMin, panelPx));
};

/** True when the shell is too narrow for two columns. An unmeasured (0px) shell never overlays. */
export const shouldOverlayPanel = (totalWidth: number): boolean =>
  totalWidth > 0 && totalWidth < OVERLAY_BREAKPOINT;

export type ChatColumnSize = 'tight' | 'narrow' | null;

/** Size class for the chat column; drives the compact header/composer CSS (`data-chat-col`). */
export const getChatColumnSize = (chatWidth: number): ChatColumnSize => {
  if (chatWidth <= 0) return null;
  if (chatWidth <= CHAT_TIGHT_MAX) return 'tight';
  if (chatWidth <= CHAT_NARROW_MAX) return 'narrow';
  return null;
};
