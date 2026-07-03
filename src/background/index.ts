import {
  PORT_NAME,
  type DecisionDebug,
  type PortFromBackground,
  type PortToBackground,
  type StatusRequest,
  type StatusResponse,
} from '../shared/messages';
import { computeMotionPad, decideMasking, type SessionState, type TrackerState } from './masking';

interface Conn {
  port: chrome.runtime.Port;
  tabId: number;
  topFrame: boolean;
  state: TrackerState | null; // null until tracker-hello (top frames only)
}

const conns = new Set<Conn>();
const sessions = new Map<string, { conn: Conn; state: SessionState }>();
let enabled = true;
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

function recompute(): void {
  const states = trackerStates();
  const blur = new Set<number>();
  let maskCount = 0;
  const debug: DecisionDebug[] = [];

  for (const { conn, state } of sessions.values()) {
    const decision = decideMasking(state, states, enabled);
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
          motionPad: 0,
        };
      }
      if (sessions.size > 0) sendTo(conn, { kind: 'tracking-start', blurIframes: enabled });
      break;
    case 'fields-update':
      if (conn.state) {
        const prev = conn.state.geometry
          ? { rects: conn.state.rects, geometry: conn.state.geometry }
          : null;
        conn.state.motionPad = computeMotionPad(prev, { rects: msg.rects, geometry: msg.geometry });
        conn.state.rects = msg.rects;
        conn.state.geometry = msg.geometry;
        conn.state.visible = msg.visible;
        conn.state.focused = msg.focused;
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

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  const tabId = port.sender?.tab?.id;
  if (tabId === undefined) return;
  const conn: Conn = { port, tabId, topFrame: false, state: null };
  conns.add(conn);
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
