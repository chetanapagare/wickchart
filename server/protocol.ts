import { z } from 'zod';
import type { FeedMode, UpstreamStatus } from './feed/types';

/** Hard ceiling for one inbound WebSocket message. Real messages are far smaller. */
export const MAX_MESSAGE_BYTES = 8 * 1024;

export const CHAOS_MODES = ['off', 'duplicates', 'reorder', 'gaps', 'disconnect', 'slow'] as const;
export type ChaosMode = (typeof CHAOS_MODES)[number];

const symbol = z.string().min(1).max(32); // shape is checked again, with the allowlist, by the hub
const symbols = z.array(symbol).min(1).max(50);

/** Every client message. `.strict()` rejects unknown fields, the discriminated union rejects unknown types. */
export const clientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), symbols }).strict(),
  z.object({ type: z.literal('unsubscribe'), symbols }).strict(),
  z.object({ type: z.literal('resync'), symbol, sid: z.string().min(1).max(64), sinceSeq: z.int().min(0) }).strict(),
  z.object({ type: z.literal('ping'), t0: z.number() }).strict(),
  z.object({ type: z.literal('chaos'), mode: z.enum(CHAOS_MODES) }).strict(),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;

export type ParseResult =
  | { ok: true; message: ClientMessage }
  | { ok: false; code: 'too_large' | 'invalid_json' | 'invalid_message' };

/** Raw text frame -> validated message. Never throws; the caller turns a failure into a generic error reply. */
export function parseClientMessage(raw: string): ParseResult {
  if (Buffer.byteLength(raw, 'utf8') > MAX_MESSAGE_BYTES) return { ok: false, code: 'too_large' };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'invalid_json' };
  }
  const result = clientMessageSchema.safeParse(json);
  return result.success ? { ok: true, message: result.data } : { ok: false, code: 'invalid_message' };
}

/** A tick as kept in the ring buffer and returned by resync. */
export interface TickSnapshot {
  /** Source time, epoch ms (Twelve Data rounds it to the minute). */
  t: number;
  p: number;
  /** Proxy-assigned, strictly increasing within one proxy run (sid). */
  seq: number;
  /** Proxy receive time, epoch ms. */
  rt: number;
}

export interface HelloMessage {
  type: 'hello';
  sid: string;
  serverTime: number;
  source: FeedMode;
}
export interface TickMessage extends TickSnapshot {
  type: 'tick';
  s: string;
}
export interface StatusMessage {
  type: 'status';
  upstream: UpstreamStatus;
  source: FeedMode;
}
export interface ResyncMessage {
  type: 'resync';
  symbol: string;
  ticks: TickSnapshot[];
}
export interface RefetchMessage {
  type: 'refetch';
  symbol: string;
}
export interface PongMessage {
  type: 'pong';
  t0: number;
  serverNow: number;
}
export interface ErrorMessage {
  type: 'error';
  code: string;
  message: string;
}

export type ServerMessage = HelloMessage | TickMessage | StatusMessage | ResyncMessage | RefetchMessage | PongMessage | ErrorMessage;
