import type { DecisionDebug, DisplaySurface, Rect, TrackerDebug, WindowGeometry } from '../shared/messages';
import {
  MASK_PADDING_CSS,
  absoluteScreenRect,
  normalizeMonitorRect,
  normalizeTabRect,
  normalizeWindowRect,
  monitorMatchesFrame,
  padRect,
  rectFullyInside,
  windowMatchesFrame,
} from '../shared/geometry';

export interface TrackerState {
  tabId: number;
  captureHandle: string | null;
  visible: boolean;
  rects: Rect[];
  geometry: WindowGeometry | null;
  focused: boolean;
  /** Extra mask padding (CSS px) covering displacement since the previous update. */
  motionPad: number;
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
    .map((r) => normalize(padRect(r, MASK_PADDING_CSS + t.motionPad), t.geometry!))
    .filter((r): r is Rect => r !== null);
}

/** Extra mask padding (CSS px) covering displacement since the previous update. */
export function computeMotionPad(
  prev: { rects: Rect[]; geometry: WindowGeometry | null } | null,
  next: { rects: Rect[]; geometry: WindowGeometry },
): number {
  if (!prev || !prev.geometry) return 0;

  // Rects are only comparable index-by-index; a count change (field
  // appeared/disappeared) means we can't attribute displacement per-rect, so
  // fall back to a conservative fixed pad rather than guessing.
  if (prev.rects.length !== next.rects.length) return 32;

  let delta = Math.max(
    Math.abs(next.geometry.screenX - prev.geometry.screenX),
    Math.abs(next.geometry.screenY - prev.geometry.screenY),
  );
  for (let i = 0; i < next.rects.length; i++) {
    const a = prev.rects[i]!;
    const b = next.rects[i]!;
    delta = Math.max(delta, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  }

  return Math.min(64, Math.round(delta * 2));
}

type MonitorMapResult =
  | { rects: Rect[] }
  | { blurred: true; reason: 'aspect-mismatch' | 'rects-out-of-frame' }
  | { occluded: true };

/** Non-focused trackers only: drop rects whose absolute screen position is
 * fully covered by a focused (frontmost) tracker's window — those fields
 * aren't visible in the stream at all, since the focused window is
 * guaranteed to be on top. Partial overlaps are kept whole (fail-safe). */
function dropOccludedRects(t: TrackerState, focusedBounds: Rect[]): Rect[] {
  if (t.focused || focusedBounds.length === 0) return t.rects;
  return t.rects.filter(
    (r) => !focusedBounds.some((bounds) => rectFullyInside(absoluteScreenRect(r, t.geometry!), bounds)),
  );
}

/** Shared per-tracker monitor-style mapping, used by the monitor branch and
 * the window-surface monitor fallback below. */
function monitorRectsOrBlur(
  t: TrackerState,
  frameWidth: number,
  frameHeight: number,
  focusedBounds: Rect[],
): MonitorMapResult {
  if (!monitorMatchesFrame(t.geometry!, frameWidth, frameHeight)) {
    return { blurred: true, reason: 'aspect-mismatch' };
  }
  const visibleRects = dropOccludedRects(t, focusedBounds);
  if (visibleRects.length === 0) return { occluded: true };
  const effective = visibleRects === t.rects ? t : { ...t, rects: visibleRects };
  const rects = mapRects(effective, normalizeMonitorRect);
  return rects.length === 0 ? { blurred: true, reason: 'rects-out-of-frame' } : { rects };
}

/** Focused (frontmost) window bounds, in absolute screen CSS px. Used to drop
 * masks for fields on a non-focused window that the focused window fully
 * covers (see dropOccludedRects). Note: some browsers (e.g. Dia) under-report
 * outerWidth/outerHeight, making this bounds region slightly smaller than the
 * window's true screen footprint — that only makes edge fields on the
 * occluded window slightly more likely to still be treated as visible (kept
 * masked), never a leak (a mask incorrectly dropped for a field that's
 * actually visible in the stream). */
function focusedWindowBounds(trackers: TrackerState[]): Rect[] {
  return trackers
    .filter((t) => t.focused && t.visible && t.geometry)
    .map((t) => ({
      x: t.geometry!.screenX,
      y: t.geometry!.screenY,
      width: t.geometry!.outerWidth,
      height: t.geometry!.outerHeight,
    }));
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

  // During window/monitor shares, mask rects are painted at screen coordinates.
  // If no browser tab has focus (user switched to another app), those rects
  // would float over that other app as visible gray boxes. Drop them — local
  // blur (which protects the page's own pixels) is unaffected. Tab capture
  // ('browser' surface) never shows other apps, so it ignores focus entirely.
  const browserFocused = trackers.some((t) => t.focused);

  // The focused tracker's window is guaranteed frontmost. Fields on a
  // non-focused tracker whose absolute screen rect falls fully inside it
  // aren't visible in the stream at all — see monitorRectsOrBlur.
  const focusedBounds = focusedWindowBounds(trackers);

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
    const outcomeByTabId = new Map<number, string>();

    if (candidates.length === 1) {
      const t = candidates[0]!;
      const rects = mapRects(t, (r, g) => normalizeWindowRect(r, g, session.frameWidth, session.frameHeight));
      decision =
        rects.length === 0
          ? { maskRects: [], blurTabIds: [t.tabId] }
          : { maskRects: rects, blurTabIds: [] };
      outcomeByTabId.set(t.tabId, rects.length === 0 ? 'blur:unmapped-rects' : `masked:${rects.length}`);
      for (const other of visibleWithFields) {
        if (other.tabId === t.tabId) continue;
        outcomeByTabId.set(other.tabId, 'blur:no-aspect-match');
      }
    } else if (candidates.length > 1) {
      decision = { maskRects: [], blurTabIds: visibleWithFields.map((t) => t.tabId) };
      for (const t of visibleWithFields) {
        outcomeByTabId.set(t.tabId, candidates.includes(t) ? 'blur:ambiguous-candidates' : 'blur:no-aspect-match');
      }
    } else {
      // Some Chromium forks report full-screen captures as displaySurface 'window'.
      // When no window aspect-matches but the frame is exactly a tracker's native
      // screen size, treat it as an unscaled monitor capture — the mapping is
      // unambiguous, and a real (non-fullscreen) window share can never have
      // frame dims equal to the full screen, so this cannot mis-place masks.
      const maskRects: Rect[] = [];
      const blurTabIds: number[] = [];
      for (const t of visibleWithFields) {
        const isNativeScreenCapture =
          t.geometry!.screenWidth === session.frameWidth && t.geometry!.screenHeight === session.frameHeight;
        if (!isNativeScreenCapture) {
          blurTabIds.push(t.tabId);
          outcomeByTabId.set(t.tabId, 'blur:no-aspect-match');
          continue;
        }
        const result = monitorRectsOrBlur(t, session.frameWidth, session.frameHeight, focusedBounds);
        if ('occluded' in result) {
          outcomeByTabId.set(t.tabId, 'skipped:occluded-by-focused-window');
        } else if ('blurred' in result) {
          blurTabIds.push(t.tabId);
          outcomeByTabId.set(t.tabId, 'blur:unmapped-rects');
        } else {
          maskRects.push(...result.rects);
          outcomeByTabId.set(t.tabId, `masked:${result.rects.length} (monitor-fallback)`);
        }
      }
      decision = { maskRects, blurTabIds };
    }

    // Stream masks are unsafe to paint when the browser has no focus (see
    // comment above) — drop them without touching the blur decisions.
    if (!browserFocused && decision.maskRects.length > 0) {
      decision = { maskRects: [], blurTabIds: decision.blurTabIds };
      for (const [tabId, outcome] of outcomeByTabId) {
        if (outcome.startsWith('masked:')) outcomeByTabId.set(tabId, 'skipped:browser-unfocused');
      }
    }

    const debugTrackers = trackers.map((t) => {
      if (!t.visible) return trackerDebug(t, 'skipped:hidden');
      if (t.rects.length === 0) return trackerDebug(t, 'skipped:no-fields');
      if (t.geometry === null) return trackerDebug(t, 'blur:no-geometry');
      return trackerDebug(t, outcomeByTabId.get(t.tabId)!);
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
    const result = monitorRectsOrBlur(t, session.frameWidth, session.frameHeight, focusedBounds);
    if ('occluded' in result) {
      debugTrackers.push(trackerDebug(t, 'skipped:occluded-by-focused-window'));
    } else if ('blurred' in result) {
      blurTabIds.push(t.tabId);
      debugTrackers.push(
        trackerDebug(t, result.reason === 'aspect-mismatch' ? 'blur:aspect-mismatch' : 'blur:rects-out-of-frame'),
      );
    } else if (!browserFocused) {
      debugTrackers.push(trackerDebug(t, 'skipped:browser-unfocused'));
    } else {
      maskRects.push(...result.rects);
      debugTrackers.push(trackerDebug(t, `masked:${result.rects.length}`));
    }
  }
  return finish(session, enabled, { maskRects, blurTabIds }, debugTrackers);
}
