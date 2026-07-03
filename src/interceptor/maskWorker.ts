import type { Rect } from '../shared/messages';
import { maskTransformer } from './processor';

interface PipeMessage {
  kind: 'pipe';
  readable: ReadableStream<VideoFrame>;
  writable: WritableStream<VideoFrame>;
  holdDeadlineMs: number;
}
interface RectsMessage {
  kind: 'rects';
  rects: Rect[];
}

let rects: Rect[] = [];
let rectsReceived = false;

// Announce startup: the main thread transfers the streams only after this,
// so a CSP-blocked worker (whose script never runs) is detected via the
// error event and the pipeline falls back to the main thread with the
// streams still intact (untransferred).
self.postMessage({ kind: 'ready' });

self.onmessage = (e: MessageEvent<PipeMessage | RectsMessage>) => {
  const msg = e.data;
  if (msg.kind === 'rects') {
    rects = msg.rects;
    rectsReceived = true;
    return;
  }
  if (msg.kind === 'pipe') {
    // Hold live frames until the first real rects delivery (or the deadline)
    // so the very start of a share never leaks unmasked frames while the
    // session/tracking round trip is still in flight.
    const startedAt = Date.now();
    const ready = () => rectsReceived || Date.now() - startedAt > msg.holdDeadlineMs;
    void msg.readable
      .pipeThrough(new TransformStream(maskTransformer(() => rects, ready)))
      .pipeTo(msg.writable)
      .catch(() => {
        self.postMessage({ kind: 'pipe-error' });
      });
  }
};

export {};
