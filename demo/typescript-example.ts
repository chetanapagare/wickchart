import { createChart } from '../src';
import type { Bar, Tick } from '../src';

async function main(): Promise<void> {
  const container = document.getElementById('chart');
  if (container === null) throw new Error('Missing #chart');

  const chart = createChart(container, { symbol: 'BTC/USD', timeframe: '1m', ariaLabel: 'BTC/USD live chart' });
  const response = await fetch('/api/history?symbol=BTC%2FUSD&interval=1m&limit=500');
  if (!response.ok) throw new Error(`History request failed: ${response.status}`);
  const payload = (await response.json()) as {
    t: number[];
    o: number[];
    h: number[];
    l: number[];
    c: number[];
  };
  const bars: Bar[] = payload.t.map((time, index) => ({
    time,
    open: payload.o[index]!,
    high: payload.h[index]!,
    low: payload.l[index]!,
    close: payload.c[index]!,
  }));
  chart.setHistory('1m', bars);

  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`);
  socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'subscribe', symbols: ['BTC/USD'] })));
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as
      | { type: 'tick'; s: string; t: number; p: number; seq: number; rt: number }
      | { type: string };
    if (message.type !== 'tick' || !('s' in message)) return;
    const tick: Tick = { symbol: message.s, time: message.t, price: message.p, seq: message.seq, rt: message.rt };
    chart.pushTick(tick);
  });

  window.addEventListener(
    'pagehide',
    () => {
      socket.close();
      chart.destroy();
    },
    { once: true },
  );
}

void main();
