import { version } from '../src/index';

const statusEl = document.getElementById('status');

async function main(): Promise<void> {
  if (!statusEl) return;
  try {
    const res = await fetch('/healthz', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { status?: string };
    statusEl.textContent = `wickchart v${version} · server ${body.status ?? 'unknown'}`;
    statusEl.dataset.state = 'ok';
  } catch {
    statusEl.textContent = `wickchart v${version} · server unreachable`;
    statusEl.dataset.state = 'error';
  }
}

void main();
