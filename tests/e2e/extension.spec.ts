import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '../../dist');
const HARNESS = path.join(__dirname, 'harness');
const MASK_RGB: [number, number, number] = [95, 99, 104]; // #5f6368
const WHITE: [number, number, number] = [255, 255, 255];

let server: http.Server;
let baseUrl: string;
let context: BrowserContext;
let background: Worker;

function approx(actual: number[], expected: [number, number, number], tol = 12): boolean {
  return expected.every((v, i) => Math.abs((actual[i] ?? 0) - v) <= tol);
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
    .poll(async () => approx(await pixelAt(caller, points.email.nx, points.email.ny), MASK_RGB), {
      timeout: 10_000,
    })
    .toBe(true);
  expect(approx(await pixelAt(caller, points.password.nx, points.password.ny), MASK_RGB)).toBe(true);
  // negative control: the plain comment field stays unmasked (white background)
  expect(approx(await pixelAt(caller, points.plain.nx, points.plain.ny), WHITE)).toBe(true);
  // far corner untouched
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
    .poll(async () => approx(await pixelAt(caller, points.email.nx, points.email.ny), MASK_RGB), {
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
        async () => approx(await pixelAt(caller, zoomedPoints.email.nx, zoomedPoints.email.ny), MASK_RGB),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(
      approx(await pixelAt(caller, zoomedPoints.password.nx, zoomedPoints.password.ny), MASK_RGB),
    ).toBe(true);
    // negative control: the plain comment field stays unmasked (white background)
    expect(approx(await pixelAt(caller, zoomedPoints.plain.nx, zoomedPoints.plain.ny), WHITE)).toBe(true);
    // far corner untouched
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
    .poll(async () => approx(await pixelAt(caller, points.email.nx, points.email.ny), MASK_RGB), {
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
        async () => approx(await pixelAt(caller, zoomedPoints.email.nx, zoomedPoints.email.ny), MASK_RGB),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(
      approx(await pixelAt(caller, zoomedPoints.password.nx, zoomedPoints.password.ny), MASK_RGB),
    ).toBe(true);
    // negative control: the plain comment field stays unmasked (white background)
    expect(approx(await pixelAt(caller, zoomedPoints.plain.nx, zoomedPoints.plain.ny), WHITE)).toBe(true);
    // far corner untouched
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
    .poll(async () => approx(await pixelAt(caller, points.email.nx, points.email.ny), MASK_RGB), {
      timeout: 10_000,
    })
    .toBe(true);
  // negative controls: a full-frame paint must not pass — the plain comment
  // field stays unmasked (white background) and the far corner is untouched
  expect(approx(await pixelAt(caller, points.plain.nx, points.plain.ny), WHITE)).toBe(true);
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
    .poll(async () => approx(await pixelAt(caller, points.email.nx, points.email.ny), MASK_RGB), {
      timeout: 10_000,
    })
    .toBe(true);
  // negative controls: a full-frame paint must not pass — the plain comment
  // field stays unmasked (white background) and the far corner is untouched
  expect(approx(await pixelAt(caller, points.plain.nx, points.plain.ny), WHITE)).toBe(true);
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
    .poll(async () => approx(await pixelAt(caller, email.nx, email.ny), MASK_RGB), { timeout: 10_000 })
    .toBe(true);

  await background.evaluate(() => chrome.storage.local.set({ enabled: false }));
  await expect
    .poll(async () => approx(await pixelAt(caller, email.nx, email.ny), WHITE), { timeout: 10_000 })
    .toBe(true);

  await background.evaluate(() => chrome.storage.local.set({ enabled: true }));
  await expect
    .poll(async () => approx(await pixelAt(caller, email.nx, email.ny), MASK_RGB), { timeout: 10_000 })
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
