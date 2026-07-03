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
