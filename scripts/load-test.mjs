import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 8100;
const CLIENTS = 500;
const TICKS_PER_CLIENT = 2;
const base = `http://127.0.0.1:${PORT}`;
const wsUrl = `ws://127.0.0.1:${PORT}/ws`;

const server = spawn(process.execPath, ['dist/server/index.js'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    FEED_MODE: 'replay',
    HOST: '127.0.0.1',
    PORT: String(PORT),
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    MAX_WS_PER_IP: String(CLIENTS),
    MAX_SUBS_PER_CONNECTION: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverError = '';
server.stderr.on('data', (chunk) => {
  serverError += String(chunk);
});

const stop = async () => {
  if (server.exitCode !== null) return;
  server.kill('SIGTERM');
  await new Promise((resolve) => server.once('exit', resolve));
};

const waitForServer = async () => {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Server exited with code ${server.exitCode}: ${serverError}`);
    try {
      const response = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // Retry until the server is ready.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Server did not become ready');
};

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

try {
  await waitForServer();
  const started = Date.now();
  const latencies = [];
  let connected = 0;
  let received = 0;

  await Promise.all(
    Array.from({ length: CLIENTS }, (_, index) =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket(wsUrl);
        const timeout = setTimeout(() => reject(new Error(`Client ${index} timed out`)), 20_000);
        let ticks = 0;

        socket.on('open', () => {
          connected += 1;
          socket.send(JSON.stringify({ type: 'subscribe', symbols: ['BTC/USD'] }));
        });
        socket.on('message', (data) => {
          const message = JSON.parse(String(data));
          if (message.type !== 'tick') return;
          ticks += 1;
          received += 1;
          latencies.push(Math.max(0, Date.now() - message.rt));
          if (ticks >= TICKS_PER_CLIENT) {
            clearTimeout(timeout);
            socket.close();
            resolve();
          }
        });
        socket.on('error', (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        socket.on('close', () => {
          if (ticks < TICKS_PER_CLIENT) {
            clearTimeout(timeout);
            reject(new Error(`Client ${index} closed after ${ticks} ticks`));
          }
        });
      }),
    ),
  );

  const sorted = latencies.sort((a, b) => a - b);
  const result = {
    clients: connected,
    ticks: received,
    elapsedMs: Date.now() - started,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted.at(-1),
  };
  console.log(JSON.stringify(result, null, 2));

  if (connected !== CLIENTS || received !== CLIENTS * TICKS_PER_CLIENT) throw new Error('Not every client received the expected ticks');
  if (result.p95Ms > 1_000) throw new Error(`p95 delivery latency exceeded 1000 ms: ${result.p95Ms} ms`);
} finally {
  await stop();
}
