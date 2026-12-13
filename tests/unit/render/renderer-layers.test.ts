import { describe, expect, it } from 'vitest';
import { LAYER_ALL, LAYER_BACKGROUND, LAYER_MAIN, LAYER_OVERLAY } from '../../../src/core/layers';
import { formatPrice, niceTicks, yToPrice } from '../../../src/core/scale/price-scale';
import { indexToX } from '../../../src/core/scale/time-scale';
import type { ChartState } from '../../../src/core/state/chart-state';
import type { Bar } from '../../../src/core/types';
import { getTimeFormatter } from '../../../src/render/format';
import { createRenderer } from '../../../src/render/renderer';
import { DARK_THEME, LIGHT_THEME } from '../../../src/render/theme';
import { createMockContext } from '../../helpers/mock-canvas';
import type { MockContext } from '../../helpers/mock-canvas';
import { T0, assigned, frameOf, makeBars, makeRig, makeSeries, texts, viewOf } from './fixtures';
import type { Rig } from './fixtures';

function finiteArgs(ctx: MockContext): boolean {
  return ctx.calls.every((c) => c.args.every((a) => typeof a !== 'number' || Number.isFinite(a)));
}

describe('layer isolation', () => {
  const setup = (): { rig: Rig; frame: ReturnType<typeof frameOf> } => {
    const rig = makeRig(800, 400, 2);
    const series = makeSeries(makeBars(200, '1m', true));
    const frame = frameOf(series, viewOf(rig, series), { connection: 'live', nowMs: (T0 + 20_000 * 60) * 1000 });
    rig.renderer.draw(LAYER_ALL, frame);
    for (const ctx of [rig.background, rig.main, rig.overlay]) ctx.reset();
    return { rig, frame };
  };

  it('an overlay-only draw makes zero calls on the main and background contexts', () => {
    const { rig, frame } = setup();
    rig.renderer.draw(LAYER_OVERLAY, frame);
    expect(rig.background.calls).toHaveLength(0);
    expect(rig.main.calls).toHaveLength(0);
    expect(rig.overlay.calls.length).toBeGreaterThan(0);
  });

  it('a mouse move (crosshair change) redraws the overlay only', () => {
    const { rig, frame } = setup();
    const state: ChartState = { ...frame.state, crosshair: { x: 200, y: 150 } };
    rig.renderer.draw(LAYER_OVERLAY, { ...frame, state });
    expect(rig.background.calls).toHaveLength(0);
    expect(rig.main.calls).toHaveLength(0);
  });

  it('a main-only draw touches only main; a background-only draw only the background', () => {
    const { rig, frame } = setup();
    rig.renderer.draw(LAYER_MAIN, frame);
    expect(rig.background.calls).toHaveLength(0);
    expect(rig.overlay.calls).toHaveLength(0);
    expect(rig.main.calls.length).toBeGreaterThan(0);
    rig.main.reset();
    rig.renderer.draw(LAYER_BACKGROUND, frame);
    expect(rig.main.calls).toHaveLength(0);
    expect(rig.overlay.calls).toHaveLength(0);
    expect(rig.background.calls.length).toBeGreaterThan(0);
  });

  it('a tick (main and overlay) leaves the background alone', () => {
    const { rig, frame } = setup();
    rig.renderer.draw(LAYER_MAIN | LAYER_OVERLAY, frame);
    expect(rig.background.calls).toHaveLength(0);
    expect(rig.main.calls.length).toBeGreaterThan(0);
    expect(rig.overlay.calls.length).toBeGreaterThan(0);
  });

  it('draws nothing for an empty mask', () => {
    const { rig, frame } = setup();
    rig.renderer.draw(0, frame);
    expect([rig.background, rig.main, rig.overlay].every((c) => c.calls.length === 0)).toBe(true);
  });
});

