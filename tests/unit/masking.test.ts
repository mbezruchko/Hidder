import { describe, it, expect } from 'vitest';
import type { Rect, WindowGeometry } from '../../src/shared/messages';
import {
  computeMotionPad,
  decideMasking,
  type SessionState,
  type TrackerState,
} from '../../src/background/masking';

const geometry: WindowGeometry = {
  screenX: 0,
  screenY: 0,
  outerWidth: 1000,
  outerHeight: 600,
  innerWidth: 1000,
  innerHeight: 500,
  screenWidth: 2000,
  screenHeight: 1000,
};

const fieldRect: Rect = { x: 100, y: 100, width: 200, height: 40 };

function tracker(partial: Partial<TrackerState>): TrackerState {
  return {
    tabId: 1,
    captureHandle: 'handle-1',
    visible: true,
    rects: [fieldRect],
    geometry,
    focused: true,
    motionPad: 0,
    ...partial,
  };
}

function session(partial: Partial<SessionState>): SessionState {
  return {
    sessionId: 's1',
    tabId: 99,
    surface: 'browser',
    frameWidth: 1000,
    frameHeight: 500,
    captureHandle: 'handle-1',
    ...partial,
  };
}

describe('decideMasking', () => {
  it('returns nothing when disabled', () => {
    expect(decideMasking(session({}), [tracker({})], false)).toMatchObject({
      maskRects: [],
      blurTabIds: [],
    });
  });

  describe('browser surface', () => {
    it('masks the captured tab rects even when the tab is hidden', () => {
      const d = decideMasking(session({}), [tracker({ visible: false })], true);
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).toHaveLength(1);
      // padded by 4: (100-4)/1000 = 0.096
      expect(d.maskRects[0]!.x).toBeCloseTo(0.096, 5);
      expect(d.maskRects[0]!.y).toBeCloseTo((100 - 4) / 500, 5);
    });

    it('blurs all visible trackers with fields when the handle is unmatched', () => {
      const d = decideMasking(session({ captureHandle: null }), [
        tracker({ tabId: 1 }),
        tracker({ tabId: 2, captureHandle: 'other', visible: false }),
        tracker({ tabId: 3, captureHandle: 'other2', rects: [] }),
      ], true);
      expect(d.maskRects).toEqual([]);
      expect(d.blurTabIds).toEqual([1]); // tab 2 hidden, tab 3 has no fields
    });

    it('masks nothing when the captured tab has no fields', () => {
      const d = decideMasking(session({}), [tracker({ rects: [] })], true);
      expect(d).toMatchObject({ maskRects: [], blurTabIds: [] });
    });

    it('still masks when the captured tab is unfocused (tab capture unaffected)', () => {
      const d = decideMasking(session({}), [tracker({ focused: false })], true);
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).toHaveLength(1);
    });
  });

  describe('window surface', () => {
    it('masks via stream with exactly one aspect-matching candidate', () => {
      // frame 1500x900 matches outer 1000x600 aspect
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 1500, frameHeight: 900 }),
        [tracker({})],
        true,
      );
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).toHaveLength(1);
      // window mapping: side 0, top 100 → y = (100-4+100)/600
      expect(d.maskRects[0]!.y).toBeCloseTo((100 - 4 + 100) / 600, 5);
    });

    it('falls back to local blur when ambiguous', () => {
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 1500, frameHeight: 900 }),
        [tracker({ tabId: 1 }), tracker({ tabId: 2 })],
        true,
      );
      expect(d.maskRects).toEqual([]);
      expect(d.blurTabIds).toEqual([1, 2]);
    });

    it('falls back to local blur when no candidate matches', () => {
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 1280, frameHeight: 1024 }),
        [tracker({ tabId: 1 })],
        true,
      );
      expect(d.blurTabIds).toEqual([1]);
    });

    const fullscreenGeometry: WindowGeometry = {
      screenX: 0,
      screenY: 0,
      outerWidth: 2400,
      outerHeight: 1300,
      innerWidth: 2400,
      innerHeight: 1200,
      screenWidth: 2560,
      screenHeight: 1440,
    };

    it('maps via monitor fallback when no window matches but frame equals screen size', () => {
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 2560, frameHeight: 1440 }),
        [tracker({ tabId: 1, geometry: fullscreenGeometry })],
        true,
      );
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).toHaveLength(1);
      // sideOffset=(2400-2400)/2=0, topOffset=1300-1200=100, padding 4
      expect(d.maskRects[0]!.x).toBeCloseTo((0 + 0 + 100 - 4) / 2560, 5);
      expect(d.maskRects[0]!.y).toBeCloseTo((0 + 100 + 100 - 4) / 1440, 5);
    });

    it('keeps local blur when frame does not equal screen size', () => {
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 2000, frameHeight: 1125 }),
        [tracker({ tabId: 1, geometry: fullscreenGeometry })],
        true,
      );
      expect(d.maskRects).toEqual([]);
      expect(d.blurTabIds).toEqual([1]);
    });

    it('masks via calibrated estimated dims when outer dims are misreported (Dia)', () => {
      // Dia: outerHeight 935 lies about chrome; legacy outer-aspect check (1600/935=1.711)
      // vs frame aspect (1600/975=1.641) differs by >2% → would fail-safe blur (RED pre-fix).
      // With calibration, estWidth=1600, estHeight=975, impliedBottomChrome=13 → matches.
      const diaLikeGeometry: WindowGeometry = {
        screenX: 0,
        screenY: 0,
        outerWidth: 1600,
        outerHeight: 935,
        innerWidth: 1600,
        innerHeight: 900,
        screenWidth: 1920,
        screenHeight: 1080,
        viewportOffsetX: 0,
        viewportOffsetY: 62,
      };
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 1600, frameHeight: 975 }),
        [tracker({ tabId: 1, geometry: diaLikeGeometry })],
        true,
      );
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).not.toHaveLength(0);
    });

    it('drops the calibrated mapping when the browser is unfocused (no floating boxes over another app)', () => {
      const diaLikeGeometry: WindowGeometry = {
        screenX: 0,
        screenY: 0,
        outerWidth: 1600,
        outerHeight: 935,
        innerWidth: 1600,
        innerHeight: 900,
        screenWidth: 1920,
        screenHeight: 1080,
        viewportOffsetX: 0,
        viewportOffsetY: 62,
      };
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 1600, frameHeight: 975 }),
        [tracker({ tabId: 1, geometry: diaLikeGeometry, focused: false })],
        true,
      );
      expect(d.maskRects).toEqual([]);
    });

    it('still falls back to local blur when ambiguous, even when unfocused', () => {
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 1500, frameHeight: 900 }),
        [tracker({ tabId: 1, focused: false }), tracker({ tabId: 2, focused: false })],
        true,
      );
      expect(d.maskRects).toEqual([]);
      expect(d.blurTabIds).toEqual([1, 2]);
    });

    it('drops occlusion in the monitor-fallback path too (native screen capture)', () => {
      const geometryAFallback: WindowGeometry = {
        screenX: 0,
        screenY: 0,
        outerWidth: 2400,
        outerHeight: 1300,
        innerWidth: 2400,
        innerHeight: 1200,
        screenWidth: 2560,
        screenHeight: 1440,
      };
      const geometryBFallback: WindowGeometry = {
        screenX: 100,
        screenY: 100,
        outerWidth: 500,
        outerHeight: 400,
        innerWidth: 500,
        innerHeight: 400,
        screenWidth: 2560,
        screenHeight: 1440,
      };
      const d = decideMasking(
        session({ surface: 'window', frameWidth: 2560, frameHeight: 1440 }),
        [
          tracker({
            tabId: 1,
            geometry: geometryAFallback,
            focused: true,
            rects: [{ x: 50, y: 50, width: 100, height: 30 }],
          }),
          tracker({
            tabId: 2,
            geometry: geometryBFallback,
            focused: false,
            rects: [{ x: 50, y: 50, width: 50, height: 20 }],
          }),
        ],
        true,
      );
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).toHaveLength(1);
      expect(d.debug.trackers.find((t) => t.tabId === 2)!.outcome).toBe(
        'skipped:occluded-by-focused-window',
      );
    });
  });

  describe('monitor surface', () => {
    it('masks rects that land in the frame', () => {
      // screen 2000x1000 aspect 2:1, frame 2000x1000
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [tracker({})],
        true,
      );
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).toHaveLength(1);
    });

    it('local-blurs tabs whose rects all fall outside the frame', () => {
      const offscreen = tracker({ geometry: { ...geometry, screenX: 5000 } });
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [offscreen],
        true,
      );
      expect(d.maskRects).toEqual([]);
      expect(d.blurTabIds).toEqual([1]);
    });

    it('local-blurs everything visible when the screen aspect mismatches', () => {
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 1000, frameHeight: 1000 }),
        [tracker({})],
        true,
      );
      expect(d.blurTabIds).toEqual([1]);
    });

    it('ignores hidden tabs for monitor capture', () => {
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [tracker({ visible: false })],
        true,
      );
      expect(d).toMatchObject({ maskRects: [], blurTabIds: [] });
    });

    it('drops masks (not blur) when no browser tab is focused', () => {
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [tracker({ focused: false })],
        true,
      );
      expect(d.maskRects).toEqual([]);
      expect(d.blurTabIds).toEqual([]);
      expect(d.debug.trackers[0]!.outcome).toBe('skipped:browser-unfocused');
    });

    it('keeps masking when another tracker keeps the browser focused', () => {
      // tracker 2's window is placed away from tracker 1's field (screenX 1500)
      // so this exercises only the global browserFocused flag, not the
      // focused-window occlusion rule covered below.
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [
          tracker({ tabId: 1, focused: false }),
          tracker({ tabId: 2, rects: [], focused: true, geometry: { ...geometry, screenX: 1500 } }),
        ],
        true,
      );
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).toHaveLength(1);
    });

    it('inflates mask padding by motionPad on top of the base 4px padding', () => {
      // screen 2000x1000 aspect 2:1, frame 2000x1000; motionPad 30 → total pad 34
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [tracker({ motionPad: 30 })],
        true,
      );
      expect(d.maskRects).toHaveLength(1);
      // side=0, top=100 (chrome offsets); x=(100-34)/2000, y=(100+100-34)/1000
      expect(d.maskRects[0]!.x).toBeCloseTo((100 - 34) / 2000, 5);
      expect(d.maskRects[0]!.y).toBeCloseTo((100 + 100 - 34) / 1000, 5);
    });

    describe('occlusion by the focused window', () => {
      it('drops a non-focused tracker whose rects land fully inside the focused window bounds', () => {
        const focusedGeometry: WindowGeometry = {
          screenX: 0,
          screenY: 0,
          outerWidth: 2560,
          outerHeight: 1440,
          innerWidth: 2560,
          innerHeight: 1440,
          screenWidth: 2560,
          screenHeight: 1440,
        };
        const occludedGeometry: WindowGeometry = {
          screenX: 200,
          screenY: 200,
          outerWidth: 800,
          outerHeight: 600,
          innerWidth: 800,
          innerHeight: 600,
          screenWidth: 2560,
          screenHeight: 1440,
        };
        const d = decideMasking(
          session({ surface: 'monitor', frameWidth: 2560, frameHeight: 1440 }),
          [
            tracker({
              tabId: 1,
              geometry: focusedGeometry,
              focused: true,
              rects: [{ x: 50, y: 50, width: 100, height: 30 }],
            }),
            tracker({
              tabId: 2,
              geometry: occludedGeometry,
              focused: false,
              rects: [{ x: 100, y: 100, width: 50, height: 20 }],
            }),
          ],
          true,
        );
        expect(d.blurTabIds).toEqual([]);
        expect(d.maskRects).toHaveLength(1); // only tracker 1's rect
        expect(d.debug.trackers.find((t) => t.tabId === 2)!.outcome).toBe(
          'skipped:occluded-by-focused-window',
        );
      });

      it('masks both trackers when windows sit side by side (rects outside the focused bounds)', () => {
        const geometryA: WindowGeometry = {
          screenX: 0,
          screenY: 0,
          outerWidth: 1280,
          outerHeight: 1440,
          innerWidth: 1280,
          innerHeight: 1440,
          screenWidth: 2560,
          screenHeight: 1440,
        };
        const geometryB: WindowGeometry = {
          screenX: 1300,
          screenY: 0,
          outerWidth: 1200,
          outerHeight: 1440,
          innerWidth: 1200,
          innerHeight: 1440,
          screenWidth: 2560,
          screenHeight: 1440,
        };
        const d = decideMasking(
          session({ surface: 'monitor', frameWidth: 2560, frameHeight: 1440 }),
          [
            tracker({
              tabId: 1,
              geometry: geometryA,
              focused: true,
              rects: [{ x: 50, y: 50, width: 100, height: 30 }],
            }),
            tracker({
              tabId: 2,
              geometry: geometryB,
              focused: false,
              rects: [{ x: 50, y: 50, width: 100, height: 30 }],
            }),
          ],
          true,
        );
        expect(d.blurTabIds).toEqual([]);
        expect(d.maskRects).toHaveLength(2);
        expect(d.debug.trackers.find((t) => t.tabId === 2)!.outcome).toBe('masked:1');
      });

      it('keeps a rect whole when it straddles the focused window edge (fail-safe)', () => {
        const geometryA: WindowGeometry = {
          screenX: 0,
          screenY: 0,
          outerWidth: 1280,
          outerHeight: 1440,
          innerWidth: 1280,
          innerHeight: 1440,
          screenWidth: 2560,
          screenHeight: 1440,
        };
        const geometryB: WindowGeometry = {
          screenX: 1150,
          screenY: 0,
          outerWidth: 1400,
          outerHeight: 1440,
          innerWidth: 1400,
          innerHeight: 1440,
          screenWidth: 2560,
          screenHeight: 1440,
        };
        const d = decideMasking(
          session({ surface: 'monitor', frameWidth: 2560, frameHeight: 1440 }),
          [
            tracker({
              tabId: 1,
              geometry: geometryA,
              focused: true,
              rects: [{ x: 50, y: 50, width: 100, height: 30 }],
            }),
            tracker({
              tabId: 2,
              geometry: geometryB,
              focused: false,
              // absolute x spans 1150+100=1250 to 1450, straddling A's right edge at 1280
              rects: [{ x: 100, y: 50, width: 200, height: 30 }],
            }),
          ],
          true,
        );
        expect(d.blurTabIds).toEqual([]);
        expect(d.maskRects).toHaveLength(2);
        expect(d.debug.trackers.find((t) => t.tabId === 2)!.outcome).toBe('masked:1');
      });
    });
  });
});

