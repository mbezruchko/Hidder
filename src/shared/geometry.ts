import type { Rect, WindowGeometry } from './messages';

export const MASK_PADDING_CSS = 4;
const ASPECT_TOLERANCE = 0.02;

export function padRect(r: Rect, pad: number): Rect {
  return { x: r.x - pad, y: r.y - pad, width: r.width + 2 * pad, height: r.height + 2 * pad };
}

/** Clamp a normalized rect into [0..1]; null when fully outside or degenerate. */
export function clampNormalized(r: Rect): Rect | null {
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(1, r.x + r.width);
  const y1 = Math.min(1, r.y + r.height);
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return null;
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// Prefer pointer-calibrated offsets (exact) over the outer/inner heuristic,
// which assumes all window chrome sits above the viewport — false for
// browsers with bottom or misreported chrome (e.g. Dia), where it overshoots
// the vertical offset by the bottom-chrome height.
//
// Caveat: client coords (from pointer events) are CSS px at the page's zoom
// level, while screen coords are not; this mapping assumes zoom is 100% —
// the same assumption the legacy outer/inner heuristic already makes.
function chromeOffsets(g: WindowGeometry): { side: number; top: number } {
  if (g.viewportOffsetX !== undefined && g.viewportOffsetY !== undefined) {
    return { side: g.viewportOffsetX, top: g.viewportOffsetY };
  }
  return {
    side: (g.outerWidth - g.innerWidth) / 2,
    top: g.outerHeight - g.innerHeight,
  };
}

/** Tab capture: the frame is the tab viewport. */
export function normalizeTabRect(r: Rect, g: WindowGeometry): Rect | null {
  return clampNormalized({
    x: r.x / g.innerWidth,
    y: r.y / g.innerHeight,
    width: r.width / g.innerWidth,
    height: r.height / g.innerHeight,
  });
}

/** Window capture: the frame is the whole browser window including chrome. */
export function normalizeWindowRect(r: Rect, g: WindowGeometry): Rect | null {
  const { side, top } = chromeOffsets(g);
  return clampNormalized({
    x: (r.x + side) / g.outerWidth,
    y: (r.y + top) / g.outerHeight,
    width: r.width / g.outerWidth,
    height: r.height / g.outerHeight,
  });
}

/** Monitor capture: the frame is the full screen; origin assumed at (0,0). */
export function normalizeMonitorRect(r: Rect, g: WindowGeometry): Rect | null {
  const { side, top } = chromeOffsets(g);
  return clampNormalized({
    x: (g.screenX + side + r.x) / g.screenWidth,
    y: (g.screenY + top + r.y) / g.screenHeight,
    width: r.width / g.screenWidth,
    height: r.height / g.screenHeight,
  });
}

function aspectClose(a: number, b: number): boolean {
  return Math.abs(a - b) / b <= ASPECT_TOLERANCE;
}

export function windowMatchesFrame(g: WindowGeometry, frameWidth: number, frameHeight: number): boolean {
  if (frameWidth <= 0 || frameHeight <= 0) return false;
  return aspectClose(g.outerWidth / g.outerHeight, frameWidth / frameHeight);
}

export function monitorMatchesFrame(g: WindowGeometry, frameWidth: number, frameHeight: number): boolean {
  if (frameWidth <= 0 || frameHeight <= 0) return false;
  return aspectClose(g.screenWidth / g.screenHeight, frameWidth / frameHeight);
}
