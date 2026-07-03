import { describe, it, expect } from 'vitest';
import type { Rect, WindowGeometry } from '../../src/shared/messages';
import {
  padRect,
  padRectDirectional,
  clampNormalized,
  normalizeTabRect,
  normalizeWindowRect,
  normalizeMonitorRect,
  windowMatchesFrame,
  monitorMatchesFrame,
  absoluteScreenRect,
  rectFullyInside,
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

describe('padRectDirectional', () => {
  it('adds base padding plus independent per-edge motion extension', () => {
    const m = { left: 5, right: 10, top: 0, bottom: 20 };
    expect(padRectDirectional(rect, 4, m)).toEqual({
      x: rect.x - 9, // base 4 + left 5
      y: rect.y - 4, // base 4 + top 0
      width: rect.width + 9 + 14, // (4+5) + (4+10)
      height: rect.height + 4 + 24, // (4+0) + (4+20)
    });
  });

  it('matches symmetric padRect when the motion extension is all zero', () => {
    const zero = { left: 0, right: 0, top: 0, bottom: 0 };
    expect(padRectDirectional(rect, 4, zero)).toEqual(padRect(rect, 4));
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
  it('offsets by browser chrome and scales by the outer window (legacy, no calibration)', () => {
    // frame dims match the outer aspect (1000/600) so this exercises the legacy path;
    // the legacy branch doesn't use frameWidth/frameHeight for the mapping itself.
    close(normalizeWindowRect(rect, geometry, 1000, 600), {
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

  // normalizeWindowRect's calibrated behavior now depends on frame aspect (see
  // 'calibrated window matching (estimated dims)' below) rather than outerWidth/
  // outerHeight, so it's covered there instead of here.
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

describe('calibrated window matching (estimated dims)', () => {
  // Dia misreports outerWidth/outerHeight (its window chrome isn't reflected
  // in them), so the legacy outer-aspect check fails and window share falls
  // back to local blur. With pointer calibration (viewportOffsetX/Y, exact),
  // we instead estimate the true window dims from the frame aspect (ground
  // truth for the captured window) and stop trusting outer dims.
  const diaLike: WindowGeometry = {
    screenX: 0,
    screenY: 0,
    outerWidth: 1600,
    outerHeight: 935, // lying: doesn't reflect Dia's real chrome
    innerWidth: 1600,
    innerHeight: 900,
    screenWidth: 1920,
    screenHeight: 1080,
    viewportOffsetX: 0,
    viewportOffsetY: 62,
  };
  const r: Rect = { x: 100, y: 100, width: 200, height: 30 };

  it('matches the true window frame via estimated dims (legacy aspect check would reject)', () => {
    // legacy: outer aspect 1600/935 = 1.711 vs frame aspect 1600/975 = 1.641 → >2% → would be false (RED pre-fix)
    // calibrated: estWidth 1600, estHeight 975, impliedBottomChrome 975-900-62=13 → within [-8,120] → true
    expect(windowMatchesFrame(diaLike, 1600, 975)).toBe(true);
  });

  it('rejects a frame whose aspect implies too much bottom chrome', () => {
    // estHeight = 1600/(1200/900) = 1200 → impliedBottomChrome = 1200-900-62 = 238 > 120
    expect(windowMatchesFrame(diaLike, 1200, 900)).toBe(false);
  });

  it('rejects a frame whose aspect implies negative bottom chrome', () => {
    // estHeight = 1600/(1600/900) = 900 → impliedBottomChrome = 900-900-62 = -62 < -8
    expect(windowMatchesFrame(diaLike, 1600, 900)).toBe(false);
  });

  it('normalizeWindowRect maps via estimated dims, not outer dims', () => {
    // estWidth 1600, estHeight 975
    close(normalizeWindowRect(r, diaLike, 1600, 975), {
      x: 100 / 1600,
      y: (62 + 100) / 975,
      width: 200 / 1600,
      height: 30 / 975,
    });
  });
});

describe('absoluteScreenRect', () => {
  it('maps a viewport rect to absolute screen CSS px using legacy chrome offsets', () => {
    // sideOffset = 10, topOffset = 100 (derived from `geometry` above)
    expect(absoluteScreenRect(rect, geometry)).toEqual({
      x: 500 + 10 + 100,
      y: 300 + 100 + 50,
      width: 200,
      height: 30,
    });
  });

  it('maps a viewport rect to absolute screen CSS px using calibrated viewportOffsets', () => {
    const calibrated: WindowGeometry = {
      screenX: 700,
      screenY: 400,
      outerWidth: 2580,
      outerHeight: 1440,
      innerWidth: 2560,
      innerHeight: 1340,
      screenWidth: 2560,
      screenHeight: 1440,
      viewportOffsetX: 5,
      viewportOffsetY: 62,
    };
    expect(absoluteScreenRect(rect, calibrated)).toEqual({
      x: 700 + 5 + 100,
      y: 400 + 62 + 50,
      width: 200,
      height: 30,
    });
  });
});

describe('rectFullyInside', () => {
  const outer: Rect = { x: 100, y: 100, width: 200, height: 100 };

  it('is true when inner is strictly inside outer', () => {
    expect(rectFullyInside({ x: 150, y: 120, width: 50, height: 30 }, outer)).toBe(true);
  });

  it('is true (inclusive) when inner edges exactly coincide with outer edges', () => {
    expect(rectFullyInside({ x: 100, y: 100, width: 200, height: 100 }, outer)).toBe(true);
  });

  it('is false when inner partially overlaps outer (straddles an edge)', () => {
    expect(rectFullyInside({ x: 250, y: 120, width: 100, height: 30 }, outer)).toBe(false);
  });

  it('is false when inner is fully outside outer', () => {
    expect(rectFullyInside({ x: 500, y: 500, width: 20, height: 20 }, outer)).toBe(false);
  });
});
