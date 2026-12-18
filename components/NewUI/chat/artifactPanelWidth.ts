/** Attribute ArtifactPanelLayer sets on #artifactsTab while the panel is fullscreen. */
export const ARTIFACT_FULLSCREEN_ATTR = 'data-artifact-fullscreen';

/**
 * Width to publish as --nui-artifact-panel-w, or null when it must not be updated.
 * A fullscreen panel is as wide as the viewport; publishing that would collapse the header and
 * composer insets (they are positioned with `right: var(--nui-artifact-panel-w)`).
 */
export const readArtifactPanelWidth = (
  panel: Pick<HTMLElement, 'hasAttribute' | 'offsetWidth'> | null,
): number | null => {
  if (!panel || panel.hasAttribute(ARTIFACT_FULLSCREEN_ATTR)) return null;
  return panel.offsetWidth;
};
