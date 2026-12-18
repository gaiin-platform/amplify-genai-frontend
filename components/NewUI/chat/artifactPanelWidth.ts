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
