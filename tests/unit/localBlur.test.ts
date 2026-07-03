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
});
