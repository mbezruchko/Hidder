import { findSensitiveInputs } from './scanner';

const BLUR = 'blur(8px)';
const previous = new Map<HTMLElement, string>();

function pruneDetached(): void {
  for (const [el, prior] of previous) {
    if (el.isConnected) continue;
    if (prior) el.style.setProperty('filter', prior);
    else el.style.removeProperty('filter');
    previous.delete(el);
  }
}

function blurDocument(doc: Document): void {
  for (const el of findSensitiveInputs(doc)) {
    if (!previous.has(el)) {
      previous.set(el, el.style.filter);
    } else if (el.style.filter.includes(BLUR)) {
      continue;
    }
    el.style.setProperty('filter', BLUR, 'important');
  }

  // Same-origin iframes no longer self-blur (see tracker/index.ts), so the
  // top frame's local-blur fallback must cover their fields too.
  for (const iframe of Array.from(doc.querySelectorAll('iframe'))) {
    let innerDoc: Document | null = null;
    try {
      innerDoc = iframe.contentDocument; // throws/null for cross-origin
    } catch {
      continue;
    }
    if (!innerDoc) continue;
    blurDocument(innerDoc);
  }
}

export function applyLocalBlur(doc: Document): void {
  pruneDetached();
  blurDocument(doc);
}

export function removeLocalBlur(): void {
  for (const [el, prior] of previous) {
    if (prior) el.style.setProperty('filter', prior);
    else el.style.removeProperty('filter');
  }
  previous.clear();
}
