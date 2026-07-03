import { describe, it, expect } from 'vitest';
import type { Rect, WindowGeometry } from '../../src/shared/messages';
import {
  computeMotionExtension,
  decideMasking,
  normalizeToDip,
  type MotionExtension,
  type SessionState,
  type TrackerState,
} from '../../src/background/masking';
import { normalizeTabRect } from '../../src/shared/geometry';

const zeroMotion: MotionExtension = { left: 0, right: 0, top: 0, bottom: 0 };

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
    motion: zeroMotion,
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
        [tracker({ tabId: 1, geometry: diaLikeGeometry })],
        true,
        false, // another app is frontmost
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

    it('drops masks (not blur) when the browser is not frontmost', () => {
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [tracker({})],
        true,
        false, // another app is frontmost
      );
      expect(d.maskRects).toEqual([]);
      expect(d.blurTabIds).toEqual([]);
      expect(d.debug.trackers[0]!.outcome).toBe('skipped:browser-unfocused');
    });

    it('keeps masking while the browser is frontmost even without page keyboard focus', () => {
      // Clicking the omnibox or the extension's own toolbar icon takes keyboard
      // focus off the page (document.hasFocus() false) while the browser stays
      // frontmost. Masks must stay — the fields are still on the shared screen.
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [tracker({ focused: false })],
        true,
        true, // browser still frontmost
      );
      expect(d.blurTabIds).toEqual([]);
      expect(d.maskRects).toHaveLength(1);
    });

    it('applies directional motion extension independently per edge on top of the base 4px padding', () => {
      // screen 2000x1000 aspect 2:1, frame 2000x1000; top extension 50 → total top pad 54,
      // left/right/bottom stay at the base 4px.
      const d = decideMasking(
        session({ surface: 'monitor', frameWidth: 2000, frameHeight: 1000 }),
        [tracker({ motion: { left: 0, right: 0, top: 50, bottom: 0 } })],
        true,
      );
      expect(d.maskRects).toHaveLength(1);
      // side=0, top=100 (chrome offsets); x=(100-4)/2000 (unaffected), y=(100+100-54)/1000
      expect(d.maskRects[0]!.x).toBeCloseTo((100 - 4) / 2000, 5);
      expect(d.maskRects[0]!.y).toBeCloseTo((100 + 100 - 54) / 1000, 5);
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

describe('computeMotionExtension', () => {
  it('returns all zeros when there is no previous state', () => {
    expect(computeMotionExtension(null, { rects: [fieldRect], geometry })).toEqual(zeroMotion);
  });

  it('returns all zeros when the previous state has no geometry yet', () => {
    expect(
      computeMotionExtension({ rects: [fieldRect], geometry: null }, { rects: [fieldRect], geometry }),
    ).toEqual(zeroMotion);
  });

  it('returns all zeros when nothing moved', () => {
    expect(
      computeMotionExtension({ rects: [fieldRect], geometry }, { rects: [fieldRect], geometry }),
    ).toEqual(zeroMotion);
  });

  it('on a fast upward scroll (field moving up), extends the top (leading) edge up to 300 and the bottom (trailing) edge up to 32', () => {
    // flick scroll: rect.y moves up by 150px in one frame (round-trip ~2-4 frames at 100-300px/frame)
    const nextRect: Rect = { ...fieldRect, y: fieldRect.y - 150 };
    const m = computeMotionExtension({ rects: [fieldRect], geometry }, { rects: [nextRect], geometry });
    expect(m.top).toBe(300); // min(300, 3*150) = 300
    expect(m.bottom).toBe(32); // min(32, 150) = 32
    expect(m.left).toBe(0);
    expect(m.right).toBe(0);
  });

  it('extends the right (leading) edge when the window moves right, left (trailing) edge stays small', () => {
    const next: WindowGeometry = { ...geometry, screenX: geometry.screenX + 20 };
    const m = computeMotionExtension({ rects: [fieldRect], geometry }, { rects: [fieldRect], geometry: next });
    expect(m.right).toBe(60); // min(300, 3*20)
    expect(m.left).toBe(20); // min(32, 20)
    expect(m.top).toBe(0);
    expect(m.bottom).toBe(0);
  });

  it('combines rect motion (scroll) and window motion (drag) on the same axis', () => {
    // rect moves +10, window moves +5 -> total dx = 15
    const nextRect: Rect = { ...fieldRect, x: fieldRect.x + 10 };
    const next: WindowGeometry = { ...geometry, screenX: geometry.screenX + 5 };
    const m = computeMotionExtension({ rects: [fieldRect], geometry }, { rects: [nextRect], geometry: next });
    expect(m.right).toBe(45); // min(300, 3*15)
    expect(m.left).toBe(15); // min(32, 15)
  });

  it('caps the leading edge at 300 for very fast motion', () => {
    const nextRect: Rect = { ...fieldRect, x: fieldRect.x + 300 };
    const m = computeMotionExtension({ rects: [fieldRect], geometry }, { rects: [nextRect], geometry });
    expect(m.right).toBe(300);
    expect(m.left).toBe(32); // trailing edge caps independently at 32
  });

  it('falls back to 32 on all four edges when rect counts mismatch', () => {
    expect(
      computeMotionExtension({ rects: [fieldRect], geometry }, { rects: [fieldRect, fieldRect], geometry }),
    ).toEqual({ left: 32, right: 32, top: 32, bottom: 32 });
  });
});

describe('normalizeToDip', () => {
  const withPointer: WindowGeometry = {
    ...geometry,
    pointer: { relScreenX: 150, relScreenY: 250, clientX: 40, clientY: 60 },
  };
  const update = { rects: [fieldRect], geometry: withPointer };

  it('is an identity at zoom 1, including the pointer-derived offset', () => {
    const result = normalizeToDip(update, 1);
    expect(result.rects).toEqual(update.rects);
    expect(result.geometry.innerWidth).toBe(withPointer.innerWidth);
    expect(result.geometry.innerHeight).toBe(withPointer.innerHeight);
    // offset = relScreenX - clientX*zoom = 150 - 40*1 = 110
    expect(result.geometry.viewportOffsetX).toBeCloseTo(110, 5);
    expect(result.geometry.viewportOffsetY).toBeCloseTo(190, 5); // 250 - 60
  });

  it('scales rects and inner dims by zoom 1.5, and derives the offset with the same scale factor', () => {
    const result = normalizeToDip(update, 1.5);
    expect(result.rects[0]).toEqual({ x: 150, y: 150, width: 300, height: 60 });
    expect(result.geometry.innerWidth).toBe(1500);
    expect(result.geometry.innerHeight).toBe(750);
    // offset = relScreenX - clientX*1.5 = 150 - 60 = 90
    expect(result.geometry.viewportOffsetX).toBeCloseTo(90, 5);
    expect(result.geometry.viewportOffsetY).toBeCloseTo(160, 5); // 250 - 90
  });

  it('leaves offsets undefined when no pointer sample exists yet (legacy outer-dims fallback)', () => {
    const result = normalizeToDip({ rects: [fieldRect], geometry }, 1.5);
    expect(result.geometry.viewportOffsetX).toBeUndefined();
    expect(result.geometry.viewportOffsetY).toBeUndefined();
  });

  it('keeps the tab-share mapping invariant across zoom levels (rects and innerWidth scale together)', () => {
    const at1 = normalizeToDip(update, 1);
    const at1_5 = normalizeToDip(update, 1.5);
    const mapped1 = normalizeTabRect(at1.rects[0]!, at1.geometry);
    const mapped1_5 = normalizeTabRect(at1_5.rects[0]!, at1_5.geometry);
    expect(mapped1).not.toBeNull();
    expect(mapped1_5).not.toBeNull();
    expect(mapped1_5!.x).toBeCloseTo(mapped1!.x, 5);
    expect(mapped1_5!.y).toBeCloseTo(mapped1!.y, 5);
    expect(mapped1_5!.width).toBeCloseTo(mapped1!.width, 5);
    expect(mapped1_5!.height).toBeCloseTo(mapped1!.height, 5);
  });

  // Regression: a pointer sample taken before a browser-zoom change (cmd +/-)
  // used to go stale — the tracker's clientX/clientY were in OLD-zoom layout
  // px, but normalizeToDip multiplied them by the NEW zoom, producing a wrong
  // offset until the next mousemove. The tracker now rescales clientX/clientY
  // to current-zoom units itself (see rescalePointerClient in
  // viewportTransform.ts) before sending the sample, so by the time it
  // reaches normalizeToDip the contract is: clientX/clientY are already in
  // current-zoom units. This proves the arithmetic for that contract.
  it('computes the exact offset for a sample already rescaled to the new zoom (regression: post-zoom-change staleness)', () => {
    // relScreenX 150, clientX 40 (already rescaled by the tracker) at zoom 1.25
    // offset = relScreenX - clientX*1.25 = 150 - 50 = 100
    const result = normalizeToDip(update, 1.25);
    expect(result.geometry.viewportOffsetX).toBeCloseTo(100, 5);
    // relScreenY 250, clientY 60 -> 250 - 75 = 175
    expect(result.geometry.viewportOffsetY).toBeCloseTo(175, 5);
  });

  // Regression: sample.screenX used to be absolute, so moving the window
  // without moving the mouse changed geometry.screenX but left the sample
  // untouched, throwing off the offset. relScreenX/Y are window-relative and
  // must not depend on geometry.screenX/Y at all.
  it('is invariant to window moves — geometry.screenX/Y no longer feed the offset (regression: window-move staleness)', () => {
    const movedGeometry: WindowGeometry = { ...withPointer, screenX: 500, screenY: 300 };
    const before = normalizeToDip(update, 1.25);
    const after = normalizeToDip({ rects: [fieldRect], geometry: movedGeometry }, 1.25);
    expect(after.geometry.viewportOffsetX).toBeCloseTo(before.geometry.viewportOffsetX!, 5);
    expect(after.geometry.viewportOffsetY).toBeCloseTo(before.geometry.viewportOffsetY!, 5);
  });
});
