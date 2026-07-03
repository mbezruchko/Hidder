import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '../../dist');
const HARNESS = path.join(__dirname, 'harness');
const WHITE: [number, number, number] = [255, 255, 255];

// Frosted (pixelated) masks destroy detail rather than painting a flat
// color, so masking can no longer be verified by exact color equality —
// instead we measure local pixel variance over a small sample patch of the
// harness's noise-backed fields (see tests/e2e/harness/form.html). A
// frosted mask averages the high-contrast per-pixel noise down to a
// roughly-uniform gray (low spread); an unmasked field keeps the sharp,
// uncorrelated pixel-to-pixel contrast (high spread).
//
// A checkerboard (fixed-period CSS tile) was tried first and rejected
// outright: the frost's downscale block width (~16 captured-frame px, see
// FROST_DOWNSCALE in src/interceptor/processor.ts) is proportional to the
// capture's frame-px-per-CSS-px ratio, which changes with page/pinch zoom —
// so a fixed tile period resonates with the block width at some zoom levels
// and not others. Measured on this machine: a 4px tile worked at zoom 1 but
// produced a uniformly near-white "masked" reading at zoom 1.5 (mean 255,
// variance 0) because the tile period landed almost exactly on one block
// width — a global bias across the whole masked region, not a local
// fringe, so no amount of sample-window tuning could fix it.
//
// Per-pixel random noise has no single spatial frequency to resonate with,
// but a single ~16px block only contains a few dozen independent random
// samples on this machine's capture resolution — not enough for a block's
// own average to reliably land near mid-gray.
//
// Separately, this capture pipeline has a real (heartbeat/staleness
// -independent) *vertical-position-dependent* quality gradient: an
// unmasked field's measured variance is markedly lower near the top of the
// frame than near the bottom — confirmed by swapping which field occupied
// which position and watching the reading follow the position, not the
// field — and page/pinch zoom compress the whole range further (a higher
// effective capture-px-per-CSS-px ratio spreads the same noise resolution
// over more captured-frame px, so each averaged block "sees" fewer
// independent samples).
//
// pixelPatch/__patch's default window (half=48, spacing=1 — a 97x97 grid
// spanning 96 captured-frame px, several blocks' worth) averages over
// enough independent samples to control both effects: smaller windows
// (half=20, half=32) left the masked-variance ceiling under zoom/pinch
// close enough to the unmasked floor that repeated full-suite runs failed
// intermittently; half=48 was the first size that held up across 14
// consecutive full-suite runs. Thresholds below leave a margin against the
// worst masked/unmasked readings observed during calibration at this
// window size — still the tightest constraint in the whole suite, since
// the unmasked floor (position/zoom-limited, not a sampling artifact) and
// the masked ceiling (shrinks with a bigger window, but not to zero) are
// governed by different, only partially controllable effects.
const LOW_SPREAD = 60; // masked: frost averages the noise to ~uniform
const HIGH_SPREAD = 62; // unmasked: sharp, uncorrelated per-pixel noise
const MID_GRAY_MIN = 50;
const MID_GRAY_MAX = 215;

let server: http.Server;
let baseUrl: string;
let context: BrowserContext;
let background: Worker;

function approx(actual: number[], expected: [number, number, number], tol = 12): boolean {
  return expected.every((v, i) => Math.abs((actual[i] ?? 0) - v) <= tol);
}

/** Mean of each channel's stddev across the sample patch — a measure of
 * local pixel variance/spread. */
function variance(patch: number[][]): number {
  const stddev = (values: number[]): number => {
    const m = values.reduce((a, b) => a + b, 0) / values.length;
    const sqDiff = values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length;
    return Math.sqrt(sqDiff);
  };
  const channelStddevs = [0, 1, 2].map((c) => stddev(patch.map((p) => p[c] ?? 0)));
  return channelStddevs.reduce((a, b) => a + b, 0) / channelStddevs.length;
}

function meanRgb(patch: number[][]): [number, number, number] {
  const sums: [number, number, number] = [0, 0, 0];
  for (const p of patch) {
    sums[0] += p[0] ?? 0;
    sums[1] += p[1] ?? 0;
    sums[2] += p[2] ?? 0;
  }
  return [sums[0] / patch.length, sums[1] / patch.length, sums[2] / patch.length];
}

/** True when a sample patch looks like a frosted mask over the noise
 * background: low local variance (the noise has been averaged away) AND a
 * roughly mid-gray mean (so a solid white or solid black failure — which
 * also has zero variance — can't sneak through as a false positive). */