describe('computeMotionPad', () => {
  it('returns 0 when there is no previous state', () => {
    expect(computeMotionPad(null, { rects: [fieldRect], geometry })).toBe(0);
  });

  it('returns 0 when nothing moved', () => {
    expect(
      computeMotionPad({ rects: [fieldRect], geometry }, { rects: [fieldRect], geometry }),
    ).toBe(0);
  });

  it('doubles a screenX displacement', () => {
    const next: WindowGeometry = { ...geometry, screenX: geometry.screenX + 20 };
    expect(
      computeMotionPad({ rects: [fieldRect], geometry }, { rects: [fieldRect], geometry: next }),
    ).toBe(40);
  });

  it('doubles a screenY displacement', () => {
    const next: WindowGeometry = { ...geometry, screenY: geometry.screenY + 20 };
    expect(
      computeMotionPad({ rects: [fieldRect], geometry }, { rects: [fieldRect], geometry: next }),
    ).toBe(40);
  });

  it('uses the larger of screen delta and rect corner delta', () => {
    // rect x delta 10, screen delta 3 → max is 10 → doubled to 20
    const next: WindowGeometry = { ...geometry, screenX: geometry.screenX + 3 };
    const nextRect: Rect = { ...fieldRect, x: fieldRect.x + 10 };
    expect(
      computeMotionPad({ rects: [fieldRect], geometry }, { rects: [nextRect], geometry: next }),
    ).toBe(20);
  });

  it('caps the result at 64', () => {
    const next: WindowGeometry = { ...geometry, screenX: geometry.screenX + 100 };
    expect(
      computeMotionPad({ rects: [fieldRect], geometry }, { rects: [fieldRect], geometry: next }),
    ).toBe(64);
  });

  it('falls back to a conservative 32 when rect counts mismatch', () => {
    expect(
      computeMotionPad(
        { rects: [fieldRect], geometry },
        { rects: [fieldRect, fieldRect], geometry },
      ),
    ).toBe(32);
  });
});
