import type { Rect } from '../shared/messages';
import { maskTransformer } from './processor';

interface PipeMessage {
  kind: 'pipe';
  readable: ReadableStream<VideoFrame>;
  writable: WritableStream<VideoFrame>;
}
interface RectsMessage {
  kind: 'rects';
  rects: Rect[];
}

let rects: Rect[] = [];

// Announce startup: the main thread transfers the streams only after this,
// so a CSP-blocked worker (whose script never runs) is detected via the
// error event and the pipeline falls back to the main thread with the
// streams still intact (untransferred).
self.postMessage({ kind: 'ready' });

self.onmessage = (e: MessageEvent<PipeMessage | RectsMessage>) => {
  const msg = e.data;
  if (msg.kind === 'rects') {
    rects = msg.rects;
    return;
  }
  if (msg.kind === 'pipe') {
    void msg.readable
      .pipeThrough(new TransformStream(maskTransformer(() => rects)))
      .pipeTo(msg.writable)
      .catch(() => {
        self.postMessage({ kind: 'pipe-error' });
      });
  }
};

export {};