function isFrosted(patch: number[][]): boolean {
  if (variance(patch) > LOW_SPREAD) return false;
  return meanRgb(patch).every((v) => v >= MID_GRAY_MIN && v <= MID_GRAY_MAX);
}

function isUnmasked(patch: number[][]): boolean {
  return variance(patch) >= HIGH_SPREAD;
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const isCaller =
      req.url === '/caller.html' || req.url === '/caller-csp.html' || req.url === '/caller-tt.html';
    const file = isCaller ? 'caller.html' : 'form.html';
    res.setHeader('content-type', 'text/html');
    if (req.url === '/caller-csp.html') {
      // blocks the blob mask worker — forces the main-thread fallback path
      res.setHeader('content-security-policy', "worker-src 'none'");
    }
    if (req.url === '/caller-tt.html') {
      // enforces Trusted Types for script sinks (no policy whitelist), like
      // meet.google.com — the worker path must wrap the blob URL in a
      // TrustedScriptURL instead of falling back to the main thread
      res.setHeader('content-security-policy', "require-trusted-types-for 'script'");
    }
    res.end(readFileSync(path.join(HARNESS, file)));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (typeof address === 'string' || address === null) throw new Error('no port');
  baseUrl = `http://127.0.0.1:${address.port}`;

  context = await chromium.launchPersistentContext('', {
    headless: false,
    args: [
      `--disable-extensions-except=${DIST}`,
      `--load-extension=${DIST}`,
      '--auto-select-tab-capture-source-by-title=HidderForm',
      '--auto-select-desktop-capture-source=HidderForm',
    ],
  });
  background =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
});

test.afterAll(async () => {
  await context?.close();
  server?.close();
});

async function pixelAt(caller: Page, nx: number, ny: number): Promise<number[]> {
  return caller.evaluate(
    ([x, y]) => (window as never as { __pixel(nx: number, ny: number): number[] }).__pixel(x, y),
    [nx, ny] as const,
  );
}

async function pixelPatch(caller: Page, nx: number, ny: number): Promise<number[][]> {
  return caller.evaluate(
    ([x, y]) => (window as never as { __patch(nx: number, ny: number): number[][] }).__patch(x, y),
    [nx, ny] as const,
  );
}

test('masks sensitive fields in a tab share, leaves the rest untouched', async () => {
  const form = await context.newPage();
  await form.goto(`${baseUrl}/form.html`);

  const caller = await context.newPage();
  await caller.goto(`${baseUrl}/caller.html`);
  await caller.click('#start');
  await caller.waitForFunction(() => (window as never as { __frames?: number }).__frames! > 5);

  const points = await form.evaluate(() => {
    const center = (id: string) => {
      const r = document.getElementById(id)!.getBoundingClientRect();
      return {
        nx: (r.x + r.width / 2) / window.innerWidth,
        ny: (r.y + r.height / 2) / window.innerHeight,
      };
    };
    return { email: center('email'), password: center('password'), plain: center('plain') };
  });

  await expect
    .poll(async () => isFrosted(await pixelPatch(caller, points.email.nx, points.email.ny)), {
      timeout: 10_000,
    })
    .toBe(true);
  expect(isFrosted(await pixelPatch(caller, points.password.nx, points.password.ny))).toBe(true);
  // negative control: the plain comment field's noise pattern stays sharp (unmasked)
  expect(isUnmasked(await pixelPatch(caller, points.plain.nx, points.plain.ny))).toBe(true);
  // far corner untouched (plain page background, no noise pattern)
  expect(approx(await pixelAt(caller, 0.95, 0.95), WHITE)).toBe(true);

  await caller.close();
  await form.close();
});

