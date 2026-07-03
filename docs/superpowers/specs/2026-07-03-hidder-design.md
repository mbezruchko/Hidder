# hidder — Design Spec

**Date:** 2026-07-03
**Status:** Approved

## Problem

When a user shares their screen from the browser (Google Meet, Zoom web, Discord web, etc.), sensitive form fields — email, login, password — are visible to all viewers. Prefilled values (autofill) leak even without focus. The user typing must still see their fields normally; only the outgoing shared video should hide them.

## Goals

- Detect screen sharing initiated from within Chrome (any page calling `getDisplayMedia`).
- Hide email/login/password field contents **in the shared video stream only** — the local user sees the page unchanged.
- Cover all three capture surfaces: tab, window, full screen (monitor).
- Zero configuration; a minimal on/off toggle in the extension popup.
- No data leaves the browser. No network requests. No storage beyond the on/off setting.

## Non-Goals (v1)

- Detecting screen capture by desktop apps (Zoom/Teams/Slack native clients). Out of scope by decision — browser-share only.
- Cross-origin iframe rect composition (see Limitations).
- Firefox/Safari support. Chrome MV3 only (relies on Insertable Streams, Capture Handle).

## Key Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Share detection | Intercept `getDisplayMedia` in all pages | Only reliable in-browser signal; no OS API available to extensions |
| Blur scope | All sensitive fields, focused or not | Prefilled autofill values leak without focus |
| Field matching | Strict types + heuristics | `type=text` login fields are common; false positive cost is low |
| Local visibility | User sees fields normally; only the stream is masked | Hard requirement from user |
| Masking style | Opaque rounded fill, not gaussian blur | Blur leaks text length/shape; fill is airtight |
| Fallback | Local CSS blur when frame mapping is not confident | Fail-safe: protection always, comfort when possible |

## Architecture

Chrome extension, Manifest V3, TypeScript. Four components:

### 1. Interceptor (content script, `world: MAIN`, `document_start`, `<all_urls>`)

Patches `navigator.mediaDevices.getDisplayMedia` before page scripts run. On call:

1. Awaits the real stream from the original implementation.
2. Reads `videoTrack.getSettings().displaySurface` → `browser` | `window` | `monitor`.
3. Reads `videoTrack.getCaptureHandle()` (tab shares) to identify the captured tab.
4. Pipes the video track through the frame processor; returns a stream with the processed track to the page.
5. Notifies the background (via the isolated-world bridge) that sharing started; notifies again on track stop/end.

The calling page (Meet etc.) receives a normal `MediaStream` and is unaware of the substitution.

### 2. Frame processor (in the capturing page)

`MediaStreamTrackProcessor → TransformStream → MediaStreamTrackGenerator`.

