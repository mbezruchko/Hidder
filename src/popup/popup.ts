import type { DecisionDebug, StatusRequest, StatusResponse } from '../shared/messages';

const checkbox = document.getElementById('enabled') as HTMLInputElement;
const status = document.getElementById('status') as HTMLDivElement;
const debugEl = document.getElementById('debug') as HTMLPreElement;

void chrome.storage.local.get({ enabled: true }).then((v) => {
  checkbox.checked = Boolean(v.enabled);
});

checkbox.addEventListener('change', () => {
  void chrome.storage.local.set({ enabled: checkbox.checked });
});

function renderDebug(debug: DecisionDebug[]): void {
  if (debug.length === 0) {
    debugEl.hidden = true;
    debugEl.textContent = '';
    return;
  }
  const lines: string[] = [];
  for (const d of debug) {
    lines.push(
      `session ${d.sessionId.slice(0, 8)} ${d.surface} frame=${d.frame} enabled=${d.enabled} masks=${d.maskRectCount}`,
    );
    for (const t of d.trackers) {
      lines.push(
        `  tab ${t.tabId} ${t.visible ? 'visible' : 'hidden'} rects=${t.rectCount} screen=${t.screen} → ${t.outcome}`,
      );
    }
  }
  debugEl.hidden = false;
  debugEl.textContent = lines.join('\n');
}

async function refresh(): Promise<void> {
  try {
    const res = (await chrome.runtime.sendMessage({
      kind: 'get-status',
    } satisfies StatusRequest)) as StatusResponse;
    status.textContent = res.sharing
      ? `Sharing active — ${res.maskedFieldCount} field(s) hidden`
      : 'Idle — no browser screen share detected';
    renderDebug(res.debug);
  } catch {
    status.textContent = 'Background unavailable';
    renderDebug([]);
  }
}

void refresh();
setInterval(() => void refresh(), 1000);
