export type DisplaySurface = 'browser' | 'window' | 'monitor';

/**
 * Generic rectangle. Semantics depend on context:
 * - viewport rects: CSS pixels relative to the viewport
 * - normalized rects: fractions of the captured frame, in [0..1]
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Snapshot of window placement, all in CSS pixels. */
export interface WindowGeometry {
  screenX: number;
  screenY: number;
  outerWidth: number;
  outerHeight: number;
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
}

// ---- window.postMessage bus between MAIN world and isolated world ----

export const BUS_SOURCE = 'hidder-bus';

export interface BusEnvelope {
  source: typeof BUS_SOURCE;
  payload: MainWorldMessage | IsolatedWorldMessage;
}

/** MAIN world (interceptor) -> isolated world (bridge). */
export type MainWorldMessage =
  | {
      kind: 'session-started';
      sessionId: string;
      surface: DisplaySurface;
      frameWidth: number;
      frameHeight: number;
      captureHandle: string | null;
    }
  | { kind: 'capture-handle-changed'; sessionId: string; captureHandle: string | null }
  | { kind: 'session-ended'; sessionId: string };

/** isolated world (bridge) -> MAIN world (processor). */
export type IsolatedWorldMessage =
  | { kind: 'mask-rects'; sessionId: string; rects: Rect[] }
  | { kind: 'worker-source'; code: string };

// ---- chrome.runtime port between isolated content script and background ----

export const PORT_NAME = 'hidder';

/** content script -> background. Session messages are relayed MainWorldMessages. */
export type PortToBackground =
  | { kind: 'tracker-hello'; captureHandle: string | null; topFrame: boolean }
  | { kind: 'fields-update'; rects: Rect[]; geometry: WindowGeometry; visible: boolean }
  | MainWorldMessage;

/** background -> content script. mask-rects is relayed on to the MAIN world. */
export type PortFromBackground =
  | { kind: 'tracking-start'; blurIframes: boolean }
  | { kind: 'tracking-stop' }
  | { kind: 'local-blur'; on: boolean }
  | IsolatedWorldMessage;

// ---- popup <-> background one-shot messages ----

export interface StatusRequest {
  kind: 'get-status';
}

export interface StatusResponse {
  sharing: boolean;
  maskedFieldCount: number;
}
