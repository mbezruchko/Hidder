import { describe, it, expect } from 'vitest';
import {
  toVisualRect,
  toVisualPoint,
  currentVisualViewport,
  rescalePointerClient,
} from '../../src/tracker/viewportTransform';

describe('toVisualRect', () => {
  it('is identity at scale 1 with zero offsets', () => {
    const r = { x: 100, y: 50, width: 200, height: 30 };
    expect(toVisualRect(r, { scale: 1, offsetLeft: 0, offsetTop: 0 })).toEqual(r);
  });

  it('scales and pans at scale 2 with offsets', () => {
    const r = { x: 100, y: 50, width: 200, height: 30 };
    const vv = { scale: 2, offsetLeft: 40, offsetTop: 10 };
    expect(toVisualRect(r, vv)).toEqual({ x: 120, y: 80, width: 400, height: 60 });
  });
});

describe('toVisualPoint', () => {
  it('is identity at scale 1 with zero offsets', () => {
    expect(toVisualPoint(100, 50, { scale: 1, offsetLeft: 0, offsetTop: 0 })).toEqual({ x: 100, y: 50 });
  });

  it('scales and pans at scale 2 with offsets', () => {
    const vv = { scale: 2, offsetLeft: 40, offsetTop: 10 };
    expect(toVisualPoint(100, 50, vv)).toEqual({ x: 120, y: 80 });
  });
});

describe('currentVisualViewport', () => {
  it('reads scale/offsetLeft/offsetTop from window.visualViewport', () => {
    const win = { visualViewport: { scale: 2, offsetLeft: 40, offsetTop: 10 } } as unknown as Window;
    expect(currentVisualViewport(win)).toEqual({ scale: 2, offsetLeft: 40, offsetTop: 10 });
  });

  it('falls back to identity when visualViewport is undefined', () => {
    const win = { visualViewport: undefined } as unknown as Window;
    expect(currentVisualViewport(win)).toEqual({ scale: 1, offsetLeft: 0, offsetTop: 0 });
  });
});

describe('rescalePointerClient', () => {
  it('is identity when devicePixelRatio has not changed since the sample', () => {
    expect(rescalePointerClient({ x: 500, y: 300 }, 2, 2)).toEqual({ x: 500, y: 300 });
  });

  it('rescales client coords for a zoom change from 1 to 1.25 on base dpr 2', () => {
    // sample taken at zoom 1 (dpr 2), snapshot taken at zoom 1.25 (dpr 2.5)
    // factor = sampleDpr / currentDpr = 2 / 2.5 = 0.8
    expect(rescalePointerClient({ x: 1000, y: 500 }, 2, 2.5)).toEqual({ x: 800, y: 400 });
  });
});
