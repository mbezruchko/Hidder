import {
  PORT_NAME,
  type DecisionDebug,
  type PortFromBackground,
  type PortToBackground,
  type Rect,
  type StatusRequest,
  type StatusResponse,
  type TogglePanelCommand,
  type WindowGeometry,
} from '../shared/messages';
import { computeMotionExtension, decideMasking, normalizeToDip, type SessionState, type TrackerState } from './masking';

interface RawFieldsUpdate {
  rects: Rect[];
  geometry: WindowGeometry;
  visible: boolean;
  focused: boolean;
}

interface Conn {
  port: chrome.runtime.Port;
  tabId: number;
  topFrame: boolean;
  state: TrackerState | null; // null until tracker-hello (top frames only)
  /** This tab's current page zoom factor (chrome.tabs.getZoom), 1 until resolved. */
  zoom: number;
  /** Last fields-update as received from the tracker, pre-normalizeToDip. Kept
   * so a zoom change (chrome.tabs.onZoomChange) can re-derive TrackerState
   * immediately instead of waiting for the next poll tick. */
  lastRaw: RawFieldsUpdate | null;
}

const conns = new Set<Conn>();
const sessions = new Map<string, { conn: Conn; state: SessionState }>();
let enabled = true;
// Whether the browser is the frontmost app (any window focused). Drives whether
// stream masks are safe to paint (see masking.ts). Sourced from chrome.windows,
// NOT any tab's document.hasFocus() — the latter also drops when focus moves to
// the omnibox or the extension's own toolbar icon while the browser stays
// frontmost. Defaults true so masks stay put until proven otherwise (protective).
let browserFrontmost = true;
let lastMaskCount = 0;
let lastDebug: DecisionDebug[] = [];

void chrome.storage.local.get({ enabled: true }).then((v) => {
  enabled = Boolean(v.enabled);
  recompute();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.enabled) {
    enabled = Boolean(changes.enabled.newValue);
    recompute();
    // iframe trackers gate their self-blur on this flag; re-arm them on toggle.
    if (sessions.size > 0) broadcast({ kind: 'tracking-start', blurIframes: enabled });
  }
});

function sendTo(conn: Conn, msg: PortFromBackground): void {
  try {
    conn.port.postMessage(msg);
  } catch {
    // disconnected; onDisconnect cleans up
  }
}

function broadcast(msg: PortFromBackground): void {
  for (const conn of conns) sendTo(conn, msg);
}

function trackerStates(): TrackerState[] {
  return [...conns]
    .filter((c) => c.topFrame && c.state !== null)
    .map((c) => c.state!);
}

/** Re-derive `conn.state` from the last raw fields-update (as received from
 * the tracker, in zoomed CSS px) at the conn's current zoom factor. Used both
 * for a fresh fields-update and to re-normalize immediately after a zoom
 * change, without waiting for the next poll tick. */
function applyRawUpdate(conn: Conn): void {
  if (!conn.state || !conn.lastRaw) return;
  const { visible, focused, ...raw } = conn.lastRaw;
  const normalized = normalizeToDip(raw, conn.zoom);
  const prev = conn.state.geometry ? { rects: conn.state.rects, geometry: conn.state.geometry } : null;
  conn.state.motion = computeMotionExtension(prev, normalized);
  conn.state.rects = normalized.rects;
  conn.state.geometry = normalized.geometry;
  conn.state.visible = visible;
  conn.state.focused = focused;
}

function setZoom(conn: Conn, zoom: number): void {
  conn.zoom = zoom;
  if (conn.lastRaw) {
    applyRawUpdate(conn);
    recompute();
  }
}

function recompute(): void {
  const states = trackerStates();
  const blur = new Set<number>();
  let maskCount = 0;
  const debug: DecisionDebug[] = [];

  for (const { conn, state } of sessions.values()) {
    const decision = decideMasking(state, states, enabled, browserFrontmost);
    maskCount += decision.maskRects.length;
    debug.push(decision.debug);
    sendTo(conn, { kind: 'mask-rects', sessionId: state.sessionId, rects: decision.maskRects });
    for (const id of decision.blurTabIds) blur.add(id);
  }
  lastMaskCount = maskCount;
  lastDebug = debug;
  console.debug('[hidder]', JSON.stringify(debug));

  for (const conn of conns) {
    if (!conn.topFrame) continue;
    sendTo(conn, { kind: 'local-blur', on: enabled && blur.has(conn.tabId) });
  }
}

function handleMessage(conn: Conn, msg: PortToBackground): void {
  switch (msg.kind) {
    case 'tracker-hello':
      if (conn.topFrame) {
        conn.state = {
          tabId: conn.tabId,
          captureHandle: msg.captureHandle,
          visible: true,
          rects: [],
          geometry: null,
          // Default to focused: fields-update arrives within ~100ms of tracking
          // start and overwrites this, so the staleness window is negligible —
          // and failing toward "focused" keeps masks (protective) rather than
          // dropping them (which would be the wrong failure direction).
          focused: true,
          motion: { left: 0, right: 0, top: 0, bottom: 0 },
        };
      }
      if (sessions.size > 0) sendTo(conn, { kind: 'tracking-start', blurIframes: enabled });
      break;
    case 'fields-update':
      if (conn.state) {
        conn.lastRaw = { rects: msg.rects, geometry: msg.geometry, visible: msg.visible, focused: msg.focused };
        applyRawUpdate(conn);
        recompute();
      }
      break;
    case 'session-started': {
      const wasIdle = sessions.size === 0;
      sessions.set(msg.sessionId, {
        conn,
        state: {
          sessionId: msg.sessionId,
          tabId: conn.tabId,
          surface: msg.surface,
          frameWidth: msg.frameWidth,
          frameHeight: msg.frameHeight,
          captureHandle: msg.captureHandle,
        },
      });
      if (wasIdle) broadcast({ kind: 'tracking-start', blurIframes: enabled });
      recompute();
      break;
    }
    case 'capture-handle-changed': {
      const s = sessions.get(msg.sessionId);
      if (s) {
        s.state.captureHandle = msg.captureHandle;
        recompute();
      }
      break;
    }
    case 'session-ended':
      endSession(msg.sessionId);
      break;
  }
}

