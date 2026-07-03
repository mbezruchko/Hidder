import type { DisplaySurface, Rect, WindowGeometry } from '../shared/messages';
import {
  MASK_PADDING_CSS,
  normalizeMonitorRect,
  normalizeTabRect,
  normalizeWindowRect,
  monitorMatchesFrame,
  padRect,
  windowMatchesFrame,
} from '../shared/geometry';

export interface TrackerState {
  tabId: number;
  captureHandle: string | null;
  visible: boolean;
  rects: Rect[];
  geometry: WindowGeometry | null;
}

export interface SessionState {
  sessionId: string;
  tabId: number;
  surface: DisplaySurface;
  frameWidth: number;
  frameHeight: number;
  captureHandle: string | null;
}

export interface MaskingDecision {
  maskRects: Rect[];
  blurTabIds: number[];
}

type Normalizer = (r: Rect, g: WindowGeometry) => Rect | null;

function mapRects(t: TrackerState, normalize: Normalizer): Rect[] {
  if (!t.geometry) return [];
  return t.rects
    .map((r) => normalize(padRect(r, MASK_PADDING_CSS), t.geometry!))
    .filter((r): r is Rect => r !== null);
}

export function decideMasking(
  session: SessionState,
  trackers: TrackerState[],
  enabled: boolean,
): MaskingDecision {
  if (!enabled) return { maskRects: [], blurTabIds: [] };

  const visibleWithFields = trackers.filter(
    (t) => t.visible && t.rects.length > 0 && t.geometry !== null,
  );

  if (session.surface === 'browser') {
    const captured =
      session.captureHandle === null
        ? undefined
        : trackers.find((t) => t.captureHandle === session.captureHandle);
    if (!captured) {
      return { maskRects: [], blurTabIds: visibleWithFields.map((t) => t.tabId) };
    }
    if (captured.rects.length === 0) return { maskRects: [], blurTabIds: [] };
    const rects = mapRects(captured, normalizeTabRect);
    if (rects.length === 0) return { maskRects: [], blurTabIds: [captured.tabId] };
    return { maskRects: rects, blurTabIds: [] };
  }

  if (session.surface === 'window') {
    const candidates = visibleWithFields.filter((t) =>
      windowMatchesFrame(t.geometry!, session.frameWidth, session.frameHeight),
    );
    if (candidates.length === 1) {
      const t = candidates[0]!;
      const rects = mapRects(t, normalizeWindowRect);
      if (rects.length === 0) return { maskRects: [], blurTabIds: [t.tabId] };
      return { maskRects: rects, blurTabIds: [] };
    }
    return { maskRects: [], blurTabIds: visibleWithFields.map((t) => t.tabId) };
  }

  // monitor
  const maskRects: Rect[] = [];
  const blurTabIds: number[] = [];
  for (const t of visibleWithFields) {
    if (!monitorMatchesFrame(t.geometry!, session.frameWidth, session.frameHeight)) {
      blurTabIds.push(t.tabId);
      continue;
    }
    const rects = mapRects(t, normalizeMonitorRect);
    if (rects.length === 0) blurTabIds.push(t.tabId);
    else maskRects.push(...rects);
  }
  return { maskRects, blurTabIds };
}
