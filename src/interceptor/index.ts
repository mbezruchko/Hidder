import {
  BUS_SOURCE,
  type BusEnvelope,
  type DisplaySurface,
  type IsolatedWorldMessage,
  type MainWorldMessage,
  type Rect,
} from '../shared/messages';
import { createMaskingPipeline } from './processor';

// MAIN world persists across extension reloads (unlike the isolated world), so
// the first-injected interceptor keeps patching getDisplayMedia for the whole
// document's lifetime. Re-injecting after an extension reload (or via
// injectIntoExistingTabs) must not re-patch: the original patch is self-contained
// and keeps working across reloads because all its I/O flows over
// window.postMessage, relayed by whichever isolated-world tracker is currently
// alive — so skip out early rather than wrapping getDisplayMedia twice.
if ((window as { __hidderInterceptor?: boolean }).__hidderInterceptor) {
  // already patched in this world — bail out before touching anything else.
} else {
  (window as { __hidderInterceptor?: boolean }).__hidderInterceptor = true;

  initInterceptor();
}

function initInterceptor(): void {
const sessions = new Map<string, (rects: Rect[]) => void>();

let workerSource: string | null = null;

window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window) return;
  const env = e.data as BusEnvelope | undefined;
  if (!env || env.source !== BUS_SOURCE) return;
  const payload = env.payload as IsolatedWorldMessage;
  if (payload.kind === 'mask-rects') {
    sessions.get(payload.sessionId)?.(payload.rects);
  } else if (payload.kind === 'worker-source') {
    workerSource = payload.code;
  }
});

function post(payload: MainWorldMessage): void {
  window.postMessage({ source: BUS_SOURCE, payload } satisfies BusEnvelope, '*');
}

function readCaptureHandle(track: MediaStreamTrack): string | null {
  try {
    return track.getCaptureHandle?.()?.handle ?? null;
  } catch {
    return null;
  }
}

/** Make the wrapped track look like the source to the page (Meet reads these). */
function forwardTrackInterface(masked: MediaStreamTrack, src: MediaStreamTrack): void {
  masked.getSettings = () => src.getSettings();
  masked.getCapabilities = () => src.getCapabilities();
  masked.getConstraints = () => src.getConstraints();
  masked.applyConstraints = (c) => src.applyConstraints(c);
  masked.getCaptureHandle = () => (src.getCaptureHandle ? src.getCaptureHandle() : null);
  masked.contentHint = src.contentHint;
}

function wrapStream(stream: MediaStream): MediaStream {
  const src = stream.getVideoTracks()[0];
  if (!src) return stream;

  const settings = src.getSettings();
  const surface = (settings.displaySurface ?? 'monitor') as DisplaySurface;
  const sessionId = crypto.randomUUID();

  console.debug(
    '[hidder] session',
    sessionId.slice(0, 8),
    'surface',
    surface,
    'settings',
    settings.width,
    'x',
    settings.height,
    'dpr-independent normalized mapping',
  );

  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    sessions.delete(sessionId);
    post({ kind: 'session-ended', sessionId });
  };

  let bailed = false;
  const { track: masked, setRects, dispose } = createMaskingPipeline(src, workerSource, () => {
    if (bailed) return;
    src.stop();
    end();
  });
  const nativeMaskedStop = masked.stop.bind(masked);
  sessions.set(sessionId, setRects);

  try {
    forwardTrackInterface(masked, src);

    post({
      kind: 'session-started',
      sessionId,
      surface,
      frameWidth: settings.width ?? 0,
      frameHeight: settings.height ?? 0,
      captureHandle: readCaptureHandle(src),
    });

    src.addEventListener('capturehandlechange', () => {
      post({ kind: 'capture-handle-changed', sessionId, captureHandle: readCaptureHandle(src) });
    });

    src.addEventListener('ended', end);

    masked.stop = () => {
      src.stop();
      nativeMaskedStop();
      end();
    };

    return new MediaStream([masked, ...stream.getAudioTracks()]);
  } catch (err) {
    // Bail-out must fail open with a LIVE original stream: never touch src here,
    // and suppress the pipeline's onError (which would stop src) once we bail.
    bailed = true;
    sessions.delete(sessionId);
    try {
      dispose();
    } catch {
      /* best effort */
    }
    try {
      nativeMaskedStop();
    } catch {
      /* best effort */
    }
    throw err;
  }
}

const original = MediaDevices.prototype.getDisplayMedia;
if (
  typeof original === 'function' &&
  typeof (window as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === 'function'
) {
  MediaDevices.prototype.getDisplayMedia = async function (
    this: MediaDevices,
    ...args: Parameters<MediaDevices['getDisplayMedia']>
  ): Promise<MediaStream> {
    const stream = await original.apply(this, args);
    try {
      return wrapStream(stream);
    } catch (err) {
      console.warn('[hidder] masking unavailable, passing stream through:', err);
      return stream;
    }
  };
}
} // end initInterceptor

export {};
