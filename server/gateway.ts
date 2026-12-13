import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { ChaosFilter } from './chaos';
import type { ClientSink, Hub, RejectReason } from './hub';
import { MAX_MESSAGE_BYTES, parseClientMessage, type ClientMessage, type ServerMessage } from './protocol';
import { repeat, systemClock, type Clock } from './util/clock';
import { nullLogger, type Logger } from './util/logger';
import { TokenBucket } from './util/token-bucket';

export interface GatewayOptions {
  hub: Hub;
  clock?: Clock;
  log?: Logger;
  /** Browser origins allowed besides the page's own host. */
  allowedOrigins?: readonly string[];
  maxConnectionsPerIp?: number;
  trustProxyHops?: number;
  /** Per-client chaos messages are refused unless this is on (ENABLE_CHAOS=1). */
  enableChaos?: boolean;
  pingIntervalMs?: number;
}

export interface Gateway {
  connectionCount(): number;
  /** Stops accepting upgrades, closes every socket (1001), and resolves when they are gone. */
  close(): Promise<void>;
}

/** CSWSH defence. No Origin = not a browser (curl, scripts, tests): allowed. Otherwise same host or an allowed origin. */
export function isOriginAllowed(origin: string | undefined, host: string | undefined, allowed: readonly string[]): boolean {
  if (origin === undefined) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false; // "null" (sandboxed pages) and garbage
  }
  if (host !== undefined && parsed.host === host) return true;
  // Opaque origins (file:, data:) serialise as the string "null": never match them by that.
  return allowed.includes(origin) || (parsed.origin !== 'null' && allowed.includes(parsed.origin));
}

/**
 * The connecting client's IP. Behind `hops` trusted reverse proxies, the address the nearest one appended
 * is the LAST entry of X-Forwarded-For; earlier entries can be forged by the client, so they are ignored.
 */
export function clientIp(req: IncomingMessage, hops: number): string {
  if (hops > 0) {
    const header = req.headers['x-forwarded-for'];
    const entries = (Array.isArray(header) ? header.join(',') : (header ?? ''))
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '');
    const ip = entries[entries.length - hops];
    if (ip) return ip;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

const REJECT_TEXT: Record<RejectReason, string> = {
  invalid_symbol: 'Invalid symbol',
  symbol_not_allowed: 'Symbol not allowed',
  client_limit: 'Subscription limit reached for this connection',
  upstream_limit: 'The server is at its symbol limit',
};
// Generic on purpose: no stack traces, no internals.
const PARSE_ERROR_TEXT = { too_large: 'Message too large', invalid_json: 'Invalid JSON', invalid_message: 'Invalid message' } as const;

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

const rawToText = (data: RawData): string =>
  Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');

/** WS /ws on the Fastify HTTP server: we handle the upgrade ourselves so the path, Origin and IP checks come first. */
export function attachGateway(server: Server, options: GatewayOptions): Gateway {
  const { hub } = options;
  const clock = options.clock ?? systemClock;
  const log = options.log ?? nullLogger;
  const allowedOrigins = options.allowedOrigins ?? [];
  const maxPerIp = options.maxConnectionsPerIp ?? 20;
  const hops = options.trustProxyHops ?? 0;
  const pingIntervalMs = options.pingIntervalMs ?? 15_000;
  const connectionsPerIp = new Map<string, number>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let path: string;
    try {
      path = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      return rejectUpgrade(socket, 400, 'Bad Request');
    }
    if (path !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');
    if (!isOriginAllowed(req.headers.origin, req.headers.host, allowedOrigins)) return rejectUpgrade(socket, 403, 'Forbidden');
    const ip = clientIp(req, hops);
    const open = connectionsPerIp.get(ip) ?? 0;
    if (open >= maxPerIp) return rejectUpgrade(socket, 429, 'Too Many Requests');
    connectionsPerIp.set(ip, open + 1);
    // The TCP socket always emits 'close', even if the handshake never completes, so the count cannot leak.
    socket.once('close', () => {
      const left = (connectionsPerIp.get(ip) ?? 1) - 1;
      if (left <= 0) connectionsPerIp.delete(ip);
      else connectionsPerIp.set(ip, left);
    });
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws));
  };
  server.on('upgrade', onUpgrade);

  function onConnection(ws: WebSocket): void {
    const sendRaw = (message: ServerMessage, json?: string): void => {
      if (ws.readyState === ws.OPEN) ws.send(json ?? JSON.stringify(message));
    };
    const chaos = new ChaosFilter({
      deliver: sendRaw,
      clock,
      disconnect: () => ws.close(1012, 'chaos: disconnect'),
    });
    const client: ClientSink = {
      send: (message, json) => (message.type === 'tick' ? chaos.tick(message, json) : sendRaw(message, json)),
      bufferedAmount: () => ws.bufferedAmount,
    };
    const sendError = (code: string, message: string): void => sendRaw({ type: 'error', code, message });

    hub.addClient(client);
    sendRaw(hub.hello());
    sendRaw(hub.statusMessage());

    // Liveness: protocol-level ping every interval; a client that missed 2 in a row is dead.
    let missed = 0;
    ws.on('pong', () => {
      missed = 0;
    });
    const stopPing = repeat(clock, pingIntervalMs, () => {
      if (missed >= 2) {
        ws.terminate();
        return;
      }
      missed += 1;
      ws.ping();
    });

    // A client may send bursts (a resubscribe after reconnect), but not a flood.
    const budget = new TokenBucket(40, 10, () => clock.now());

    const handle = (message: ClientMessage): void => {
      switch (message.type) {
        case 'subscribe': {
          const rejected = hub.subscribe(client, message.symbols);
          for (const reason of new Set(rejected.map((r) => r.reason))) {
            const symbols = rejected.filter((r) => r.reason === reason && reason !== 'invalid_symbol').map((r) => r.symbol);
            sendError(reason, symbols.length > 0 ? `${REJECT_TEXT[reason]}: ${symbols.join(', ')}` : REJECT_TEXT[reason]);
          }
          return;
        }
        case 'unsubscribe':
          hub.unsubscribe(client, message.symbols);
          return;
        case 'resync':
          sendRaw(hub.resync(message.symbol, message.sid, message.sinceSeq));
          return;
        case 'ping':
          sendRaw({ type: 'pong', t0: message.t0, serverNow: clock.now() });
          return;
        case 'chaos':
          if (!options.enableChaos) sendError('chaos_disabled', 'Chaos mode is not enabled on this server');
          else chaos.setMode(message.mode);
          return;
      }
    };

    ws.on('message', (data, isBinary) => {
      if (isBinary) return; // the protocol is JSON text only
      if (!budget.tryTake()) {
        ws.close(1008, 'rate limit');
        return;
      }
      const parsed = parseClientMessage(rawToText(data));
      if (!parsed.ok) sendError(parsed.code, PARSE_ERROR_TEXT[parsed.code]);
      else handle(parsed.message);
    });
    ws.on('error', (error) => {
      log.warn('client socket error', { error: error.message });
      ws.terminate();
    });
    ws.on('close', () => {
      stopPing();
      chaos.dispose();
      hub.removeClient(client);
    });
  }

  return {
    connectionCount: () => wss.clients.size,
    async close(): Promise<void> {
      server.off('upgrade', onUpgrade);
      for (const ws of wss.clients) ws.close(1001, 'server shutting down');
      const force = clock.setTimeout(() => wss.clients.forEach((ws) => ws.terminate()), 1000);
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      clock.clearTimeout(force);
    },
  };
}
