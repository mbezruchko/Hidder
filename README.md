# hidder

Chrome extension that hides email, login and password fields in browser screen
sharing. You see your page normally; viewers of your shared screen see the
fields heavily pixelated (frosted) — no legible text, no glyph shapes,
just a chunky mosaic of averaged color.

## How it works

- A MAIN-world content script intercepts `getDisplayMedia` on every page, so
  any in-browser share (Google Meet, Zoom web, Discord web, …) flows through a
  masking pipeline (`MediaStreamTrackProcessor → TransformStream →
  MediaStreamTrackGenerator`).
- A content script on every page tracks the rectangles of sensitive fields
  (`type=password/email`, autocomplete attributes, name/id/placeholder
  heuristics).
- The background service worker maps those rectangles into the captured frame:
  - **Tab share** — exact, via the Capture Handle API.
  - **Window / full-screen share** — geometry heuristics
    (window position + browser chrome offsets, aspect-ratio matching).
- When mapping cannot be established confidently, the affected page gets a
  local CSS blur instead (fail-safe: protection always, comfort when possible).

## Limitations

- Shares initiated by **desktop apps** (Zoom/Teams native clients) are not
  detectable by a Chrome extension — nothing is masked there.
- Cross-origin iframes with login forms fall back to local CSS blur.
- Multi-monitor full-screen shares are best-effort: fields that cannot be
  placed in the captured frame get local CSS blur.
- Monitor shares where another application's window overlaps a sensitive field
  region: the mask is still painted (cosmetic over-masking, never a leak).
- During a window share of a *non-browser* window, visible browser tabs with
  sensitive fields get local CSS blur even though they are not captured
  (the extension cannot tell which window is being shared).
- Masking assumes the capturing site is not actively malicious: a hostile
  page that you grant capture to runs in the same context as the interceptor
  and can circumvent masking. The protection targets honest conferencing
  services and accidental exposure, not adversarial capture.

## Development

```bash
npm install
npm run build     # bundle to dist/
npm run watch     # rebuild on change
npm test          # unit tests (vitest)
npm run e2e       # Playwright end-to-end tests (headed Chromium)
```

Load `dist/` via `chrome://extensions` → Developer mode → Load unpacked.

## Incognito

Chrome disables extensions in incognito windows by default. Enable it per
extension: `chrome://extensions` → hidder → Details → **Allow in Incognito**.
The manifest declares `"incognito": "spanning"`, so one background worker
coordinates masking across regular and incognito windows — sharing from a
regular window masks fields in incognito tabs and vice versa.