test('masks fields correctly after the tab is page-zoomed (DIP normalization)', async () => {
  const form = await context.newPage();
  await form.goto(`${baseUrl}/form.html`);

  const caller = await context.newPage();
  await caller.goto(`${baseUrl}/caller.html`);
  await caller.click('#start');
  await caller.waitForFunction(() => (window as never as { __frames?: number }).__frames! > 5);

  const centers = () =>
    form.evaluate(() => {
      const center = (id: string) => {
        const r = document.getElementById(id)!.getBoundingClientRect();
        return {
          nx: (r.x + r.width / 2) / window.innerWidth,
          ny: (r.y + r.height / 2) / window.innerHeight,
        };
      };
      return { email: center('email'), password: center('password'), plain: center('plain') };
    });

  const points = await centers();
  await expect
    .poll(async () => isFrosted(await pixelPatch(caller, points.email.nx, points.email.ny)), {
      timeout: 10_000,
    })
    .toBe(true);

  try {
    // Content scripts can't read/set page zoom (see normalizeToDip in
    // background/masking.ts) — only the background service worker can, via
    // chrome.tabs.setZoom/getZoom.
    await background.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ title: 'HidderForm' });
      await chrome.tabs.setZoom(tab!.id!, 1.5);
    });

    // Field positions in viewport-fraction terms shift once the zoom reflow
    // shrinks window.innerWidth/innerHeight (the fields themselves keep their
    // literal CSS px position; only the fraction of the viewport they occupy
    // changes) — recompute the centers against the zoomed layout.
    const zoomedPoints = await centers();

    await expect
      .poll(
        async () => isFrosted(await pixelPatch(caller, zoomedPoints.email.nx, zoomedPoints.email.ny)),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(
      isFrosted(await pixelPatch(caller, zoomedPoints.password.nx, zoomedPoints.password.ny)),
    ).toBe(true);
    // negative control: the plain comment field's noise pattern stays sharp (unmasked)
    expect(isUnmasked(await pixelPatch(caller, zoomedPoints.plain.nx, zoomedPoints.plain.ny))).toBe(true);
    // far corner untouched (plain page background, no noise pattern)
    expect(approx(await pixelAt(caller, 0.95, 0.95), WHITE)).toBe(true);
  } finally {
    await background.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ title: 'HidderForm' });
      await chrome.tabs.setZoom(tab!.id!, 1);
    });
  }

  await caller.close();
  await form.close();
});