describe('overlay layer', () => {
  const known: Bar[] = [
    { time: T0, open: 98, high: 99, low: 97, close: 98.5, volume: 10 },
    { time: T0 + 60, open: 100, high: 105, low: 95, close: 102, volume: 1234 },
  ];

  it('prints the legend of the last bar when there is no crosshair', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(known);
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, viewOf(rig, series)));
    expect(texts(rig.overlay)).toContain('O 100.00  H 105.00  L 95.00  C 102.00  +2.00%  V 1.2K');
    expect(assigned(rig.overlay, 'fillStyle')).toContain(DARK_THEME.up);
  });

  it('colours a falling bar red, and omits V when the bar has no volume', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries([{ time: T0, open: 100, high: 101, low: 97, close: 98 }]);
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, viewOf(rig, series)));
    expect(texts(rig.overlay)).toContain('O 100.00  H 101.00  L 97.00  C 98.00  -2.00%');
    expect(assigned(rig.overlay, 'fillStyle')).toContain(DARK_THEME.down);
  });

  it('shows the bar under the crosshair, snapped to its centre, with price and time pills', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(100, '1m', true));
    const base = viewOf(rig, series);
    const target = 60;
    const crossX = indexToX(base.time, target) + 2.3;
    const state: ChartState = { ...base, crosshair: { x: crossX, y: 120 } };
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, state));

    const moves = rig.overlay.named('moveTo').map((c) => c.args as number[]);
    const verticalX = moves.find((a) => a[1] === 0)![0]!;
    expect(Math.abs(verticalX - indexToX(base.time, target))).toBeLessThanOrEqual(1);
    expect(Math.abs(verticalX - crossX)).toBeGreaterThan(1);
    const horizontalY = moves.find((a) => a[0] === 0 && a[1] !== 0)![1]!;
    expect(Math.abs(horizontalY - 120)).toBeLessThanOrEqual(1);

    const bar = series.barAt(target)!;
    const shown = texts(rig.overlay);
    expect(shown.some((t) => t.startsWith(`O ${formatPrice(bar.open, 2)}`))).toBe(true);
    expect(shown).toContain(formatPrice(yToPrice(state.price, 120), 2));
    expect(shown).toContain(getTimeFormatter('UTC', 'en-US').full(bar.time, '1m'));
    expect(assigned(rig.overlay, 'strokeStyle')).toContain(DARK_THEME.crosshair);
  });

  it('draws no crosshair without one, or with the pointer outside the plot', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(100));
    const base = viewOf(rig, series);
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, base));
    expect(rig.overlay.count('stroke')).toBe(0);
    rig.overlay.reset();
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, { ...base, crosshair: { x: 790, y: 100 } }));
    expect(rig.overlay.count('stroke')).toBe(0);
    rig.overlay.reset();
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, { ...base, crosshair: { x: 100, y: 100 } }));
    expect(rig.overlay.count('stroke')).toBe(1);
  });

  it('follows the pointer past the last bar instead of snapping', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(50));
    const base = viewOf(rig, series, 8, 49 + 20);
    const x = indexToX(base.time, 60);
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, { ...base, crosshair: { x, y: 100 } }));
    const verticalX = rig.overlay.named('moveTo').map((c) => c.args as number[]).find((a) => a[1] === 0)![0]!;
    expect(Math.abs(verticalX - x)).toBeLessThanOrEqual(1);
  });

  it.each([
    ['live', 'LIVE'],
    ['reconnecting', 'RECONNECTING'],
    ['stale', 'STALE'],
    ['simulated', 'SIMULATED'],
    ['down', 'DOWN'],
  ] as const)('shows the %s badge as a word as well as a colour', (connection, word) => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(10));
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, viewOf(rig, series), { connection }));
    expect(texts(rig.overlay)).toContain(word);
    expect(rig.overlay.count('arc')).toBe(1);
  });

  it('shows no badge when idle', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(10));
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, viewOf(rig, series), { connection: 'idle' }));
    expect(rig.overlay.count('arc')).toBe(0);
    expect(texts(rig.overlay)).toHaveLength(1); // the legend only
  });

  it('explains the markers in a compact legend only when asked', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(10));
    const state = viewOf(rig, series);
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, state, { showIntegrityLegend: true, connection: 'live' }));
    const shown = texts(rig.overlay).join('|');
    for (const word of ['gap', 'repaired', 'stale', 'reconnect']) expect(shown).toContain(word);
    rig.overlay.reset();
    rig.renderer.draw(LAYER_OVERLAY, frameOf(series, state, { showIntegrityLegend: false, connection: 'live' }));
    expect(texts(rig.overlay).join('|')).not.toContain('repaired');
  });
});

describe('background layer', () => {
  it('paints the background, grid at the nice ticks, right-aligned price labels and time labels, clipped to the plot', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(300));
    const state = viewOf(rig, series);
    rig.renderer.draw(LAYER_BACKGROUND, frameOf(series, state));
    const { plot, priceAxis } = rig.renderer.layout();

    expect(rig.background.named('fillRect')[0]!.args).toEqual([0, 0, 800, 400]);
    expect(assigned(rig.background, 'fillStyle')[0]).toBe(DARK_THEME.background);
    expect(rig.background.count('clip')).toBeGreaterThanOrEqual(1);
    expect(rig.background.count('stroke')).toBe(2); // grid, then axis borders

    const ticks = niceTicks(state.price.range, plot.height, 44);
    const labels = texts(rig.background);
    for (const v of ticks.values) expect(labels).toContain(formatPrice(v, Math.max(2, ticks.decimals)));
    expect(labels.some((t) => /^\d\d:\d\d$/.test(t))).toBe(true);

    const priceLabels = rig.background.named('fillText').filter((c) => (c.args[1] as number) > priceAxis.x);
    expect(priceLabels.length).toBeGreaterThan(2);
    expect(new Set(priceLabels.map((c) => c.args[1])).size).toBe(1); // one right edge for every label
    expect(assigned(rig.background, 'textAlign')).toContain('right');
  });

  it('keeps every grid line inside the plot', () => {
    const rig = makeRig(800, 400, 2);
    const series = makeSeries(makeBars(300));
    rig.renderer.draw(LAYER_BACKGROUND, frameOf(series, viewOf(rig, series)));
    const { plot } = rig.renderer.layout();
    const gridLines = rig.background.named('lineTo').slice(0, -2); // the last two are the axis borders
    expect(gridLines.length).toBeGreaterThan(4);
    for (const c of gridLines) {
      expect(c.args[0] as number).toBeLessThanOrEqual(plot.width);
      expect(c.args[1] as number).toBeLessThanOrEqual(plot.height);
    }
  });
});

