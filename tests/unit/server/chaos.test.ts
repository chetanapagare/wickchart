import { describe, expect, it } from 'vitest';
import { ChaosFilter } from '../../../server/chaos';
import type { TickMessage } from '../../../server/protocol';
import { FakeClock } from './fake-clock';

const tick = (seq: number): TickMessage => ({ type: 'tick', s: 'BTC/USD', t: 0, p: 100 + seq, seq, rt: seq });

function setup() {
  const clock = new FakeClock();
  const sent: number[] = [];
  let disconnects = 0;
  const chaos = new ChaosFilter({ deliver: (m) => sent.push(m.seq), clock, disconnect: () => (disconnects += 1) });
  return { clock, sent, chaos, disconnects: () => disconnects };
}

describe('ChaosFilter', () => {
  it('passes ticks through untouched by default and after "off"', () => {
    const { sent, chaos } = setup();
    chaos.tick(tick(1));
    chaos.setMode('duplicates');
    chaos.setMode('off');
    chaos.tick(tick(2));
    expect(sent).toEqual([1, 2]);
  });

  it('duplicates: every tick is sent twice with the same seq', () => {
    const { sent, chaos } = setup();
    chaos.setMode('duplicates');
    chaos.tick(tick(1));
    chaos.tick(tick(2));
    expect(sent).toEqual([1, 1, 2, 2]);
  });

  it('reorder: adjacent ticks are swapped in the send order, seq unchanged', () => {
    const { sent, chaos } = setup();
    chaos.setMode('reorder');
    for (const seq of [1, 2, 3, 4]) chaos.tick(tick(seq));
    expect(sent).toEqual([2, 1, 4, 3]);
  });

  it('reorder: leaving the mode releases a tick that is still held back', () => {
    const { sent, chaos } = setup();
    chaos.setMode('reorder');
    chaos.tick(tick(1));
    expect(sent).toEqual([]);
    chaos.setMode('off');
    expect(sent).toEqual([1]);
  });

  it('gaps: drops ticks for 90 s, then resumes by itself', () => {
    const { sent, chaos, clock } = setup();
    chaos.setMode('gaps');
    chaos.tick(tick(1));
    clock.advance(89_999);
    chaos.tick(tick(2));
    clock.advance(1);
    chaos.tick(tick(3));
    chaos.tick(tick(4));
    expect(sent).toEqual([3, 4]);
  });

  it('disconnect: closes the client once and goes back to normal', () => {
    const { sent, chaos, disconnects } = setup();
    chaos.setMode('disconnect');
    expect(disconnects()).toBe(1);
    chaos.tick(tick(1));
    expect(sent).toEqual([1]);
    expect(disconnects()).toBe(1);
  });

  it('slow: delays every tick by 3 s, preserving order', () => {
    const { sent, chaos, clock } = setup();
    chaos.setMode('slow');
    chaos.tick(tick(1));
    clock.advance(1000);
    chaos.tick(tick(2));
    clock.advance(1999);
    expect(sent).toEqual([]);
    clock.advance(1);
    expect(sent).toEqual([1]);
    clock.advance(1000);
    expect(sent).toEqual([1, 2]);
  });

  it('dispose() cancels delayed ticks and timers', () => {
    const { sent, chaos, clock } = setup();
    chaos.setMode('slow');
    chaos.tick(tick(1));
    chaos.dispose();
    clock.advance(10_000);
    expect(sent).toEqual([]);
    expect(clock.pending).toBe(0);
  });
});
