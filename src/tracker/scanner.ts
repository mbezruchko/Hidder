import { isSensitiveField } from '../shared/fieldMatcher';
import type { Rect } from '../shared/messages';

export function findSensitiveInputs(doc: Document): HTMLInputElement[] {
  const inputs = Array.from(doc.querySelectorAll('input'));
  return inputs.filter((el) =>
    isSensitiveField({
      type: el.getAttribute('type'),
      autocomplete: el.getAttribute('autocomplete'),
      name: el.getAttribute('name'),
      id: el.id || null,
      placeholder: el.getAttribute('placeholder'),
      ariaLabel: el.getAttribute('aria-label'),
    }),
  );
}

/**
 * Viewport rects (CSS px) of visible sensitive fields in this document and
 * any same-origin iframes, offset-composed into the top document's viewport.
 */
export function collectFieldRects(doc: Document, offsetX = 0, offsetY = 0): Rect[] {
  const rects: Rect[] = [];

  for (const el of findSensitiveInputs(doc)) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    rects.push({ x: r.x + offsetX, y: r.y + offsetY, width: r.width, height: r.height });
  }

  for (const iframe of Array.from(doc.querySelectorAll('iframe'))) {
    let innerDoc: Document | null = null;
    try {
      innerDoc = iframe.contentDocument; // throws/null for cross-origin
    } catch {
      continue;
    }
    if (!innerDoc) continue;
    const fr = iframe.getBoundingClientRect();
    if (fr.width <= 0 || fr.height <= 0) continue;
    rects.push(...collectFieldRects(innerDoc, offsetX + fr.x, offsetY + fr.y));
  }

  return rects;
}
