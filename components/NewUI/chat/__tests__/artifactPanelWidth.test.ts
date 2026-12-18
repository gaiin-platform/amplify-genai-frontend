import { describe, expect, it } from 'vitest';
import {
    ARTIFACT_FULLSCREEN_ATTR,
    OVERLAY_BREAKPOINT,
    clampPanelWidth,
    getChatColumnSize,
    getSplitFloors,
    shouldOverlayPanel,
    snapToDevicePixel,
} from '../artifactPanelWidth';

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

describe('getSplitFloors / clampPanelWidth', () => {
    it('uses the preferred 480 / 400 floors on a wide shell', () => {
        expect(getSplitFloors(1600)).toEqual({ chatMin: 480, panelMin: 400 });
    });

    it('caps the floors at 55% / 45% on a narrow shell so both always fit', () => {
        for (const total of [400, 600, 680, 768, 879, 880, 1000]) {
            const { chatMin, panelMin } = getSplitFloors(total);
            expect(chatMin + panelMin).toBeLessThanOrEqual(total + 1e-9);
        }
        expect(getSplitFloors(680).chatMin).toBeCloseTo(374);
        expect(getSplitFloors(680).panelMin).toBeCloseTo(306);
    });

    it('never lets the panel + chat floors exceed the shell (the old 880px overflow)', () => {
        const total = 680;
        const { chatMin } = getSplitFloors(total);
        // Asking for a huge panel leaves the chat floor; asking for a tiny one leaves the panel floor.
        expect(clampPanelWidth(total, 10_000)).toBeCloseTo(total - chatMin);
        expect(clampPanelWidth(total, 0)).toBeCloseTo(getSplitFloors(total).panelMin);
        expect(clampPanelWidth(total, 10_000) + chatMin).toBeLessThanOrEqual(total + 1e-9);
    });

    it('leaves in-range requests untouched', () => {
        expect(clampPanelWidth(1600, 800)).toBe(800);
    });
});

describe('shouldOverlayPanel', () => {
    it('is decided by shell width against the breakpoint', () => {
        expect(shouldOverlayPanel(OVERLAY_BREAKPOINT - 1)).toBe(true);
        expect(shouldOverlayPanel(OVERLAY_BREAKPOINT)).toBe(false);
        expect(shouldOverlayPanel(1160)).toBe(false);
    });

    it('does not overlay an unmeasured shell', () => {
        expect(shouldOverlayPanel(0)).toBe(false);
    });
});

describe('getChatColumnSize', () => {
    it('classifies the chat column for the compact CSS', () => {
        expect(getChatColumnSize(700)).toBeNull();
        expect(getChatColumnSize(561)).toBeNull();
        expect(getChatColumnSize(560)).toBe('narrow');
        expect(getChatColumnSize(481)).toBe('narrow');
        expect(getChatColumnSize(480)).toBe('tight');
        expect(getChatColumnSize(300)).toBe('tight');
        expect(getChatColumnSize(0)).toBeNull();
    });
});
