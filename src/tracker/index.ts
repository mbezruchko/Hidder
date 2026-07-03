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
import {
  currentVisualViewport,
  rescalePointerClient,
  toVisualPoint,
  toVisualRect,
} from './viewportTransform';

// Guard against double-activation in this frame: injectIntoExistingTabs (background)
// can inject this script into a page that already has a live tracker from before an
// extension reload, and the old tracker may still be running (see goInert() below for
// why it doesn't just die on its own). Only the first tracker in a frame runs; a
// second injection is a silent no-op so it never captures the first one's local-blur
// state as its own "prior" filter (which would otherwise risk a permanent blur).
function initTracker(): void {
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
// rAF-rate sampling while tracking is active in the top frame: window drags
// and scrolls fire no JS event, so the only way to catch the resulting
// position change before the next paint is to sample every frame. poll() is
// diff-gated (see below), so idle frames send nothing — this only shortens
// the detection latency for actual motion. Doesn't tick in hidden tabs, so
// the 100ms setInterval below remains the backstop for tab-capture shares.
let rafHandle: number | undefined;
let lastSent = '';
// Raw pointer sample for viewport-origin calibration (see normalizeToDip in
// background/masking.ts, and chromeOffsets in shared/geometry.ts, which
// consume the viewportOffsetX/Y the background derives from it). Registered
// unconditionally at script start — cheap, and a sample must already exist
// before a share/track session begins.
//
// This used to compute the offset directly here (screenX - clientX -
// window.screenX), but that mixes units at page zoom != 100%: clientX is CSS
// px at the page's zoom level, while screenX/window.screenX are device-
// independent px. The tracker has no way to read the page's zoom factor
// (only the background can, via chrome.tabs.getZoom), so it now forwards the
// raw sample and leaves the zoom-aware subtraction to the background.
//
// screenX/screenY are stored window-relative (relScreenX/relScreenY), not
// absolute — an absolute sample goes stale the instant the window moves
// without the mouse moving. dpr is captured alongside clientX/clientY so
// snapshotGeometry can detect zoom drift between the sample and the next
// poll tick (see rescalePointerClient in viewportTransform.ts) — a stale
// sample's clientX/clientY are in OLD-zoom layout px, and without rescaling
// they'd be multiplied by the NEW zoom in normalizeToDip.
let pointer:
  | { relScreenX: number; relScreenY: number; clientX: number; clientY: number; dpr: number }
  | undefined;
if (topFrame) {
  const calibrate = (e: MouseEvent): void => {
    pointer = {
      relScreenX: e.screenX - window.screenX,
      relScreenY: e.screenY - window.screenY,
      clientX: e.clientX,
      clientY: e.clientY,
      dpr: window.devicePixelRatio,
    };
  };
  window.addEventListener('mousemove', calibrate, { passive: true, capture: true });
  window.addEventListener('mousedown', calibrate, { passive: true, capture: true });
  // WheelEvent extends MouseEvent, so the same handler works. Trackpad
  // scrolling and pinching emit wheel events without any mousemove — without
  // this, the sample goes stale during scroll/pinch and masks recalibrate
  // only when the mouse finally moves.
  window.addEventListener('wheel', calibrate as (e: Event) => void, {
    passive: true,
    capture: true,
  });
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
// Pinch zoom changes visualViewport scale/offset with no other JS event —
// react immediately instead of waiting for the next rAF/poll tick, so a mask
// doesn't visibly lag behind while the pinch gesture is still in progress.
// rAF sampling (see rafLoop) covers most of this already; these listeners
// just make the propagation deterministic instead of relying on frame timing.
if (topFrame) {
  const onVisualViewportChange = (): void => {
    if (tracking) poll();
  };
  window.visualViewport?.addEventListener('resize', onVisualViewportChange);
  window.visualViewport?.addEventListener('scroll', onVisualViewportChange);
}
const pendingMainMessages: MainWorldMessage[] = [];
// Cache of live 'session-started' payloads, keyed by sessionId. The capturing
// tab's bridge sees every session-lifecycle message, so it can re-announce
// sessions to the background after a service-worker restart wipes its memory.
const sessionCache = new Map<string, MainWorldMessage>();

function snapshotGeometry(): WindowGeometry {
  // pointer.clientX/Y are stored as raw layout-viewport coords at the dpr in
  // effect when the sample was taken (see `calibrate` above). Two independent
  // transforms bring them up to date for the CURRENT poll tick:
  //  1. zoom drift: a browser-zoom change (cmd +/-) since the sample was
  //     taken scales devicePixelRatio proportionally, so rescale clientX/Y by
  //     sampleDpr/currentDpr first — otherwise a stale sample gets multiplied
  //     by the NEW zoom in normalizeToDip and lands wrong until the next
  //     mousemove.
  //  2. pinch zoom: re-derive against the CURRENT visual viewport, since a
  //     pinch can change scale/offset between the mousemove sample and this
  //     poll tick. Pinch never touches devicePixelRatio, so this is
  //     orthogonal to step 1.
  // relScreenX/Y are window-relative device-independent px, unaffected by
  // either transform — left untouched.
  const visualPointer = pointer
    ? (() => {
        const rescaled = rescalePointerClient(
          { x: pointer.clientX, y: pointer.clientY },
          pointer.dpr,
          window.devicePixelRatio,
        );
        const p = toVisualPoint(rescaled.x, rescaled.y, currentVisualViewport(window));
        return { relScreenX: pointer.relScreenX, relScreenY: pointer.relScreenY, clientX: p.x, clientY: p.y };
      })()
    : undefined;
  return {
    screenX: window.screenX,
    screenY: window.screenY,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    pointer: visualPointer,
    // viewportOffsetX/Y are left undefined here — the background fills them
    // in after resolving this tab's zoom (see normalizeToDip).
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
  // collectFieldRects stays in layout-viewport space (iframe offset
  // composition happens there); pinch zoom (visualViewport scale/pan) only
  // affects what's actually on screen, so map to the physical viewport here,
  // at the send boundary, rather than inside the scanner.
  const vv = currentVisualViewport(window);
  const update = {
    kind: 'fields-update' as const,
    rects: collectFieldRects(document).map((r) => toVisualRect(r, vv)),
    geometry: snapshotGeometry(),
    visible: document.visibilityState === 'visible',
    focused: document.hasFocus(),
  };
  const key = JSON.stringify(update);
  if (key === lastSent) return;
  lastSent = key;
  send(update);
}

function rafLoop(): void {
  if (!tracking) return;
  poll();
  rafHandle = window.requestAnimationFrame(rafLoop);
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
  if (topFrame) rafHandle = window.requestAnimationFrame(rafLoop);
  poll();
}

function stopTracking(): void {
  tracking = false;
  if (pollTimer !== undefined) window.clearInterval(pollTimer);
  pollTimer = undefined;
  if (rafHandle !== undefined) window.cancelAnimationFrame(rafHandle);
  rafHandle = undefined;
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

// If the extension context is gone (this script is an orphan left over from
// before an extension reload), go fully inert: stop polling, drop any local
// blur, and detach the relay listener so a newly injected tracker can own the
// page cleanly instead of racing a zombie that would otherwise poll/reconnect
// forever and could capture a stale 'blur(8px)' as its own "prior" filter.
function goInert(): void {
  stopTracking();
  window.removeEventListener('message', handleWindowMessage);
}

function connect(): void {
  try {
    port = chrome.runtime.connect({ name: PORT_NAME });
  } catch {
    port = null;
    if (!chrome.runtime?.id) {
      goInert();
      return;
    }
    window.setTimeout(connect, RECONNECT_MS);
    return;
  }
  port.onMessage.addListener(handlePortMessage);
  port.onDisconnect.addListener(() => {
    port = null;
    if (!chrome.runtime?.id) {
      goInert();
      return;
    }
    window.setTimeout(connect, RECONNECT_MS);
  });
  send({ kind: 'tracker-hello', captureHandle, topFrame });
  for (const s of sessionCache.values()) send(s);
  lastSent = ''; // re-announce state after reconnect
  while (pendingMainMessages.length > 0) send(pendingMainMessages.shift()!);
  if (tracking && topFrame) poll();
}

// Relay MAIN world session messages to the background.
function handleWindowMessage(e: MessageEvent): void {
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
}
window.addEventListener('message', handleWindowMessage);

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
} // end initTracker

if ((window as { __hidderTracker?: boolean }).__hidderTracker) {
  // already active in this world — a live tracker (this frame's own, or one
  // injected earlier) owns the page; do nothing.
} else {
  (window as { __hidderTracker?: boolean }).__hidderTracker = true;
  initTracker();
}

export {}; // keep this file a module
