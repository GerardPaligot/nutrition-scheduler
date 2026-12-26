import { api, type PairedDevice, type PairingKey } from './api';

interface DevicesContext {
  current: () => boolean;
  csrfToken: string;
  showFault: (error: unknown) => void;
}

const view = document.querySelector<HTMLElement>('#devices-view')!;
const list = document.querySelector<HTMLUListElement>('#device-list')!;
const add = document.querySelector<HTMLButtonElement>('#add-device')!;
const keyView = document.querySelector<HTMLElement>('#pairing-key-view')!;
const keyOutput = document.querySelector<HTMLElement>('#pairing-key')!;
const keyExpiry = document.querySelector<HTMLElement>('#pairing-key-expiry')!;
let context: DevicesContext | undefined;

export function hideDevices() {
  context = undefined;
  view.hidden = true;
  keyView.hidden = true;
  keyOutput.textContent = '';
  list.replaceChildren();
}

export async function showDevices(next: DevicesContext) {
  context = next;
  view.hidden = false;
  add.disabled = false;
  await loadDevices(next);
}

async function loadDevices({ current, csrfToken, showFault }: DevicesContext) {
  const devices = await api<PairedDevice[]>('/devices');
  if (!current()) return;
  list.replaceChildren(...devices.map((device) => {
    const row = document.createElement('li');
    const label = document.createElement('span');
    const date = new Date(device.pairedAt * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    label.textContent = `${device.name}, paired ${date}`;
    row.append(label);
    if (device.current) {
      const tag = document.createElement('span');
      tag.className = 'muted';
      tag.textContent = 'This device';
      row.append(tag);
      return row;
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${label.textContent}`);
    remove.addEventListener('click', async () => {
      if (!confirm(`Remove ${label.textContent}? It will need a new key to open the planner.`)) return;
      remove.disabled = true;
      try {
        await api(`/devices/${device.id}`, 'DELETE', undefined, csrfToken);
        if (current()) row.remove();
      } catch (error) {
        if (current()) showFault(error);
        remove.disabled = false;
      }
    });
    row.append(remove);
    return row;
  }));
}

add.addEventListener('click', async () => {
  const active = context;
  if (!active) return;
  add.disabled = true;
  try {
    const offered = await api<PairingKey>('/devices/key', 'POST', undefined, active.csrfToken);
    if (!active.current()) return;
    keyOutput.textContent = offered.key;
    keyExpiry.textContent = new Date(offered.expiresAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    keyView.hidden = false;
  } catch (error) {
    if (active.current()) active.showFault(error);
  } finally {
    add.disabled = false;
  }
});
