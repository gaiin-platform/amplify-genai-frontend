import { describe, expect, it } from 'vitest';
import { ARTIFACT_FULLSCREEN_ATTR, snapToDevicePixel } from '../artifactPanelWidth';

describe('snapToDevicePixel', () => {
    it('rounds to whole CSS pixels at devicePixelRatio 1', () => {
        expect(snapToDevicePixel(640.4, 1)).toBe(640);
        expect(snapToDevicePixel(640.5, 1)).toBe(641);
    });

    it('rounds to whole device pixels at fractional zoom', () => {
        // 150% zoom: device pixels are 1/1.5 CSS px apart.
        const snapped = snapToDevicePixel(640.2, 1.5);
        expect(Math.round(snapped * 1.5)).toBeCloseTo(snapped * 1.5, 9);
        expect(Math.abs(snapped - 640.2)).toBeLessThanOrEqual(0.5 / 1.5 + 1e-9);
    });

    it('is idempotent', () => {
        for (const dpr of [1, 1.1, 1.25, 1.5, 1.75, 2, 3]) {
            const once = snapToDevicePixel(713.37, dpr);
            expect(snapToDevicePixel(once, dpr)).toBeCloseTo(once, 9);
        }
    });

    it('falls back to dpr 1 for invalid ratios', () => {
        expect(snapToDevicePixel(640.6, 0)).toBe(641);
        expect(snapToDevicePixel(640.6, NaN)).toBe(641);
    });
});

describe('ARTIFACT_FULLSCREEN_ATTR', () => {
    it('is the attribute ArtifactPanelLayer sets on #artifactsTab', () => {
        expect(ARTIFACT_FULLSCREEN_ATTR).toBe('data-artifact-fullscreen');
    });
});
