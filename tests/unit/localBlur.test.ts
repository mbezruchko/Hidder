// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { applyLocalBlur, removeLocalBlur } from '../../src/tracker/localBlur';

describe('local blur', () => {
  beforeEach(() => {
    removeLocalBlur();
    document.body.innerHTML = `
      <input id="a" type="password" style="filter: grayscale(1)">
      <input id="b" type="text" name="comment">
    `;
  });

  it('blurs sensitive fields only', () => {
    applyLocalBlur(document);
    expect((document.getElementById('a') as HTMLElement).style.filter).toContain('blur');
    expect((document.getElementById('b') as HTMLElement).style.filter).not.toContain('blur');
  });

  it('is idempotent and picks up new fields on re-apply', () => {
    applyLocalBlur(document);
    const added = document.createElement('input');
    added.type = 'email';
    added.id = 'c';
    document.body.appendChild(added);
    applyLocalBlur(document);
    expect((document.getElementById('c') as HTMLElement).style.filter).toContain('blur');
  });

  it('restores the previous inline filter on remove', () => {
    applyLocalBlur(document);
    removeLocalBlur();
    expect((document.getElementById('a') as HTMLElement).style.filter).toBe('grayscale(1)');
  });

  it('releases and restores fields detached from the DOM on re-apply', () => {
    applyLocalBlur(document);
    const a = document.getElementById('a') as HTMLElement;
    a.remove();
    applyLocalBlur(document); // prunes the detached element, restoring its filter
    expect(a.style.filter).toBe('grayscale(1)');
    document.body.appendChild(a);
    applyLocalBlur(document); // re-tracks with the correct prior value
    expect(a.style.filter).toContain('blur');
    removeLocalBlur();
    expect(a.style.filter).toBe('grayscale(1)');
  });

  it('reinstates blur when the page clears the inline filter', () => {
    applyLocalBlur(document);
    const a = document.getElementById('a') as HTMLElement;
    a.style.removeProperty('filter'); // page fights back
    applyLocalBlur(document);
    expect(a.style.filter).toContain('blur');
    removeLocalBlur();
    expect(a.style.filter).toBe('grayscale(1)'); // prior value survived the re-apply
  });

  it('recurses into same-origin iframes and restores them on remove', () => {
    document.body.innerHTML += `<iframe id="f"></iframe>`;
    const iframe = document.getElementById('f') as HTMLIFrameElement;
    const idoc = iframe.contentDocument!;
    idoc.body.innerHTML = `<input id="p" type="password" style="filter: grayscale(1)">`;
    applyLocalBlur(document);
    expect((idoc.getElementById('p') as HTMLElement).style.filter).toContain('blur');
    removeLocalBlur();
    expect((idoc.getElementById('p') as HTMLElement).style.filter).toBe('grayscale(1)');
  });
});
