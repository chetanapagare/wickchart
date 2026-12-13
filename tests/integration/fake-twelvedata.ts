import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

type Json = Record<string, unknown>;

const fixture = JSON.parse(readFileSync(new URL('../fixtures/time_series_btcusd_1min.json', import.meta.url), 'utf8')) as {
  meta: Json;
  values: Json[];
};

/** A stand-in for Twelve Data on localhost: REST /time_series over http and the price stream over ws. */
export class FakeTwelveData {
  /** Every upstream WebSocket ever accepted, in connection order. */
  readonly sockets: WebSocket[] = [];
  /** Every message the proxy sent upstream, with the index of the connection it came on. */
  readonly inbox: Array<{ conn: number; msg: Json }> = [];
  readonly restCalls: URL[] = [];
  /** ok | rate-limited (429 inside HTTP 200, text echoes the key) | bad-request (400 inside 200, echoes the key). */
  restMode: 'ok' | 'rate-limited' | 'bad-request' = 'ok';
  restDelayMs = 0;
  rejectedKeys = 0;

  private constructor(
    private readonly key: string,
    private readonly wss: WebSocketServer,
    private readonly http: Server,
  ) {}

  static async start(key: string): Promise<FakeTwelveData> {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const http = createServer();
    await Promise.all([
      new Promise<void>((resolve) => wss.once('listening', () => resolve())),
      new Promise<void>((resolve) => http.listen(0, '127.0.0.1', () => resolve())),
    ]);
    const fake = new FakeTwelveData(key, wss, http);
    wss.on('connection', (socket, req) => fake.onSocket(socket, req.url ?? ''));
    http.on('request', (req, res) => void fake.onRest(req.url ?? '', res));
    return fake;
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${(this.wss.address() as AddressInfo).port}/v1/quotes/price`;
  }

  get restBase(): string {
    return `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
  }

  /** Sends a price event like the real feed: epoch SECONDS, rounded down to the minute. */
  tick(symbol: string, price: number): void {
    const timestamp = Math.floor(Date.now() / 60_000) * 60;
    const event = { event: 'price', symbol, currency_base: 'x', currency_quote: 'y', exchange: 'FAKE', type: 'Digital Currency', timestamp, price };
    for (const socket of this.sockets) if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
  }

  /** The upstream drops every connection (a network blip). */
  dropAll(): void {
    for (const socket of this.sockets) socket.terminate();
  }

  subscribes(conn?: number): Array<{ conn: number; symbols: string[] }> {
    return this.inbox
      .filter((entry) => entry.msg.action === 'subscribe' && (conn === undefined || entry.conn === conn))
      .map((entry) => ({ conn: entry.conn, symbols: String((entry.msg.params as Json).symbols).split(',') }));
  }

  async waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) throw new Error('fake upstream: timed out waiting for a condition');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.terminate();
    this.http.closeAllConnections();
    await Promise.all([new Promise((resolve) => this.wss.close(resolve)), new Promise((resolve) => this.http.close(resolve))]);
  }

  private onSocket(socket: WebSocket, url: string): void {
    if (new URL(url, 'http://x').searchParams.get('apikey') !== this.key) {
      this.rejectedKeys += 1;
      socket.close(4001, 'bad key');
      return;
    }
    const conn = this.sockets.push(socket) - 1;
    socket.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as Json;
      this.inbox.push({ conn, msg });
      if (msg.action === 'subscribe') {
        const symbols = String((msg.params as Json).symbols).split(',');
        socket.send(JSON.stringify({ event: 'subscribe-status', status: 'ok', success: symbols.map((symbol) => ({ symbol })), fails: null }));
      } else if (msg.action === 'heartbeat') {
        socket.send(JSON.stringify({ event: 'heartbeat', status: 'ok' }));
      }
    });
  }

  private async onRest(url: string, res: import('node:http').ServerResponse): Promise<void> {
    const parsed = new URL(url, 'http://x');
    this.restCalls.push(parsed);
    if (this.restDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.restDelayMs));
    const reply = (body: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (parsed.searchParams.get('apikey') !== this.key) return reply({ code: 401, message: 'bad key', status: 'error' });
    const leaky = `upstream said no for ${parsed.pathname}?apikey=${this.key}`; // real upstreams can echo the request
    if (this.restMode === 'rate-limited') return reply({ code: 429, message: leaky, status: 'error' });
    if (this.restMode === 'bad-request') return reply({ code: 400, message: leaky, status: 'error' });
    const size = Number(parsed.searchParams.get('outputsize') ?? 30);
    reply({ meta: fixture.meta, values: fixture.values.slice(0, size), status: 'ok' });
  }
}
