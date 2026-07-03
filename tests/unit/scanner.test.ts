// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { findSensitiveInputs, collectFieldRects } from '../../src/tracker/scanner';

function mockRect(el: Element, r: { x: number; y: number; width: number; height: number }) {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({ ...r, top: r.y, left: r.x, right: r.x + r.width, bottom: r.y + r.height, toJSON: () => r }) as DOMRect;
}

describe('findSensitiveInputs', () => {
  it('finds password, email and heuristic-login inputs, skips plain ones', () => {
    document.body.innerHTML = `
      <input id="a" type="password">
      <input id="b" type="email">
      <input id="c" type="text" name="login">
      <input id="d" type="text" name="comment">
    `;
    const ids = findSensitiveInputs(document).map((el) => el.id);
    expect(ids).toEqual(['a', 'b', 'c']);
  });
});

describe('collectFieldRects', () => {
  it('returns viewport rects for visible sensitive fields, drops zero-size', () => {
    document.body.innerHTML = `
      <input id="a" type="password">
      <input id="b" type="email">
    `;
    mockRect(document.getElementById('a')!, { x: 10, y: 20, width: 100, height: 30 });
    // #b left with jsdom default zero-size rect -> dropped
    expect(collectFieldRects(document)).toEqual([{ x: 10, y: 20, width: 100, height: 30 }]);
  });

  it('composes rects from same-origin iframes with the iframe offset', () => {
    document.body.innerHTML = `<iframe id="f"></iframe>`;
    const iframe = document.getElementById('f') as HTMLIFrameElement;
    mockRect(iframe, { x: 50, y: 60, width: 400, height: 300 });
    const idoc = iframe.contentDocument!;
    idoc.body.innerHTML = `<input id="p" type="password">`;
    mockRect(idoc.getElementById('p')!, { x: 5, y: 6, width: 100, height: 30 });
    expect(collectFieldRects(document)).toEqual([{ x: 55, y: 66, width: 100, height: 30 }]);
  });
});
