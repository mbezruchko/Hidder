import type { StatusRequest, StatusResponse } from '../shared/messages';

const checkbox = document.getElementById('enabled') as HTMLInputElement;
const status = document.getElementById('status') as HTMLDivElement;

void chrome.storage.local.get({ enabled: true }).then((v) => {
  checkbox.checked = Boolean(v.enabled);
});

checkbox.addEventListener('change', () => {
  void chrome.storage.local.set({ enabled: checkbox.checked });
});

async function refresh(): Promise<void> {
  try {
    const res = (await chrome.runtime.sendMessage({
      kind: 'get-status',
    } satisfies StatusRequest)) as StatusResponse;
    status.textContent = res.sharing
      ? `Sharing active — ${res.maskedFieldCount} field(s) hidden`
      : 'Idle — no browser screen share detected';
  } catch {
    status.textContent = 'Background unavailable';
  }
}

void refresh();
setInterval(() => void refresh(), 1000);
