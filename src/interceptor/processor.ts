import type { Rect } from '../shared/messages';

export const MASK_COLOR = '#5f6368';
const CORNER_RADIUS = 6;

export function maskTransformer(getRects: () => Rect[]): Transformer<VideoFrame, VideoFrame> {
  let canvas: OffscreenCanvas | null = null;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;

  return {
    transform(frame, controller) {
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

  const runOnMainThread = () => {
    processor.readable
      .pipeThrough(new TransformStream(maskTransformer(() => rects)))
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
      const worker = new Worker(url);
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
            { kind: 'pipe', readable: processor.readable, writable: generator.writable },
            [processor.readable, generator.writable] as unknown as Transferable[],
          );
          worker.postMessage({ kind: 'rects', rects });
        } else if (kind === 'pipe-error') {
          onError?.();
        }
      };
      src.addEventListener('ended', () => worker.terminate());
      return {
        track: generator as unknown as MediaStreamVideoTrack,
        setRects: (r) => {
          rects = r;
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
    },
    dispose: () => {},
  };
}
