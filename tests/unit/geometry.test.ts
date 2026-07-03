import { describe, it, expect } from 'vitest';
import type { Rect, WindowGeometry } from '../../src/shared/messages';
import {
  padRect,
  clampNormalized,
  normalizeTabRect,
  normalizeWindowRect,
  normalizeMonitorRect,
  windowMatchesFrame,
  monitorMatchesFrame,
} from '../../src/shared/geometry';

const geometry: WindowGeometry = {
  screenX: 500,
  screenY: 300,
  outerWidth: 1000,
  outerHeight: 600,
  innerWidth: 980,
  innerHeight: 500,
  screenWidth: 2000,
  screenHeight: 1000,
};
// derived: sideOffset = (1000-980)/2 = 10, topOffset = 600-500 = 100

const rect: Rect = { x: 100, y: 50, width: 200, height: 30 };

function close(actual: Rect | null, expected: Rect) {
  expect(actual).not.toBeNull();
  expect(actual!.x).toBeCloseTo(expected.x, 5);
  expect(actual!.y).toBeCloseTo(expected.y, 5);
  expect(actual!.width).toBeCloseTo(expected.width, 5);
  expect(actual!.height).toBeCloseTo(expected.height, 5);
}

describe('padRect', () => {
  it('expands symmetrically', () => {
    expect(padRect(rect, 4)).toEqual({ x: 96, y: 46, width: 208, height: 38 });
  });
});

describe('clampNormalized', () => {
  it('passes through in-bounds rects', () => {
    close(clampNormalized({ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }), {
      x: 0.1, y: 0.2, width: 0.3, height: 0.4,
    });
  });
  it('clips partially out-of-bounds rects', () => {
    close(clampNormalized({ x: -0.1, y: 0.9, width: 0.3, height: 0.3 }), {
      x: 0, y: 0.9, width: 0.2, height: 0.1,
    });
  });
  it('drops fully out-of-bounds rects', () => {
    expect(clampNormalized({ x: 1.1, y: 0, width: 0.2, height: 0.2 })).toBeNull();
    expect(clampNormalized({ x: -0.5, y: 0, width: 0.2, height: 0.2 })).toBeNull();
  });
});

describe('normalizeTabRect', () => {
  it('scales by the viewport', () => {
    close(normalizeTabRect(rect, geometry), {
      x: 100 / 980, y: 50 / 500, width: 200 / 980, height: 30 / 500,
    });
  });
  it('drops rects when geometry dimensions are zero (NaN guard)', () => {
    const broken = { ...geometry, innerWidth: 0, innerHeight: 0 };
    expect(normalizeTabRect({ x: 0, y: 0, width: 0, height: 0 }, broken)).toBeNull();
  });
});

describe('normalizeWindowRect', () => {
  it('offsets by browser chrome and scales by the outer window', () => {
    close(normalizeWindowRect(rect, geometry), {
      x: (100 + 10) / 1000, y: (50 + 100) / 600, width: 200 / 1000, height: 30 / 600,
    });
  });
});

describe('normalizeMonitorRect', () => {
  it('offsets by window position and chrome, scales by the screen', () => {
    close(normalizeMonitorRect(rect, geometry), {
      x: (500 + 10 + 100) / 2000, y: (300 + 100 + 50) / 1000, width: 200 / 2000, height: 30 / 1000,
    });
  });
  it('drops rects landing outside the screen', () => {
    const farRight: Rect = { x: 5000, y: 50, width: 200, height: 30 };
    expect(normalizeMonitorRect(farRight, geometry)).toBeNull();
  });
});

describe('pointer-calibrated chrome offsets', () => {
  // Dia fullscreen: bottom/side chrome misreported by outerHeight/innerHeight,
  // but pointer calibration (viewportOffsetX/Y) gives the exact viewport origin.
  // outerWidth/outerHeight vs innerWidth/innerHeight are crafted so the legacy
  // heuristic would produce a different (wrong) offset than the calibrated one,
  // proving these tests exercise the new code path rather than coincidentally
  // matching the old one.
  const calibrated: WindowGeometry = {
    screenX: 0,
    screenY: 0,
    outerWidth: 2580,
    outerHeight: 1440,
    innerWidth: 2560,
    innerHeight: 1340, // legacy topOffset = 1440-1340 = 100, wrong vs calibrated 62
    screenWidth: 2560,
    screenHeight: 1440,
    viewportOffsetX: 0,
    viewportOffsetY: 62,
  };
  const r: Rect = { x: 100, y: 100, width: 200, height: 30 };

  it('normalizeMonitorRect uses calibrated offsets over the legacy heuristic', () => {
    close(normalizeMonitorRect(r, calibrated), {
      x: 100 / 2560,
      y: 162 / 1440,
      width: 200 / 2560,
      height: 30 / 1440,
    });
  });

  it('normalizeWindowRect uses calibrated offsets over the legacy heuristic', () => {
    close(normalizeWindowRect(r, calibrated), {
      x: 100 / 2580,
      y: 162 / 1440,
      width: 200 / 2580,
      height: 30 / 1440,
    });
  });
});

describe('frame matching', () => {
  it('windowMatchesFrame accepts equal aspect ratios at any scale', () => {
    // outer 1000x600 → aspect 5:3; frame 1500x900 same aspect
    expect(windowMatchesFrame(geometry, 1500, 900)).toBe(true);
    expect(windowMatchesFrame(geometry, 1280, 720)).toBe(false);
  });
  it('monitorMatchesFrame accepts equal aspect ratios at any scale', () => {
    // screen 2000x1000 → aspect 2:1
    expect(monitorMatchesFrame(geometry, 1000, 500)).toBe(true);
    expect(monitorMatchesFrame(geometry, 1000, 600)).toBe(false);
  });
});