function endSession(sessionId: string): void {
  sessions.delete(sessionId);
  if (sessions.size === 0) {
    lastMaskCount = 0;
    lastDebug = [];
    broadcast({ kind: 'tracking-stop' });
  } else {
    recompute();
  }
}

// Page zoom (chrome.tabs.getZoom/onZoomChange) is only visible to the
// background — content scripts have no API for it — so masking normalizes
// rects/geometry into DIP here (see normalizeToDip) rather than in the
// tracker. Pinch zoom (visualViewport.scale) is a separate, orthogonal
// mechanism and is intentionally out of scope.
try {
  chrome.tabs.onZoomChange.addListener((info) => {
    for (const conn of conns) {
      if (conn.tabId === info.tabId) setZoom(conn, info.newZoomFactor);
    }
  });
} catch {
  // onZoomChange unavailable in this environment — conns stay at zoom 1
}

// Track whether the browser is the frontmost app. onFocusChanged reports
// WINDOW_ID_NONE only when focus leaves the browser entirely (another app);
// focusing the omnibox or clicking the extension's own toolbar icon keeps a
// real window id, so masks are NOT dropped just because the panel was opened.
try {
  void chrome.windows
    .getLastFocused()
    .then((w) => {
      browserFrontmost = w.focused ?? true;
      recompute();
    })
    .catch(() => {});
  chrome.windows.onFocusChanged.addListener((windowId) => {
    const next = windowId !== chrome.windows.WINDOW_ID_NONE;
    if (next === browserFrontmost) return;
    browserFrontmost = next;
    recompute();
  });
} catch {
  // windows API unavailable in this environment — stay frontmost (protective)
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  const tabId = port.sender?.tab?.id;
  if (tabId === undefined) return;
  const conn: Conn = { port, tabId, topFrame: false, state: null, zoom: 1, lastRaw: null };
  conns.add(conn);
  try {
    void chrome.tabs.getZoom(tabId).then((z) => setZoom(conn, z)).catch(() => {});
  } catch {
    // getZoom unavailable in this environment — conn stays at the default zoom of 1
  }
  port.onMessage.addListener((msg: PortToBackground) => {
    if (msg.kind === 'tracker-hello') conn.topFrame = msg.topFrame;
    handleMessage(conn, msg);
  });
  port.onDisconnect.addListener(() => {
    conns.delete(conn);
    // capturing tab went away -> its sessions are dead
    for (const [id, s] of sessions) {
      if (s.conn === conn) endSession(id);
    }
    recompute();
  });
});

chrome.runtime.onMessage.addListener(
  (msg: StatusRequest, _sender, sendResponse: (r: StatusResponse) => void) => {
    if (msg?.kind === 'get-status') {
      sendResponse({ sharing: sessions.size > 0, maskedFieldCount: lastMaskCount, debug: lastDebug });
    }
    return false;
  },
);

// The toolbar icon has no default_popup, so clicking it fires here. Toggle the
// in-page control panel overlay in the clicked tab.
chrome.action.onClicked.addListener((tab) => {
  const tabId = tab.id;
  if (tabId === undefined) return;
  const toggle = { kind: 'toggle-panel' } satisfies TogglePanelCommand;
  void chrome.tabs.sendMessage(tabId, toggle).catch(async () => {
    // No panel in this tab yet (opened before install/reload). Inject it, then toggle.
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['panel.js'] });
      await chrome.tabs.sendMessage(tabId, toggle);
    } catch {
      // Restricted page (chrome://, web store, PDF viewer) — can't inject.
    }
  });
});

// Content scripts only run in pages loaded after install/update — already-open
// tabs are otherwise unprotected until manually reloaded. Inject into them here.
chrome.runtime.onInstalled.addListener(() => {
  void injectIntoExistingTabs();
});

async function injectIntoExistingTabs(): Promise<void> {
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(
    tabs
      .filter((t) => t.id !== undefined && t.url !== undefined && /^(https?|file):/.test(t.url))
      .flatMap((t) => [
        chrome.scripting.executeScript({
          target: { tabId: t.id!, allFrames: true },
          files: ['tracker.js'],
          injectImmediately: true,
        }),
        chrome.scripting.executeScript({
          target: { tabId: t.id!, allFrames: true },
          files: ['interceptor.js'],
          world: 'MAIN',
          injectImmediately: true,
        }),
        chrome.scripting.executeScript({
          target: { tabId: t.id! },
          files: ['panel.js'],
          injectImmediately: true,
        }),
      ]),
  );
}

// e2e debug hook (harmless in production; not reachable from web pages)
(globalThis as Record<string, unknown>).__hidderDebug = () => ({
  sessions: sessions.size,
  trackers: conns.size,
  enabled,
  lastMaskCount,
});
