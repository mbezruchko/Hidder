import { findSensitiveInputs } from './scanner';

const BLUR = 'blur(8px)';
const previous = new Map<HTMLElement, string>();

export function applyLocalBlur(doc: Document): void {
  for (const el of findSensitiveInputs(doc)) {
    if (previous.has(el)) continue;
    previous.set(el, el.style.filter);
    el.style.setProperty('filter', BLUR, 'important');
  }
}

export function removeLocalBlur(): void {
  for (const [el, prior] of previous) {
    if (prior) el.style.setProperty('filter', prior);
    else el.style.removeProperty('filter');
  }
  previous.clear();
}