describe('robustness', () => {
  it('draws an empty series without errors or NaN', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries([]);
    expect(() => rig.renderer.draw(LAYER_ALL, frameOf(series, viewOf(rig, series), { connection: 'down' }))).not.toThrow();
    expect([rig.background, rig.main, rig.overlay].every(finiteArgs)).toBe(true);
  });

  it.each([
    ['a single bar', [{ time: T0, open: 5, high: 5, low: 5, close: 5 }]],
    ['flat prices', makeBars(60).map((b) => ({ ...b, open: 7, high: 7, low: 7, close: 7 }))],
    ['huge prices', makeBars(60).map((b) => ({ ...b, open: b.open * 1e9, high: b.high * 1e9, low: b.low * 1e9, close: b.close * 1e9 }))],
    ['tiny prices', makeBars(60).map((b) => ({ ...b, open: b.open * 1e-7, high: b.high * 1e-7, low: b.low * 1e-7, close: b.close * 1e-7 }))],
  ] as const)('never sends a non-finite number to the canvas for %s', (_name, bars) => {
    const rig = makeRig(800, 400, 1.5);
    const series = makeSeries([...bars] as Bar[]);
    const base = viewOf(rig, series);
    rig.renderer.draw(LAYER_ALL, frameOf(series, { ...base, crosshair: { x: 300, y: 100 } }, { connection: 'stale', showIntegrityLegend: true }));
    expect([rig.background, rig.main, rig.overlay].every(finiteArgs)).toBe(true);
  });

  it('does nothing before the first resize', () => {
    const background = createMockContext();
    const main = createMockContext();
    const overlay = createMockContext();
    const renderer = createRenderer({ background, main, overlay });
    const series = makeSeries(makeBars(10));
    const rig = makeRig();
    background.reset();
    renderer.draw(LAYER_ALL, frameOf(series, viewOf(rig, series)));
    expect([background, main, overlay].every((c) => c.calls.length === 0)).toBe(true);
  });
});

describe('lifecycle', () => {
  it('applies the dpr transform on resize and at the start of each layer draw', () => {
    const rig = makeRig(800, 400, 2);
    for (const ctx of [rig.background, rig.main, rig.overlay]) {
      expect(ctx.named('setTransform').at(-1)!.args).toEqual([2, 0, 0, 2, 0, 0]);
    }
    rig.renderer.resize(500, 300, 1.5);
    for (const ctx of [rig.background, rig.main, rig.overlay]) {
      expect(ctx.named('setTransform').at(-1)!.args).toEqual([1.5, 0, 0, 1.5, 0, 0]);
    }
    const series = makeSeries(makeBars(10));
    rig.main.reset();
    rig.renderer.draw(LAYER_MAIN, frameOf(series, viewOf(rig, series)));
    expect(rig.main.calls[0]!.name).toBe('setTransform');
    expect(rig.main.named('clearRect')[0]!.args).toEqual([0, 0, 500, 300]);
  });

  it('falls back to dpr 1 and size 0 for invalid input', () => {
    const rig = makeRig(800, 400, 1);
    rig.renderer.resize(Number.NaN, -3, 0);
    const l = rig.renderer.layout();
    expect([l.width, l.height, l.plot.width, l.plot.height]).toEqual([0, 0, 0, 0]);
    expect(rig.main.named('setTransform').at(-1)!.args).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('applies a new theme to the next draw', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(50));
    const frame = frameOf(series, viewOf(rig, series));
    rig.renderer.setTheme(LIGHT_THEME);
    rig.renderer.draw(LAYER_BACKGROUND, frame);
    expect(assigned(rig.background, 'fillStyle')[0]).toBe(LIGHT_THEME.background);
  });

  it('destroy drops the contexts: later calls are safe no-ops, and calling it twice is fine', () => {
    const rig = makeRig(800, 400, 1);
    const series = makeSeries(makeBars(50));
    const frame = frameOf(series, viewOf(rig, series));
    rig.renderer.draw(LAYER_ALL, frame);
    rig.renderer.destroy();
    expect(() => rig.renderer.destroy()).not.toThrow();
    for (const ctx of [rig.background, rig.main, rig.overlay]) ctx.reset();
    expect(() => {
      rig.renderer.draw(LAYER_ALL, frame);
      rig.renderer.resize(100, 100, 2);
      rig.renderer.setPriceDecimals(4);
      rig.renderer.setTheme(LIGHT_THEME);
    }).not.toThrow();
    expect([rig.background, rig.main, rig.overlay].every((c) => c.calls.length === 0)).toBe(true);
    expect(() => rig.renderer.layout()).not.toThrow();
  });
});