test('masks fields correctly during pinch zoom (visual viewport)', async () => {
  const form = await context.newPage();
  await form.goto(`${baseUrl}/form.html`);

  const caller = await context.newPage();
  await caller.goto(`${baseUrl}/caller.html`);
  await caller.click('#start');
  await caller.waitForFunction(() => (window as never as { __frames?: number }).__frames! > 5);

  // Centers computed in visual-viewport space: pinch scales/pans content
  // on screen (and in the captured frame) without touching layout (innerWidth/
  // innerHeight, getBoundingClientRect stay in layout CSS px) — see
  // src/tracker/viewportTransform.ts.
  const centers = () =>
    form.evaluate(() => {
      const vv = window.visualViewport;
      const scale = vv ? vv.scale : 1;
      const offsetLeft = vv ? vv.offsetLeft : 0;
      const offsetTop = vv ? vv.offsetTop : 0;
      const center = (id: string) => {
        const r = document.getElementById(id)!.getBoundingClientRect();
        const vx = (r.x - offsetLeft) * scale + (r.width * scale) / 2;
        const vy = (r.y - offsetTop) * scale + (r.height * scale) / 2;
        return { nx: vx / window.innerWidth, ny: vy / window.innerHeight };
      };
      return { email: center('email'), password: center('password'), plain: center('plain') };
    });

  const points = await centers();
  await expect
    .poll(async () => isFrosted(await pixelPatch(caller, points.email.nx, points.email.ny)), {
      timeout: 10_000,
    })
    .toBe(true);

  const cdp = await context.newCDPSession(form);
  try {
    await cdp.send('Input.synthesizePinchGesture', { x: 200, y: 200, scaleFactor: 2 });

    await expect
      .poll(async () => form.evaluate(() => window.visualViewport?.scale ?? 1), { timeout: 10_000 })
      .toBeGreaterThan(1.3);

    const zoomedPoints = await centers();

    await expect
      .poll(
        async () => isFrosted(await pixelPatch(caller, zoomedPoints.email.nx, zoomedPoints.email.ny)),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(
      isFrosted(await pixelPatch(caller, zoomedPoints.password.nx, zoomedPoints.password.ny)),
    ).toBe(true);
    // negative control: the plain comment field's noise pattern stays sharp (unmasked)
    expect(isUnmasked(await pixelPatch(caller, zoomedPoints.plain.nx, zoomedPoints.plain.ny))).toBe(true);
    // far corner untouched (plain page background, no noise pattern)
    expect(approx(await pixelAt(caller, 0.95, 0.95), WHITE)).toBe(true);
  } finally {
    await cdp.detach().catch(() => {});
  }

  await caller.close();
  await form.close();
});

test('masks fields when page CSP blocks blob workers (main-thread fallback)', async () => {
  const form = await context.newPage();
  await form.goto(`${baseUrl}/form.html`);
  const caller = await context.newPage();
  await caller.goto(`${baseUrl}/caller-csp.html`);
  await caller.click('#start');
  await caller.waitForFunction(() => (window as never as { __frames?: number }).__frames! > 5);

  const points = await form.evaluate(() => {
    const center = (id: string) => {
      const r = document.getElementById(id)!.getBoundingClientRect();
      return {
        nx: (r.x + r.width / 2) / window.innerWidth,
        ny: (r.y + r.height / 2) / window.innerHeight,
      };
    };
    return { email: center('email'), plain: center('plain') };
  });

  await expect
    .poll(async () => isFrosted(await pixelPatch(caller, points.email.nx, points.email.ny)), {
      timeout: 10_000,
    })
    .toBe(true);
  // negative controls: a full-frame paint must not pass — the plain comment
  // field's noise pattern stays sharp (unmasked) and the far corner is untouched
  expect(isUnmasked(await pixelPatch(caller, points.plain.nx, points.plain.ny))).toBe(true);
  expect(approx(await pixelAt(caller, 0.95, 0.95), WHITE)).toBe(true);

  await caller.close();
  await form.close();
});

test('masks fields on pages enforcing Trusted Types', async () => {
  const form = await context.newPage();
  await form.goto(`${baseUrl}/form.html`);
  const caller = await context.newPage();
  await caller.goto(`${baseUrl}/caller-tt.html`);
  await caller.click('#start');
  await caller.waitForFunction(() => (window as never as { __frames?: number }).__frames! > 5);

  const points = await form.evaluate(() => {
    const center = (id: string) => {
      const r = document.getElementById(id)!.getBoundingClientRect();
      return {
        nx: (r.x + r.width / 2) / window.innerWidth,
        ny: (r.y + r.height / 2) / window.innerHeight,
      };
    };
    return { email: center('email'), plain: center('plain') };
  });

  await expect
    .poll(async () => isFrosted(await pixelPatch(caller, points.email.nx, points.email.ny)), {
      timeout: 10_000,
    })
    .toBe(true);
  // negative controls: a full-frame paint must not pass — the plain comment
  // field's noise pattern stays sharp (unmasked) and the far corner is untouched
  expect(isUnmasked(await pixelPatch(caller, points.plain.nx, points.plain.ny))).toBe(true);
  expect(approx(await pixelAt(caller, 0.95, 0.95), WHITE)).toBe(true);

  await caller.close();
  await form.close();
});

test('toggle off restores passthrough mid-share', async () => {
  const form = await context.newPage();
  await form.goto(`${baseUrl}/form.html`);
  const caller = await context.newPage();
  await caller.goto(`${baseUrl}/caller.html`);
  await caller.click('#start');
  await caller.waitForFunction(() => (window as never as { __frames?: number }).__frames! > 5);

  const email = await form.evaluate(() => {
    const r = document.getElementById('email')!.getBoundingClientRect();
    return {
      nx: (r.x + r.width / 2) / window.innerWidth,
      ny: (r.y + r.height / 2) / window.innerHeight,
    };
  });

  await expect
    .poll(async () => isFrosted(await pixelPatch(caller, email.nx, email.ny)), { timeout: 10_000 })
    .toBe(true);

  await background.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect
    .poll(async () => isUnmasked(await pixelPatch(caller, email.nx, email.ny)), { timeout: 10_000 })
    .toBe(true);

  await background.evaluate(() => chrome.storage.local.set({ enabled: true }));
  await expect
    .poll(async () => isFrosted(await pixelPatch(caller, email.nx, email.ny)), { timeout: 10_000 })
    .toBe(true);

  await caller.close();
  await form.close();
});

test('stopping the share tears the session down', async () => {
  const form = await context.newPage();
  await form.goto(`${baseUrl}/form.html`);
  const caller = await context.newPage();
  await caller.goto(`${baseUrl}/caller.html`);
  await caller.click('#start');
  await caller.waitForFunction(() => (window as never as { __frames?: number }).__frames! > 5);

  await expect
    .poll(() =>
      background.evaluate(() =>
        (globalThis as never as { __hidderDebug(): { sessions: number } }).__hidderDebug().sessions,
      ),
    )
    .toBe(1);

  await caller.evaluate(() => (window as never as { __track: MediaStreamTrack }).__track.stop());

  await expect
    .poll(() =>
      background.evaluate(() =>
        (globalThis as never as { __hidderDebug(): { sessions: number } }).__hidderDebug().sessions,
      ),
    )
    .toBe(0);

  await caller.close();
  await form.close();
});