- Empty rect list → frame passes through untouched (near-zero cost).
- Non-empty → draw the frame to an `OffscreenCanvas`, paint opaque rounded rectangles (with small padding) over each region, emit a new `VideoFrame`.
- Runs in a Worker (the processor's `readable` is transferable). If the page CSP blocks blob workers, falls back to main-thread processing.
- Handles track `stop`/`ended`: closes the pipeline, notifies background.

### 3. Field tracker (content script, isolated world, `<all_urls>`, `all_frames`)

Dormant until background broadcasts "sharing active". Then:

- **Finds sensitive fields:**
  - Strict: `input[type=password]`, `input[type=email]`, `autocomplete` ∈ {`username`, `email`, `current-password`, `new-password`, `tel`}.
  - Heuristic: `input[type=text]`/`input:not([type])` whose `name`/`id`/`placeholder`/`aria-label` matches `/login|user(name)?|e-?mail|phone|tel/i`.
- **Tracks rects:** `IntersectionObserver` + `ResizeObserver` + `MutationObserver` for added/removed fields; scroll/resize listeners with rAF throttling. Sends updates to background only on change and only while `document.visibilityState === 'visible'`.
- **Sends window geometry** alongside rects: `screenX/Y`, `outerWidth/Height`, `innerWidth/Height`, `devicePixelRatio`.
- **Registers a Capture Handle:** calls `setCaptureHandleConfig({ handle: <uuid>, exposeOrigin: false, permittedOrigins: ['*'] })` (top frame only) so the interceptor can identify this tab when it is tab-captured.
- **Local CSS blur fallback:** on background command, applies `filter: blur()` to sensitive fields directly (used when frame mapping is not confident).
- **Bridge duty:** the isolated-world script also relays `window.postMessage` traffic between the MAIN-world interceptor/processor and the background (MAIN world has no `chrome.runtime` access).

### 4. Background service worker

State machine + coordinate mapper.

- Tracks active capture sessions: capturing tab, surface type, frame dimensions, capture handle.
- Receives rect/geometry updates from all field trackers.
- Computes frame-space rects per surface:
  - **Tab (`browser`):** captured tab identified via capture handle uuid → tabId. Frame = tab viewport. `frameRect = viewportRect × devicePixelRatio`.
  - **Window (`window`):** find the browser window whose `outer dimensions × dpr` match the frame dimensions. Browser chrome offsets: top = `outerHeight − innerHeight`, sides = `(outerWidth − innerWidth) / 2`. Best-effort.
  - **Monitor (`monitor`):** absolute coords = `screenX/Y` + chrome offsets + viewport rect, scaled by dpr. Rects falling outside the frame are clamped/skipped — no misplaced masking. Multi-monitor: v1 best-effort; out-of-frame rects are simply dropped.
- **Confidence rule:** if the mapping for a tab with visible sensitive fields cannot be established (unknown window shared, geometry mismatch), command that tab's field tracker to apply local CSS blur instead.
- Pushes computed frame rects to the capturing page's processor (throttled, ≤30 Hz, only on change).

## Data Flow

```
Meet tab (MAIN world)  ──window.postMessage──>  bridge (isolated)  ──chrome.runtime──>  background
                                                                                            ↑
form tabs (isolated, rects + geometry)  ────────────────────────────────────────────────────┘

background  ──computed frame rects──>  bridge  ──window.postMessage──>  frame processor
```

Messages between MAIN world and isolated world use `window.postMessage` with a namespaced, nonce-tagged envelope so page scripts cannot spoof rect updates trivially (defense-in-depth; worst case is cosmetic over/under-masking).

## Error Handling

- `getDisplayMedia` rejection (user cancels picker) → pass rejection through unchanged, no session created.
- Processor pipeline error mid-stream → fail open for the call (page keeps original track — call must not break) but command all visible tabs to local CSS blur (fail safe for protection).
- Worker creation blocked by CSP → main-thread fallback, log once.
- Background service worker restart (MV3 lifetime) → sessions re-registered from interceptor heartbeat; field trackers re-announce on `chrome.runtime.connect` reconnect.
- Track cloned or constrained by the page → generator track supports standard operations; `stop()` on the returned track tears down the pipeline and stops the source track.

## Limitations (v1, documented)

- Desktop-app captures (Zoom native etc.) are invisible to the extension — accepted scope cut.
- Cross-origin iframes with login forms: the iframe's tracker knows in-iframe rects but not the iframe's position in the top page → local CSS blur fallback inside that iframe.
- Monitor share with another app's window overlapping a field region: the mask is still painted (cosmetic over-masking, never a leak).
- Window share matching is dimension-heuristic; ambiguity → fallback to local blur.

## UI

Popup: on/off toggle (persisted in `chrome.storage.local`), status line ("Sharing active — N fields hidden" / "Idle"). Nothing else.

## Stack & Build

- TypeScript, Vite + CRXJS, Manifest V3.
- No runtime dependencies beyond Chrome APIs.

## Testing

- **Unit (vitest + jsdom):** field-matching heuristics; coordinate mapping math for all three surfaces (pure functions, table-driven).
- **E2E (Playwright, chromium with `--auto-select-desktop-capture-source` / `--use-fake-ui-for-media-stream`):**
  - Test harness: page A = form with email/password fields; page B = "call page" calling `getDisplayMedia`, rendering captured frames to a canvas.
  - Assert pixels at field locations are the mask color; assert surrounding pixels are untouched.
  - Cases: tab share, monitor share, sharing stop → masks disappear, toggle off → passthrough.
