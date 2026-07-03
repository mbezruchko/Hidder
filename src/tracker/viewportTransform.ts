import type { Rect } from '../shared/messages';

/** Snapshot of the visual viewport relative to the layout viewport (CSS px). */
export interface VisualViewportState {
  scale: number;
  offsetLeft: number;
  offsetTop: number;
}

/** Layout-viewport rect -> physical-viewport rect (both CSS px). Identity at scale 1 / offsets 0. */
export function toVisualRect(r: Rect, vv: VisualViewportState): Rect {
  return {
    x: (r.x - vv.offsetLeft) * vv.scale,
    y: (r.y - vv.offsetTop) * vv.scale,
    width: r.width * vv.scale,
    height: r.height * vv.scale,
  };
}

export function toVisualPoint(x: number, y: number, vv: VisualViewportState): { x: number; y: number } {
  return { x: (x - vv.offsetLeft) * vv.scale, y: (y - vv.offsetTop) * vv.scale };
}

export function currentVisualViewport(win: Window): VisualViewportState {
  const vv = win.visualViewport;
  return vv
    ? { scale: vv.scale, offsetLeft: vv.offsetLeft, offsetTop: vv.offsetTop }
    : { scale: 1, offsetLeft: 0, offsetTop: 0 };
}
