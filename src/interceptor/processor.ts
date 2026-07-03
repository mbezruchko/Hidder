import type { Rect } from '../shared/messages';

export const MASK_COLOR = '#5f6368';
const CORNER_RADIUS = 6;

// Module-level cache: createPolicy() throws if called twice with the same
// name, so the policy (or the fact that none is available) is resolved once
// and reused for every masking pipeline created in this document.
let ttPolicy: { createScriptURL(input: string): unknown } | null | undefined;

function trustedWorkerUrl(url: string): string {
  if (ttPolicy === undefined) {
    const tt = (
      globalThis as {
        trustedTypes?: {
          createPolicy(
            name: string,
            rules: { createScriptURL(input: string): string },
          ): { createScriptURL(input: string): unknown };
        };
      }
    ).trustedTypes;
    if (tt) {
      try {
        ttPolicy = tt.createPolicy('hidder-worker', { createScriptURL: (input) => input });
      } catch {
        ttPolicy = null; // page whitelists policy names and ours isn't allowed
      }
    } else {
      ttPolicy = null;
    }
  }
  return ttPolicy ? (ttPolicy.createScriptURL(url) as string) : url;
}

export function maskTransformer(
  getRects: () => Rect[],
  isReady?: () => boolean,
): Transformer<VideoFrame, VideoFrame> {
  let canvas: OffscreenCanvas | null = null;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;

  return {
    transform(frame, controller) {
      if (isReady && !isReady()) {
        // Hold live frames until the first real masking decision arrives (or
        // a fail-open deadline passes) so a capture never briefly leaks
        // unmasked frames while the session/tracking round trip is in flight.
        frame.close();
        return;
      }
      const rects = getRects();
      if (rects.length === 0) {
        controller.enqueue(frame); // passthrough: near-zero cost
        return;
      }
      const w = frame.displayWidth;
      const h = frame.displayHeight;
      if (!canvas || canvas.width !== w || canvas.height !== h) {
        canvas = new OffscreenCanvas(w, h);
        ctx = canvas.getContext('2d');
      }
      if (!ctx) {
        controller.enqueue(frame); // cannot draw — fail open
        return;
      }
      ctx.drawImage(frame, 0, 0, w, h);
      ctx.fillStyle = MASK_COLOR;
      for (const r of rects) {
        ctx.beginPath();
        ctx.roundRect(r.x * w, r.y * h, r.width * w, r.height * h, CORNER_RADIUS);
        ctx.fill();
      }
      const masked = new VideoFrame(canvas, {
        timestamp: frame.timestamp,
        duration: frame.duration ?? undefined,
      });
      frame.close();
      controller.enqueue(masked);
    },
  };
}

export function createMaskingPipeline(
  src: MediaStreamVideoTrack,
  workerSource?: string | null,
  onError?: () => void,
): { track: MediaStreamVideoTrack; setRects: (r: Rect[]) => void; dispose: () => void } {
  const processor = new MediaStreamTrackProcessor({ track: src });
  const generator = new MediaStreamTrackGenerator({ kind: 'video' });
  let rects: Rect[] = [];
  // Hold frames (in the main-thread/fallback pipeline) until the first real
  // mask-rects delivery, or this deadline, whichever comes first. The
  // background always sends a mask-rects (possibly empty) right after
  // session registration, so the deadline is a fail-open backstop.
  let rectsReceived = false;
  const startedAt = Date.now();
  const ready = () => rectsReceived || Date.now() - startedAt > 500;

  const runOnMainThread = () => {
    processor.readable
      .pipeThrough(new TransformStream(maskTransformer(() => rects, ready)))
      .pipeTo(generator.writable)
      .catch(() => {
        // mid-stream pipeline failure: nobody consumes frames anymore.
        // Stop the source so the page's generator track ends cleanly and no
        // unmasked capture keeps running without a consumer.
        onError?.();
      });
  };

  if (workerSource) {
    try {
      const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
      const worker = new Worker(trustedWorkerUrl(url));
      URL.revokeObjectURL(url);
      // A CSP-blocked blob worker does NOT throw in the constructor in Chrome:
      // it fires an async error event and its script never runs. So the
      // streams are transferred only after the worker reports 'ready'; until
      // then an error means "worker unavailable" and processing falls back to
      // the main thread with the streams still usable here.
      let mode: 'probing' | 'worker' | 'fallback' = 'probing';
      // Bound the probe: if neither 'ready' nor an error ever arrives (e.g.
      // the page shims Worker and swallows blob workers), fall back rather
      // than leave the generator producing zero frames forever. A late
      // 'ready' is ignored via the mode guard — no double-pipe possible.
      const probeTimer = setTimeout(() => {
        if (mode !== 'probing') return;
        mode = 'fallback';
        worker.terminate();
        runOnMainThread();
      }, 2000);
      worker.onerror = () => {
        if (mode === 'probing') {
          clearTimeout(probeTimer);
          mode = 'fallback';
          worker.terminate();
          runOnMainThread();
        } else if (mode === 'worker') {
          // mid-stream failure inside the worker: nobody consumes frames
          // anymore. Stop the source so the generator track ends cleanly.
          onError?.();
        }
      };
      worker.onmessage = (e: MessageEvent) => {
        const kind = (e.data as { kind?: string } | null)?.kind;
        if (kind === 'ready' && mode === 'probing') {
          clearTimeout(probeTimer);
          mode = 'worker';
          worker.postMessage(
            {
              kind: 'pipe',
              readable: processor.readable,
              writable: generator.writable,
              holdDeadlineMs: 500,
            },
            [processor.readable, generator.writable] as unknown as Transferable[],
          );
          // Only forward a real rects delivery (not the initial empty
          // default) — the worker holds frames itself until it sees one.
          if (rectsReceived) worker.postMessage({ kind: 'rects', rects });
        } else if (kind === 'pipe-error') {
          onError?.();
        }
      };
      src.addEventListener('ended', () => worker.terminate());
      return {
        track: generator as unknown as MediaStreamVideoTrack,
        setRects: (r) => {
          rects = r;
          rectsReceived = true;
          if (mode === 'worker') worker.postMessage({ kind: 'rects', rects: r });
        },
        dispose: () => worker.terminate(),
      };
    } catch {
      // worker construction failed synchronously — main-thread fallback below
    }
  }

  runOnMainThread();
  return {
    track: generator as unknown as MediaStreamVideoTrack,
    setRects: (r) => {
      rects = r;
      rectsReceived = true;
    },
    dispose: () => {},
  };
}
