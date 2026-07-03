import type { StatusRequest, StatusResponse, TogglePanelCommand } from '../shared/messages';

// The panel is a single floating overlay — rendered only in the top frame.
// init() is invoked at the BOTTOM of this module so the const TILE/CSS/HTML
// below are initialized before it reads them (otherwise: TDZ ReferenceError).

const TILE = 'data:image/png;base64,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';

const CSS = `
:host { all: initial; }
.hp {
  --card: rgba(255, 255, 255, 0.82);
  --ink: #0d1310;
  --ink-2: #57615a;
  --ink-3: #8b948d;
  --line: rgba(13, 19, 16, 0.1);
  --green: #12a85e;
  --green-hi: #2fd07a;
  --green-wash: rgba(47, 208, 122, 0.16);
  --amber-hi: #ff9f0a;
  --red: #d23b30;
  --red-wash: rgba(210, 59, 48, 0.13);
  --grey-chip: rgba(13, 19, 16, 0.06);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
  font-size: 13px;
  line-height: 1.4;
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
}
@media (prefers-color-scheme: dark) {
  .hp {
    --card: rgba(22, 27, 24, 0.74);
    --ink: #edf2ee;
    --ink-2: #9aa39c;
    --ink-3: #6a736c;
    --line: rgba(255, 255, 255, 0.12);
    --green: #4fe08e;
    --green-hi: #3fd982;
    --green-wash: rgba(63, 217, 130, 0.18);
    --amber-hi: #ffb020;
    --red: #ff6a5e;
    --red-wash: rgba(255, 106, 94, 0.16);
    --grey-chip: rgba(255, 255, 255, 0.08);
  }
}

.backdrop { position: fixed; inset: 0; background: transparent; }
.dock { position: fixed; right: 10px; top: 10px; width: 340px; }

.card {
  position: relative;
  border-radius: 18px;
  background: var(--card);
  -webkit-backdrop-filter: blur(30px) saturate(1.6);
  backdrop-filter: blur(30px) saturate(1.6);
  border: 0.5px solid var(--line);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12), 0 26px 60px -18px rgba(8, 20, 14, 0.5);
  overflow: hidden;
}

.body { padding: 16px; }

.head { display: flex; align-items: center; gap: 12px; }
.appicon {
  width: 38px; height: 38px; border-radius: 10px; object-fit: cover; flex: 0 0 auto;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18), inset 0 0 0 0.5px var(--line);
  transition: filter 0.4s ease, opacity 0.4s ease;
}
.hp.s-off .appicon { filter: grayscale(0.9) brightness(0.92); opacity: 0.7; }
.title { flex: 1 1 auto; min-width: 0; }
.title b { display: block; font-size: 15px; font-weight: 650; letter-spacing: -0.015em; line-height: 1.15; }
.title span { display: block; font-size: 12px; color: var(--ink-3); margin-top: 2px; }

.switch {
  width: 48px; height: 29px; border: none; cursor: pointer; flex: 0 0 auto; padding: 0;
  border-radius: 999px; position: relative; background: var(--green-hi);
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.06);
  transition: background 0.28s cubic-bezier(0.4, 0.05, 0.2, 1);
}
.switch::after {
  content: ""; position: absolute; top: 2.5px; left: 2.5px; width: 24px; height: 24px;
  border-radius: 50%; background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.32), 0 0 0 0.5px rgba(0, 0, 0, 0.04);
  transition: transform 0.28s cubic-bezier(0.4, 0.05, 0.2, 1);
}
.switch[aria-checked="true"]::after { transform: translateX(19px); }
.hp.s-off .switch { background: var(--grey-chip); box-shadow: inset 0 0 0 1px var(--line); }
.switch:focus-visible { outline: 2.5px solid var(--green); outline-offset: 3px; }

.status {
  display: flex; align-items: center; gap: 12px; margin-top: 15px; padding: 13px 14px;
  border-radius: 14px; background: var(--green-wash); transition: background 0.4s ease;
}
.hp.s-idle .status { background: var(--grey-chip); }
.hp.s-off .status { background: var(--red-wash); }
.dot { width: 9px; height: 9px; border-radius: 50%; flex: 0 0 auto; background: var(--green-hi); }
.hp.s-protecting .dot { animation: hp-pulse 2.4s ease-out infinite; }
.hp.s-idle .dot { background: var(--ink-3); }
.hp.s-off .dot { background: var(--amber-hi); }
@keyframes hp-pulse {
  0% { box-shadow: 0 0 0 0 rgba(47, 208, 122, 0.5); }
  70% { box-shadow: 0 0 0 8px rgba(47, 208, 122, 0); }
  100% { box-shadow: 0 0 0 0 rgba(47, 208, 122, 0); }
}
@media (prefers-reduced-motion: reduce) { .hp.s-protecting .dot { animation: none; } }
.status .txt { flex: 1 1 auto; min-width: 0; }
.status .txt b { display: block; font-size: 14px; font-weight: 650; color: var(--green); line-height: 1.25; }
.hp.s-idle .status .txt b { color: var(--ink-2); }
.hp.s-off .status .txt b { color: var(--red); }
.status .txt small { display: block; font-size: 12px; color: var(--ink-2); margin-top: 2px; line-height: 1.4; }
.count {
  font-size: 24px; font-weight: 730; letter-spacing: -0.035em; color: var(--green);
  font-variant-numeric: tabular-nums; flex: 0 0 auto; line-height: 1;
}
.hp:not(.s-protecting) .count { display: none; }

.frost {
  position: relative; margin-top: 12px; border-radius: 13px; overflow: hidden; height: 56px;
  background: linear-gradient(100deg, #1e2740, #37507e);
  display: flex; align-items: center; padding: 0 15px;
}
.frost .fake { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 13px; color: #cfd9ef; letter-spacing: 0.02em; white-space: nowrap; }
.frost .glass {
  position: absolute; top: 0; bottom: 0; right: 0; width: 56%; border-radius: 0 13px 13px 0;
  -webkit-backdrop-filter: blur(8px) saturate(1.1) contrast(0.95);
  backdrop-filter: blur(8px) saturate(1.1) contrast(0.95);
  background: repeating-linear-gradient(90deg, rgba(255, 255, 255, 0.1) 0 3px, rgba(255, 255, 255, 0) 3px 6px), rgba(220, 230, 245, 0.15);
  border-left: 1px solid rgba(255, 255, 255, 0.3);
  transition: width 0.5s ease, opacity 0.5s ease;
}
.frost .lbl {
  position: absolute; right: 14px; top: 50%; transform: translateY(-50%);
  font-size: 10px; font-weight: 700; letter-spacing: 0.11em; text-transform: uppercase;
  color: #eaf1ff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.4); transition: opacity 0.4s ease;
}
.hp.s-off .frost .glass { width: 0; opacity: 0; }
.hp.s-off .frost .lbl { opacity: 0; }
`;

