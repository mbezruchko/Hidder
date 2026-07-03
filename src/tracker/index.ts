import {
  BUS_SOURCE,
  PORT_NAME,
  type BusEnvelope,
  type MainWorldMessage,
  type PortFromBackground,
  type PortToBackground,
  type Rect,
  type WindowGeometry,
} from '../shared/messages';
import { collectFieldRects } from './scanner';
import { applyLocalBlur, removeLocalBlur } from './localBlur';

const topFrame = window === window.top;
// Same-origin iframe fields are already covered by the top frame's rect
// composition (see scanner.ts), so only cross-origin iframes — invisible to
// the top frame's DOM walk — need their own local blur fallback.
const crossOriginFrame =
  !topFrame &&
  (() => {
    try {
      void window.top!.document;
      return false;
    } catch {
      return true;
    }
  })();
const POLL_MS = 100;
const IFRAME_POLL_MS = 500;
const RECONNECT_MS = 1000;

let captureHandle: string | null = null;
if (topFrame) {
  try {
    captureHandle = crypto.randomUUID();
    navigator.mediaDevices.setCaptureHandleConfig({
      handle: captureHandle,
      exposeOrigin: false,
      permittedOrigins: ['*'],
    });
  } catch {
    captureHandle = null; // API unavailable — background falls back to local blur
  }
}

let port: chrome.runtime.Port | null = null;
let tracking = false;
let localBlurOn = false;
let blurIframesFlag = false; // only meaningful for cross-origin iframes
let pollTimer: number | undefined;
let lastSent = '';
// Pointer-event calibration of the viewport origin relative to the window
// origin (see snapshotGeometry / chromeOffsets in shared/geometry.ts).
// Registered unconditionally at script start — cheap, and calibration data
// must already exist before a share/track session begins.
let viewportOffsetX: number | undefined;
let viewportOffsetY: number | undefined;
if (topFrame) {
  const calibrate = (e: MouseEvent): void => {
    viewportOffsetX = e.screenX - e.clientX - window.screenX;
    viewportOffsetY = e.screenY - e.clientY - window.screenY;
  };
  window.addEventListener('mousemove', calibrate, { passive: true, capture: true });
  window.addEventListener('mousedown', calibrate, { passive: true, capture: true });
}
// Focus/blur transitions drive whether stream masks are safe to paint (see
// masking.ts): react immediately instead of waiting for the next poll tick,
// so switching to another app doesn't leave floating boxes on screen.
if (topFrame) {
  const onFocusChange = (): void => {
    if (tracking) poll();
  };
  window.addEventListener('focus', onFocusChange);
  window.addEventListener('blur', onFocusChange);
}
const pendingMainMessages: MainWorldMessage[] = [];
// Cache of live 'session-started' payloads, keyed by sessionId. The capturing
// tab's bridge sees every session-lifecycle message, so it can re-announce
// sessions to the background after a service-worker restart wipes its memory.
const sessionCache = new Map<string, MainWorldMessage>();

function snapshotGeometry(): WindowGeometry {
  return {
    screenX: window.screenX,
    screenY: window.screenY,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    viewportOffsetX,
    viewportOffsetY,
  };
}

function send(msg: PortToBackground): void {
  try {
    port?.postMessage(msg);
  } catch {
    // port died between checks; onDisconnect will reconnect
  }
}

function poll(): void {
  // self-protection: keep fields blurred even if the page resets inline styles
  if (localBlurOn) applyLocalBlur(document);
  if (!topFrame) return;
  const update = {
    kind: 'fields-update' as const,
    rects: collectFieldRects(document),
    geometry: snapshotGeometry(),
    visible: document.visibilityState === 'visible',
    focused: document.hasFocus(),
  };
  const key = JSON.stringify(update);
  if (key === lastSent) return;
  lastSent = key;
  send(update);
}

function startTracking(blurIframes: boolean): void {
  if (!topFrame) {
    // React to the flag even if tracking is already active (e.g. the toggle
    // flips mid-share): startTracking is idempotent but must still transition
    // self-blur on/off both ways.
    blurIframesFlag = blurIframes;
    if (crossOriginFrame && blurIframesFlag) {
      localBlurOn = true;
      applyLocalBlur(document);
    } else if (localBlurOn) {
      localBlurOn = false;
      removeLocalBlur();
    }
  }
  if (tracking) return;
  tracking = true;
  lastSent = '';
  pollTimer = window.setInterval(poll, topFrame ? POLL_MS : IFRAME_POLL_MS);
  poll();
}

function stopTracking(): void {
  tracking = false;
  if (pollTimer !== undefined) window.clearInterval(pollTimer);
  pollTimer = undefined;
  localBlurOn = false;
  removeLocalBlur();
}

function handlePortMessage(msg: PortFromBackground): void {
  switch (msg.kind) {
    case 'tracking-start':
      startTracking(msg.blurIframes);
      break;
    case 'tracking-stop':
      stopTracking();
      break;
    case 'local-blur':
      if (!topFrame) break; // iframes manage their own blur
      localBlurOn = msg.on;
      if (msg.on) applyLocalBlur(document);
      else removeLocalBlur();
      break;
    case 'mask-rects':
      window.postMessage(
        { source: BUS_SOURCE, payload: msg } satisfies BusEnvelope,
        '*',
      );
      break;
  }
}

function connect(): void {
  try {
    port = chrome.runtime.connect({ name: PORT_NAME });
  } catch {
    port = null;
    window.setTimeout(connect, RECONNECT_MS);
    return;
  }
  port.onMessage.addListener(handlePortMessage);
  port.onDisconnect.addListener(() => {
    port = null;
    window.setTimeout(connect, RECONNECT_MS);
  });
  send({ kind: 'tracker-hello', captureHandle, topFrame });
  for (const s of sessionCache.values()) send(s);
  lastSent = ''; // re-announce state after reconnect
  while (pendingMainMessages.length > 0) send(pendingMainMessages.shift()!);
  if (tracking && topFrame) poll();
}

// Relay MAIN world session messages to the background.
window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window) return;
  const env = e.data as BusEnvelope | undefined;
  if (!env || env.source !== BUS_SOURCE) return;
  const payload = env.payload as MainWorldMessage;
  if (
    payload.kind !== 'session-started' &&
    payload.kind !== 'capture-handle-changed' &&
    payload.kind !== 'session-ended'
  ) {
    return; // ignore our own isolated->MAIN messages echoing back
  }
  if (payload.kind === 'session-started') {
    sessionCache.set(payload.sessionId, payload);
  } else if (payload.kind === 'capture-handle-changed') {
    const c = sessionCache.get(payload.sessionId);
    if (c && c.kind === 'session-started') c.captureHandle = payload.captureHandle;
  } else if (payload.kind === 'session-ended') {
    sessionCache.delete(payload.sessionId);
  }
  if (port) send(payload);
  else pendingMainMessages.push(payload);
});

connect();

if (topFrame) {
  void fetch(chrome.runtime.getURL('maskWorker.js'))
    .then((r) => r.text())
    .then((code) => {
      window.postMessage(
        { source: BUS_SOURCE, payload: { kind: 'worker-source', code } } satisfies BusEnvelope,
        '*',
      );
    })
    .catch(() => {
      // worker bundle unavailable — MAIN world keeps main-thread processing
    });
}

export {}; // keep this file a module
