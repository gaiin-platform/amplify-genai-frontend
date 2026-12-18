import { describe, expect, it } from 'vitest';
import { ARTIFACT_FULLSCREEN_ATTR, readArtifactPanelWidth } from '../artifactPanelWidth';

const panel = (offsetWidth: number, fullscreen: boolean) => ({
    offsetWidth,
    hasAttribute: (name: string) => fullscreen && name === ARTIFACT_FULLSCREEN_ATTR,
});

describe('readArtifactPanelWidth', () => {
    it('returns the panel width in the split layout', () => {
        expect(readArtifactPanelWidth(panel(640, false))).toBe(640);
    });

    it('never returns the viewport-sized width while the panel is fullscreen', () => {
        expect(readArtifactPanelWidth(panel(1920, true))).toBeNull();
    });

    it('returns the real width again once fullscreen is exited', () => {
        expect(readArtifactPanelWidth(panel(1920, true))).toBeNull();
        expect(readArtifactPanelWidth(panel(640, false))).toBe(640);
    });

    it('returns null when the panel is not mounted', () => {
        expect(readArtifactPanelWidth(null)).toBeNull();
    });

    it('uses the attribute that ArtifactPanelLayer sets on #artifactsTab', () => {
        expect(ARTIFACT_FULLSCREEN_ATTR).toBe('data-artifact-fullscreen');
    });
});