const HTML = `
<div class="hp s-idle">
  <div class="backdrop" data-backdrop></div>
  <div class="dock">
    <div class="card">
      <div class="body">
      <div class="head">
        <img class="appicon" alt="" />
        <div class="title"><b>Hidder</b><span>Screen-share privacy</span></div>
        <button class="switch" data-toggle type="button" role="switch" aria-checked="true" aria-label="Protection"></button>
      </div>
      <div class="status">
        <span class="dot"></span>
        <div class="txt">
          <b data-title>Protection on</b>
          <small data-sub>Checking for screen share…</small>
        </div>
        <div class="count" data-count>0</div>
      </div>
      <div class="frost">
        <span class="fake">token&nbsp;sk-live-9f2a7c4e18bd3092aa41c7d5</span>
        <div class="glass"></div>
        <span class="lbl">frosted</span>
      </div>
    </div>
    </div>
  </div>
</div>`;

type State = 'protecting' | 'idle' | 'off';

function init(): void {
  const w = window as unknown as { __hidderPanel?: boolean };
  if (w.__hidderPanel) return;
  w.__hidderPanel = true;

  const host = document.createElement('div');
  host.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;display:none;margin:0;padding:0;';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = CSS;
  shadow.append(style);
  const tpl = document.createElement('template');
  tpl.innerHTML = HTML;
  shadow.append(tpl.content);
  document.documentElement.append(host);

  const root = shadow.querySelector('.hp') as HTMLElement;
  const backdrop = shadow.querySelector('[data-backdrop]') as HTMLElement;
  const toggle = shadow.querySelector('[data-toggle]') as HTMLButtonElement;
  const icon = shadow.querySelector('.appicon') as HTMLImageElement;
  const titleEl = shadow.querySelector('[data-title]') as HTMLElement;
  const subEl = shadow.querySelector('[data-sub]') as HTMLElement;
  const countEl = shadow.querySelector('[data-count]') as HTMLElement;
  icon.src = TILE;

  let enabled = true;
  let visible = false;
  let timer = 0;

  function setState(state: State): void {
    root.classList.remove('s-protecting', 's-idle', 's-off');
    root.classList.add(`s-${state}`);
  }
  function setToggle(): void {
    toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
  }
  function plural(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`;
  }
  function maskedTabs(res: StatusResponse): number {
    const ids = new Set<number>();
    for (const d of res.debug) for (const t of d.trackers) if (t.outcome.startsWith('masked')) ids.add(t.tabId);
    return ids.size;
  }

  async function refresh(): Promise<void> {
    if (!enabled) {
      setState('off');
      titleEl.textContent = 'Protection off';
      subEl.textContent = 'Sensitive fields are visible to viewers';
      return;
    }
    try {
      const res = (await chrome.runtime.sendMessage({ kind: 'get-status' } satisfies StatusRequest)) as StatusResponse;
      if (res.sharing) {
        setState('protecting');
        titleEl.textContent = 'Protecting';
        subEl.textContent = `${plural(res.maskedFieldCount, 'field', 'fields')} frosted across ${plural(maskedTabs(res), 'tab', 'tabs')}`;
        countEl.textContent = String(res.maskedFieldCount);
      } else {
        setState('idle');
        titleEl.textContent = 'Protection on';
        subEl.textContent = 'No screen share detected';
      }
    } catch {
      setState('idle');
      titleEl.textContent = 'Protection on';
      subEl.textContent = 'Background unavailable';
    }
  }

  function show(): void {
    if (visible) return;
    visible = true;
    host.style.display = 'block';
    void refresh();
    timer = window.setInterval(() => void refresh(), 1000);
  }
  function hide(): void {
    if (!visible) return;
    visible = false;
    host.style.display = 'none';
    window.clearInterval(timer);
  }

  toggle.addEventListener('click', () => {
    enabled = !enabled;
    setToggle();
    void chrome.storage.local.set({ enabled });
    void refresh();
  });
  toggle.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      toggle.click();
    }
  });
  // A transparent full-viewport backdrop sits behind the card and above the
  // page. Any press outside the card lands on it and closes the panel — this is
  // our own element, so it works regardless of the page's own event handling or
  // focus state (the window-level listener was unreliable when the panel was
  // opened from the toolbar and the page hadn't been focused yet).
  backdrop.addEventListener('pointerdown', hide);
  window.addEventListener(
    'keydown',
    (e) => {
      if (visible && (e as KeyboardEvent).key === 'Escape') hide();
    },
    true,
  );

  chrome.runtime.onMessage.addListener((msg: TogglePanelCommand) => {
    if (msg?.kind === 'toggle-panel') {
      if (visible) hide();
      else show();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) {
      enabled = Boolean(changes.enabled.newValue);
      setToggle();
      if (visible) void refresh();
    }
  });

  void chrome.storage.local.get({ enabled: true }).then((v) => {
    enabled = Boolean(v.enabled);
    setToggle();
  });
}

// Mount now that TILE/CSS/HTML and init() are all defined.
if (window.top === window) init();
