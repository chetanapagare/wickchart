import { Emitter } from '../../../server/util/emitter';
import type { FeedEvents, FeedMode, FeedSource, FeedTick, UpstreamStatus } from '../../../server/feed/types';
import type { ClientSink } from '../../../server/hub';
import type { ServerMessage, TickMessage } from '../../../server/protocol';

/** A feed the test drives by hand and whose subscribe/unsubscribe calls it can inspect. */
export class FakeFeed extends Emitter<FeedEvents> implements FeedSource {
  source: FeedMode = 'live';
  started = false;
  stopped = false;
  readonly subscribeCalls: string[][] = [];
  readonly unsubscribeCalls: string[][] = [];
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
  subscribe(symbols: readonly string[]): void {
    this.subscribeCalls.push([...symbols]);
  }
  unsubscribe(symbols: readonly string[]): void {
    this.unsubscribeCalls.push([...symbols]);
  }
  tick(symbol: string, price: number, timeMs = 1_700_000_000_000): void {
    const tick: FeedTick = { symbol, timeMs, price };
    this.emit('tick', tick);
  }
  setStatus(status: UpstreamStatus): void {
    this.emit('status', status);
  }
}

/** A client connection the test can inspect, with a controllable socket buffer. */
export class TestClient implements ClientSink {
  readonly messages: ServerMessage[] = [];
  buffered = 0;
  send(message: ServerMessage): void {
    this.messages.push(message);
  }
  bufferedAmount(): number {
    return this.buffered;
  }
  get ticks(): TickMessage[] {
    return this.messages.filter((m): m is TickMessage => m.type === 'tick');
  }
}
