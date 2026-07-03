import type { Rect, WindowGeometry } from './messages';

export const MASK_PADDING_CSS = 4;
const ASPECT_TOLERANCE = 0.02;

export function padRect(r: Rect, pad: number): Rect {
  return { x: r.x - pad, y: r.y - pad, width: r.width + 2 * pad, height: r.height + 2 * pad };
}

// The parameter type here is structurally identical to background/masking.ts's
// exported `MotionExtension` interface (left/right/top/bottom CSS px). Kept as an
// inline shape rather than an import so this shared/ module never depends on
// background/ — callers just pass a MotionExtension value, which matches
// structurally without an import.
/** Like padRect, but each edge gets its own extra padding on top of `base`:
 * `base` is applied symmetrically (e.g. MASK_PADDING_CSS), and `m` adds a
 * per-edge amount covering directional motion since the previous update. */
export function padRectDirectional(
  r: Rect,
  base: number,
  m: { left: number; right: number; top: number; bottom: number },
): Rect {
  const left = base + m.left;
  const right = base + m.right;
  const top = base + m.top;
  const bottom = base + m.bottom;
  return { x: r.x - left, y: r.y - top, width: r.width + left + right, height: r.height + top + bottom };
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

// When calibrated, estimate the true window width/height from the frame
// (ground truth for the captured window) instead of trusting outerWidth/
// outerHeight — some browsers (e.g. Dia) misreport outer dims because their
// window chrome isn't reflected in them. Assumes no right-side chrome
// (standard for browsers), so estWidth = innerWidth + viewportOffsetX; the
// frame aspect then gives estHeight.
function estimatedWindowDims(
  g: WindowGeometry,
  frameWidth: number,
  frameHeight: number,
): { estWidth: number; estHeight: number } {
  const estWidth = g.innerWidth + g.viewportOffsetX!;
  const estHeight = estWidth / (frameWidth / frameHeight);
  return { estWidth, estHeight };
}

/** Window capture: the frame is the whole browser window including chrome. */
export function normalizeWindowRect(
  r: Rect,
  g: WindowGeometry,
  frameWidth: number,
  frameHeight: number,
): Rect | null {
  if (g.viewportOffsetX !== undefined && g.viewportOffsetY !== undefined) {
    const { estWidth, estHeight } = estimatedWindowDims(g, frameWidth, frameHeight);
    return clampNormalized({
      x: (g.viewportOffsetX + r.x) / estWidth,
      y: (g.viewportOffsetY + r.y) / estHeight,
      width: r.width / estWidth,
      height: r.height / estHeight,
    });
  }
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

/** Viewport rect -> absolute screen CSS px (unnormalized), e.g. to test
 * containment against another window's on-screen bounds. */
export function absoluteScreenRect(r: Rect, g: WindowGeometry): Rect {
  const { side, top } = chromeOffsets(g);
  return {
    x: g.screenX + side + r.x,
    y: g.screenY + top + r.y,
    width: r.width,
    height: r.height,
  };
}

/** Whether `inner` lies fully inside (or exactly on the edges of) `outer`. */
export function rectFullyInside(inner: Rect, outer: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

function aspectClose(a: number, b: number): boolean {
  return Math.abs(a - b) / b <= ASPECT_TOLERANCE;
}

// Sane range for chrome below the viewport implied by the estimated window
// height. Slightly negative is allowed for rounding/sub-pixel noise; the
// upper bound rules out e.g. DevTools docked to the bottom, or a frame that
// actually belongs to a different window.
const MIN_IMPLIED_BOTTOM_CHROME = -8;
const MAX_IMPLIED_BOTTOM_CHROME = 120;

export function windowMatchesFrame(g: WindowGeometry, frameWidth: number, frameHeight: number): boolean {
  if (frameWidth <= 0 || frameHeight <= 0) return false;
  if (g.viewportOffsetX !== undefined && g.viewportOffsetY !== undefined) {
    const { estHeight } = estimatedWindowDims(g, frameWidth, frameHeight);
    const impliedBottomChrome = estHeight - g.innerHeight - g.viewportOffsetY;
    return impliedBottomChrome >= MIN_IMPLIED_BOTTOM_CHROME && impliedBottomChrome <= MAX_IMPLIED_BOTTOM_CHROME;
  }
  return aspectClose(g.outerWidth / g.outerHeight, frameWidth / frameHeight);
}

export function monitorMatchesFrame(g: WindowGeometry, frameWidth: number, frameHeight: number): boolean {
  if (frameWidth <= 0 || frameHeight <= 0) return false;
  return aspectClose(g.screenWidth / g.screenHeight, frameWidth / frameHeight);
}
