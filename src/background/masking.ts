import type { DecisionDebug, DisplaySurface, Rect, TrackerDebug, WindowGeometry } from '../shared/messages';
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

function screenOf(t: TrackerState): string {
  return t.geometry ? `${t.geometry.screenWidth}x${t.geometry.screenHeight}` : 'no-geometry';
}

function trackerDebug(t: TrackerState, outcome: string): TrackerDebug {
  return { tabId: t.tabId, visible: t.visible, rectCount: t.rects.length, screen: screenOf(t), outcome };
}

function finish(
  session: SessionState,
  enabled: boolean,
  decision: MaskingDecision,
  trackers: TrackerDebug[],
): MaskingDecision & { debug: DecisionDebug } {
  return {
    ...decision,
    debug: {
      sessionId: session.sessionId,
      surface: session.surface,
      frame: `${session.frameWidth}x${session.frameHeight}`,
      enabled,
      maskRectCount: decision.maskRects.length,
      blurTabIds: decision.blurTabIds,
      trackers,
    },
  };
}

export function decideMasking(
  session: SessionState,
  trackers: TrackerState[],
  enabled: boolean,
): MaskingDecision & { debug: DecisionDebug } {
  if (!enabled) return finish(session, enabled, { maskRects: [], blurTabIds: [] }, []);

  const visibleWithFields = trackers.filter(
    (t) => t.visible && t.rects.length > 0 && t.geometry !== null,
  );

  if (session.surface === 'browser') {
    const captured =
      session.captureHandle === null
        ? undefined
        : trackers.find((t) => t.captureHandle === session.captureHandle);

    if (!captured) {
      const decision = { maskRects: [], blurTabIds: visibleWithFields.map((t) => t.tabId) };
      const debugTrackers = trackers.map((t) => {
        if (!t.visible) return trackerDebug(t, 'skipped:hidden');
        if (t.rects.length === 0) return trackerDebug(t, 'skipped:no-fields');
        if (t.geometry === null) return trackerDebug(t, 'blur:no-geometry');
        return trackerDebug(t, 'blur:handle-unmatched');
      });
      return finish(session, enabled, decision, debugTrackers);
    }

    if (captured.rects.length === 0) {
      const decision: MaskingDecision = { maskRects: [], blurTabIds: [] };
      const debugTrackers = trackers.map((t) => {
        if (t.tabId === captured.tabId) return trackerDebug(t, 'skipped:no-fields');
        if (!t.visible) return trackerDebug(t, 'skipped:hidden');
        if (t.rects.length === 0) return trackerDebug(t, 'skipped:no-fields');
        return trackerDebug(t, 'skipped:not-captured');
      });
      return finish(session, enabled, decision, debugTrackers);
    }

    const rects = mapRects(captured, normalizeTabRect);
    const decision: MaskingDecision =
      rects.length === 0
        ? { maskRects: [], blurTabIds: [captured.tabId] }
        : { maskRects: rects, blurTabIds: [] };
    const debugTrackers = trackers.map((t) => {
      if (t.tabId === captured.tabId) {
        return trackerDebug(t, rects.length === 0 ? 'blur:unmapped-rects' : `masked:${rects.length}`);
      }
      if (!t.visible) return trackerDebug(t, 'skipped:hidden');
      if (t.rects.length === 0) return trackerDebug(t, 'skipped:no-fields');
      return trackerDebug(t, 'skipped:not-captured');
    });
    return finish(session, enabled, decision, debugTrackers);
  }

  if (session.surface === 'window') {
    const candidates = visibleWithFields.filter((t) =>
      windowMatchesFrame(t.geometry!, session.frameWidth, session.frameHeight),
    );

    let decision: MaskingDecision;
    let matchedTabId: number | null = null;
    let matchedRects: Rect[] = [];
    if (candidates.length === 1) {
      const t = candidates[0]!;
      matchedTabId = t.tabId;
      matchedRects = mapRects(t, normalizeWindowRect);
      decision =
        matchedRects.length === 0
          ? { maskRects: [], blurTabIds: [t.tabId] }
          : { maskRects: matchedRects, blurTabIds: [] };
    } else {
      decision = { maskRects: [], blurTabIds: visibleWithFields.map((t) => t.tabId) };
    }

    const debugTrackers = trackers.map((t) => {
      if (!t.visible) return trackerDebug(t, 'skipped:hidden');
      if (t.rects.length === 0) return trackerDebug(t, 'skipped:no-fields');
      if (t.geometry === null) return trackerDebug(t, 'blur:no-geometry');
      const matchesAspect = windowMatchesFrame(t.geometry, session.frameWidth, session.frameHeight);
      if (!matchesAspect) return trackerDebug(t, 'blur:no-aspect-match');
      if (t.tabId === matchedTabId) {
        return trackerDebug(
          t,
          matchedRects.length === 0 ? 'blur:unmapped-rects' : `masked:${matchedRects.length}`,
        );
      }
      return trackerDebug(t, 'blur:ambiguous-candidates');
    });
    return finish(session, enabled, decision, debugTrackers);
  }

  // monitor
  const maskRects: Rect[] = [];
  const blurTabIds: number[] = [];
  const debugTrackers: TrackerDebug[] = [];
  for (const t of trackers) {
    if (!t.visible) {
      debugTrackers.push(trackerDebug(t, 'skipped:hidden'));
      continue;
    }
    if (t.rects.length === 0) {
      debugTrackers.push(trackerDebug(t, 'skipped:no-fields'));
      continue;
    }
    if (t.geometry === null) {
      debugTrackers.push(trackerDebug(t, 'blur:no-geometry'));
      continue;
    }
    if (!monitorMatchesFrame(t.geometry, session.frameWidth, session.frameHeight)) {
      blurTabIds.push(t.tabId);
      debugTrackers.push(trackerDebug(t, 'blur:aspect-mismatch'));
      continue;
    }
    const rects = mapRects(t, normalizeMonitorRect);
    if (rects.length === 0) {
      blurTabIds.push(t.tabId);
      debugTrackers.push(trackerDebug(t, 'blur:rects-out-of-frame'));
    } else {
      maskRects.push(...rects);
      debugTrackers.push(trackerDebug(t, `masked:${rects.length}`));
    }
  }
  return finish(session, enabled, { maskRects, blurTabIds }, debugTrackers);
}
