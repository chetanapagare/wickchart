import type { Tick } from '../core/types';

export type UpstreamStatus = 'live' | 'reconnecting' | 'down';
export type FeedSourceKind = 'live' | 'replay';

export interface WireTick {
  t: number;
  p: number;
  seq: number;
  rt: number;
}

/** Messages the proxy sends (docs/PROXY.md). `t` is the source timestamp, `rt` the proxy receive time, both epoch ms. */
export type ServerMessage =
  | { type: 'hello'; sid: string; serverTime: number; source: FeedSourceKind }
  | ({ type: 'tick'; s: string } & WireTick)
  | { type: 'status'; upstream: UpstreamStatus; source: FeedSourceKind }
  | { type: 'resync'; symbol: string; ticks: WireTick[] }
  | { type: 'refetch'; symbol: string }
  | { type: 'pong'; t0: number; serverNow: number }
  | { type: 'error'; code: string; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isSource = (v: unknown): v is FeedSourceKind => v === 'live' || v === 'replay';
const isUpstream = (v: unknown): v is UpstreamStatus => v === 'live' || v === 'reconnecting' || v === 'down';

function wireTick(v: unknown): WireTick | null {
  if (!isRecord(v)) return null;
  const { t, p, seq, rt } = v;
  if (!isNum(t) || !isNum(p) || p <= 0 || !isNum(seq) || !Number.isInteger(seq) || seq < 0 || !isNum(rt)) return null;
  return { t, p, seq, rt };
}

/** Validates one inbound message. Returns null for anything malformed or unknown, never throws. */
export function parseServerMessage(raw: unknown): ServerMessage | null {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isRecord(v)) return null;
  switch (v.type) {
    case 'hello':
      return isStr(v.sid) && isNum(v.serverTime) && isSource(v.source) ? { type: 'hello', sid: v.sid, serverTime: v.serverTime, source: v.source } : null;
    case 'tick': {
      const tick = wireTick(v);
      return tick !== null && isStr(v.s) ? { type: 'tick', s: v.s, ...tick } : null;
    }
    case 'status':
      return isUpstream(v.upstream) && isSource(v.source) ? { type: 'status', upstream: v.upstream, source: v.source } : null;
    case 'resync': {
      if (!isStr(v.symbol) || !Array.isArray(v.ticks)) return null;
      const ticks: WireTick[] = [];
      for (const item of v.ticks) {
        const tick = wireTick(item);
        if (tick === null) return null;
        ticks.push(tick);
      }
      return { type: 'resync', symbol: v.symbol, ticks };
    }
    case 'refetch':
      return isStr(v.symbol) ? { type: 'refetch', symbol: v.symbol } : null;
    case 'pong':
      return isNum(v.t0) && isNum(v.serverNow) ? { type: 'pong', t0: v.t0, serverNow: v.serverNow } : null;
    case 'error':
      return isStr(v.code) && typeof v.message === 'string' ? { type: 'error', code: v.code, message: v.message } : null;
    default:
      return null;
  }
}

export function toCoreTick(symbol: string, tick: WireTick): Tick {
  return { symbol, time: tick.t, price: tick.p, seq: tick.seq, rt: tick.rt };
}

export const subscribeMessage = (symbols: readonly string[]): string => JSON.stringify({ type: 'subscribe', symbols });
export const unsubscribeMessage = (symbols: readonly string[]): string => JSON.stringify({ type: 'unsubscribe', symbols });
export const resyncMessage = (symbol: string, sid: string, sinceSeq: number): string => JSON.stringify({ type: 'resync', symbol, sid, sinceSeq });
export const pingMessage = (t0: number): string => JSON.stringify({ type: 'ping', t0 });
