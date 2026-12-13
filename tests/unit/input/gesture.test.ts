import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanSource } from '../../helpers/layer-scan';
import * as inputModule from '../../../src/core/input';
import { createGestureMachine } from '../../../src/core/input/gesture';
import type { GestureConfigOverrides } from '../../../src/core/input/gesture';
import { DEFAULT_GESTURE_CONFIG as D } from '../../../src/core/input/types';
import type { GestureAction, GestureMachine, InputEvent, PointerKind, Zone } from '../../../src/core/input/types';

// ---------------------------------------------------------------------------------------------
// Event and action builders. Times are in ms, coordinates in CSS px.
// ---------------------------------------------------------------------------------------------

interface PointerOpts {
  id?: number;
  kind?: PointerKind;
  zone?: Zone;
}

type WheelInput = Extract<InputEvent, { type: 'wheel' }>;

const down = (t: number, x: number, y: number, o: PointerOpts & { button?: number } = {}): InputEvent => ({
  type: 'pointerdown',
  id: o.id ?? 1,
  kind: o.kind ?? 'mouse',
  x,
  y,
  t,
  zone: o.zone ?? 'plot',
  button: o.button ?? 0,
});

const move = (t: number, x: number, y: number, o: PointerOpts = {}): InputEvent => ({
  type: 'pointermove',
  id: o.id ?? 1,
  kind: o.kind ?? 'mouse',
  x,
  y,
  t,
  zone: o.zone ?? 'plot',
});

const up = (t: number, x: number, y: number, o: PointerOpts = {}): InputEvent => ({
  type: 'pointerup',
  id: o.id ?? 1,
  kind: o.kind ?? 'mouse',
  x,
  y,
  t,
  zone: o.zone ?? 'plot',
});

const cancel = (t: number, id = 1): InputEvent => ({ type: 'pointercancel', id, t });
const leave = (t: number, id = 1): InputEvent => ({ type: 'pointerleave', id, t });
const tick = (t: number): InputEvent => ({ type: 'tick', t });
const dblclick = (zone: Zone, t = 0): InputEvent => ({ type: 'dblclick', x: 10, y: 10, zone, t });

const wheel = (o: Partial<WheelInput>): InputEvent => ({
  type: 'wheel',
  x: 100,
  y: 50,
  dx: 0,
  dy: 0,
  unit: 'pixel',
  ctrl: false,
  shift: false,
  zone: 'plot',
  t: 0,
  ...o,
});

const key = (k: string, o: { shift?: boolean; ctrl?: boolean; t?: number } = {}): InputEvent => ({
  type: 'key',
  key: k,
  shift: o.shift ?? false,
  ctrl: o.ctrl ?? false,
  t: o.t ?? 0,
});

const pan = (dx: number): GestureAction => ({ type: 'pan', dx });
const crosshair = (x: number, y: number): GestureAction => ({ type: 'crosshair', x, y });
const zoom = (factor: number, anchorX: number | null): GestureAction => ({ type: 'zoom', factor, anchorX });
const HIDE: GestureAction = { type: 'crosshair-hide' };

// Two distinct touch pointers, plus a third that the machine must ignore.
const T1: PointerOpts = { id: 11, kind: 'touch' };
const T2: PointerOpts = { id: 12, kind: 'touch' };
const T3: PointerOpts = { id: 13, kind: 'touch' };

const NO_INERTIA: GestureConfigOverrides = { inertia: { enabled: false } };

const sumPan = (actions: GestureAction[]): number =>
  actions.reduce((sum, a) => (a.type === 'pan' ? sum + a.dx : sum), 0);

/** Asserts the output is exactly one pan and returns its dx. */
function onlyPan(actions: GestureAction[]): number {
  expect(actions).toHaveLength(1);
  const a = actions[0]!;
  if (a.type !== 'pan') throw new Error(`expected pan, got ${a.type}`);
  return a.dx;
}

/** Asserts the output is exactly one zoom and returns it. */
function onlyZoom(actions: GestureAction[]): { factor: number; anchorX: number | null } {
  expect(actions).toHaveLength(1);
  const a = actions[0]!;
  if (a.type !== 'zoom') throw new Error(`expected zoom, got ${a.type}`);
  return a;
}

/** Mouse (or other pointer) fling to the right: release velocity is (160 - 110) / (30 - 10) = 2.5 px/ms. */
function flingRight(m: GestureMachine, o: PointerOpts = {}, releaseT = 40): void {
  m.handle(down(0, 100, 100, o));
  m.handle(move(10, 110, 100, o));
  m.handle(move(20, 130, 100, o));
  m.handle(move(30, 160, 100, o));
  m.handle(up(releaseT, 160, 100, o));
}

/** Two fingers down: first at (100,100), second at (200,100), so distance 100 and midpoint x 150. */
function startPinch(m: GestureMachine): void {
  m.handle(down(0, 100, 100, T1));
  m.handle(down(5, 200, 100, T2));
}

// ---------------------------------------------------------------------------------------------
// Mouse and pen
// ---------------------------------------------------------------------------------------------

describe('mouse and pen: crosshair', () => {
  it('pointermove with no button pressed in the plot returns a crosshair at the pointer', () => {
    const m = createGestureMachine();
    expect(m.handle(move(0, 120, 45))).toEqual([crosshair(120, 45)]);
  });

  it('pointermove over an axis returns crosshair-hide', () => {
    const m = createGestureMachine();
    expect(m.handle(move(0, 300, 45, { zone: 'price-axis' }))).toEqual([HIDE]);
    expect(m.handle(move(1, 120, 400, { zone: 'time-axis' }))).toEqual([HIDE]);
  });

  it('pointerleave returns crosshair-hide', () => {
    const m = createGestureMachine();
    expect(m.handle(leave(0))).toEqual([HIDE]);
  });

  it('a pen behaves like a mouse', () => {
    const m = createGestureMachine();
    const pen: PointerOpts = { kind: 'pen' };
    expect(m.handle(move(0, 50, 50, pen))).toEqual([crosshair(50, 50)]);
    m.handle(down(1, 50, 50, pen));
    expect(m.handle(move(2, 60, 50, pen))).toEqual([pan(10), crosshair(60, 50)]);
  });
});

describe('mouse and pen: drag to pan', () => {
  it('moves below the drag threshold produce only crosshair actions', () => {
    const m = createGestureMachine();
    expect(m.handle(down(0, 100, 100))).toEqual([]);
    expect(m.handle(move(5, 102, 101))).toEqual([crosshair(102, 101)]);
    expect(m.handle(move(10, 98, 99))).toEqual([crosshair(98, 99)]);
  });

  it('the threshold is strict: exactly dragThresholdPx does not drag, just above does', () => {
    const exact = createGestureMachine();
    exact.handle(down(0, 100, 100));
    expect(exact.handle(move(5, 104, 100))).toEqual([crosshair(104, 100)]);
    expect(exact.handle(move(10, 100, 104))).toEqual([crosshair(100, 104)]);

    const above = createGestureMachine();
    above.handle(down(0, 100, 100));
    expect(above.handle(move(5, 104.25, 100))).toEqual([pan(4.25), crosshair(104.25, 100)]);
  });

  it('the threshold is Euclidean: 3 px right and 3 px down is 4.24 px away, so it drags', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100));
    expect(m.handle(move(5, 103, 103))).toEqual([pan(3), crosshair(103, 103)]);
  });

  it('the crossing move pans by the whole displacement, later moves by the delta, each followed by a crosshair', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100));
    expect(m.handle(move(10, 103, 100))).toEqual([crosshair(103, 100)]);
    expect(m.handle(move(20, 108, 100))).toEqual([pan(8), crosshair(108, 100)]);
    expect(m.handle(move(30, 111, 102))).toEqual([pan(3), crosshair(111, 102)]);
    expect(m.handle(move(40, 105, 102))).toEqual([pan(-6), crosshair(105, 102)]);
  });

  it('loses no pixels: the pans add up to the distance travelled from the down point', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100));
    let total = 0;
    for (let i = 1; i <= 12; i++) total += sumPan(m.handle(move(i * 10, 100 + i, 100)));
    expect(total).toBe(12);
  });

  it('a drag whose pointer goes back past the start keeps panning (the threshold does not re-arm)', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100));
    expect(m.handle(move(10, 110, 100))).toEqual([pan(10), crosshair(110, 100)]);
    expect(m.handle(move(20, 90, 100))).toEqual([pan(-20), crosshair(90, 100)]);
    expect(m.handle(move(30, 99, 100))).toEqual([pan(9), crosshair(99, 100)]);
    expect(m.handle(move(40, 100.5, 100))).toEqual([pan(1.5), crosshair(100.5, 100)]);
  });

  it('vertical movement never pans: the pan carries dx 0', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100));
    expect(m.handle(move(10, 100, 160))).toEqual([pan(0), crosshair(100, 160)]);
    expect(m.handle(move(20, 100, 40))).toEqual([pan(0), crosshair(100, 40)]);
  });

  it('ignores buttons other than 0 entirely', () => {
    const m = createGestureMachine();
    expect(m.handle(down(0, 100, 100, { button: 2 }))).toEqual([]);
    // No press was started, so this move is a plain hover and not a drag.
    expect(m.handle(move(10, 140, 100))).toEqual([crosshair(140, 100)]);
    expect(m.handle(up(20, 140, 100))).toEqual([]);
    expect(m.handle(down(30, 100, 100, { button: 1 }))).toEqual([]);
    expect(m.handle(move(40, 150, 100))).toEqual([crosshair(150, 100)]);
  });

  it('pointerup ends the drag', () => {
    const m = createGestureMachine(NO_INERTIA);
    m.handle(down(0, 100, 100));
    m.handle(move(10, 120, 100));
    expect(m.handle(up(20, 120, 100))).toEqual([]);
    expect(m.handle(move(30, 160, 100))).toEqual([crosshair(160, 100)]);
  });

  it('a press on the time axis starts nothing', () => {
    const m = createGestureMachine();
    expect(m.handle(down(0, 100, 400, { zone: 'time-axis' }))).toEqual([]);
    expect(m.handle(move(10, 140, 400, { zone: 'time-axis' }))).toEqual([HIDE]);
  });
});

describe('price axis', () => {
  it('a press on the price axis drags the price scale with no threshold, one dy per move', () => {
    const m = createGestureMachine();
    const axis: PointerOpts = { zone: 'price-axis' };
    expect(m.handle(down(0, 300, 100, axis))).toEqual([]);
    expect(m.handle(move(5, 300, 101, axis))).toEqual([{ type: 'price-scale-drag', dy: 1 }]);
    expect(m.handle(move(10, 304, 111, axis))).toEqual([{ type: 'price-scale-drag', dy: 10 }]);
    expect(m.handle(move(15, 304, 100, axis))).toEqual([{ type: 'price-scale-drag', dy: -11 }]);
    expect(m.handle(up(20, 304, 100, axis))).toEqual([]);
    // The press is over: this is a hover on an axis again.
    expect(m.handle(move(25, 304, 150, axis))).toEqual([HIDE]);
  });

  it('double click: price axis resets the scale, time axis scrolls to latest, plot does nothing', () => {
    const m = createGestureMachine();
    expect(m.handle(dblclick('price-axis'))).toEqual([{ type: 'price-scale-reset' }]);
    expect(m.handle(dblclick('time-axis'))).toEqual([{ type: 'scroll-to-latest' }]);
    expect(m.handle(dblclick('plot'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Wheel
// ---------------------------------------------------------------------------------------------

describe('wheel', () => {
  it('zooms about the pointer: factor = exp(-dy * sensitivity), dy > 0 zooms out', () => {
    const m = createGestureMachine();
    const out = onlyZoom(m.handle(wheel({ dy: 100, x: 250 })));
    expect(out.factor).toBeCloseTo(Math.exp(-100 * D.wheelZoomSensitivity), 12);
    expect(out.factor).toBeLessThan(1);
    expect(out.anchorX).toBe(250);

    const zoomIn = onlyZoom(m.handle(wheel({ dy: -100, x: 40 })));
    expect(zoomIn.factor).toBeCloseTo(Math.exp(100 * D.wheelZoomSensitivity), 12);
    expect(zoomIn.factor).toBeGreaterThan(1);
    expect(zoomIn.anchorX).toBe(40);
  });

  it('also zooms over the time axis', () => {
    const m = createGestureMachine();
    const out = onlyZoom(m.handle(wheel({ dy: -50, x: 180, zone: 'time-axis' })));
    expect(out.factor).toBeCloseTo(Math.exp(50 * D.wheelZoomSensitivity), 12);
    expect(out.anchorX).toBe(180);
  });

  it('converts line and page deltas to pixels first', () => {
    const m = createGestureMachine();
    const lines = onlyZoom(m.handle(wheel({ dy: 3, unit: 'line' })));
    expect(lines.factor).toBeCloseTo(Math.exp(-3 * D.wheelLineHeightPx * D.wheelZoomSensitivity), 12);
    const pages = onlyZoom(m.handle(wheel({ dy: 1, unit: 'page' })));
    expect(pages.factor).toBeCloseTo(Math.exp(-1 * D.wheelPagePx * D.wheelZoomSensitivity), 12);
  });

  it('ctrl multiplies the sensitivity by ctrlWheelBoost (trackpad pinch)', () => {
    const m = createGestureMachine();
    const out = onlyZoom(m.handle(wheel({ dy: 10, ctrl: true })));
    expect(out.factor).toBeCloseTo(Math.exp(-10 * D.wheelZoomSensitivity * D.ctrlWheelBoost), 12);
  });

  it('shift makes it a horizontal scroll: pan = -dy px (down and right move toward newer bars)', () => {
    const m = createGestureMachine();
    expect(m.handle(wheel({ dy: 120, shift: true }))).toEqual([pan(-120)]);
    expect(m.handle(wheel({ dy: -120, shift: true }))).toEqual([pan(120)]);
    expect(m.handle(wheel({ dy: 1, shift: true, unit: 'page' }))).toEqual([pan(-800)]);
  });

  it('a mostly horizontal wheel pans by -dx, even without shift, with line units converted', () => {
    const m = createGestureMachine();
    expect(m.handle(wheel({ dx: 80, dy: 20 }))).toEqual([pan(-80)]);
    expect(m.handle(wheel({ dx: -60, dy: 10 }))).toEqual([pan(60)]);
    expect(m.handle(wheel({ dx: 50, dy: 10, shift: true }))).toEqual([pan(-50)]);
    expect(m.handle(wheel({ dx: 2, unit: 'line' }))).toEqual([pan(-2 * D.wheelLineHeightPx)]);
    // |dx| == |dy| without shift is not horizontal: it zooms.
    expect(m.handle(wheel({ dx: 10, dy: 10 }))[0]?.type).toBe('zoom');
  });

  it('dy = 0 returns [], and the price axis ignores the wheel', () => {
    const m = createGestureMachine();
    expect(m.handle(wheel({ dy: 0 }))).toEqual([]);
    expect(m.handle(wheel({ dy: 100, zone: 'price-axis' }))).toEqual([]);
    expect(m.handle(wheel({ dx: 100, dy: 0, zone: 'price-axis' }))).toEqual([]);
  });

  it('never emits a zoom factor of 0 or Infinity for an absurd delta', () => {
    const m = createGestureMachine();
    expect(m.handle(wheel({ dy: 1e9 }))).toEqual([]);
    expect(m.handle(wheel({ dy: -1e9 }))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Touch: one finger
// ---------------------------------------------------------------------------------------------

describe('touch: one finger', () => {
  it('crossing the threshold starts a pan that carries the whole displacement, with no crosshair', () => {
    const m = createGestureMachine();
    expect(m.handle(down(0, 200, 100, T1))).toEqual([]);
    expect(m.handle(move(10, 203, 100, T1))).toEqual([]);
    expect(m.handle(move(20, 204, 100, T1))).toEqual([]); // exactly at the threshold
    expect(m.handle(move(30, 210, 100, T1))).toEqual([pan(10)]);
    expect(m.handle(move(40, 215, 130, T1))).toEqual([pan(5)]);
    expect(m.handle(up(50, 215, 130, T1))).toEqual([]);
  });

  it('long press: the first tick at longPressMs returns a crosshair at the finger and starts tracking', () => {
    const m = createGestureMachine();
    m.handle(down(1000, 100, 100, T1));
    expect(m.handle(move(1100, 102, 101, T1))).toEqual([]);
    expect(m.handle(tick(1000 + D.longPressMs - 1))).toEqual([]);
    expect(m.handle(tick(1000 + D.longPressMs))).toEqual([crosshair(102, 101)]);
    expect(m.handle(tick(1000 + D.longPressMs + 16))).toEqual([]); // fires once
  });

  it('long press is also detected by a move that stays within the threshold', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100, T1));
    expect(m.handle(move(D.longPressMs - 1, 101, 100, T1))).toEqual([]);
    expect(m.handle(move(D.longPressMs, 102, 100, T1))).toEqual([crosshair(102, 100)]);
  });

  it('tracking: moves return crosshair actions and never pan; pointerup ends it without hiding the crosshair', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100, T1));
    expect(m.handle(tick(D.longPressMs))).toEqual([crosshair(100, 100)]);
    expect(m.handle(move(410, 180, 100, T1))).toEqual([crosshair(180, 100)]);
    expect(m.handle(move(420, 260, 90, T1))).toEqual([crosshair(260, 90)]);
    expect(m.handle(up(430, 260, 90, T1))).toEqual([]);
    expect(m.handle(move(440, 270, 90, T1))).toEqual([]); // the finger is gone
  });

  it('a finger that moved past the threshold before the long press time pans instead', () => {
    const early = createGestureMachine();
    early.handle(down(0, 100, 100, T1));
    expect(early.handle(move(100, 120, 100, T1))).toEqual([pan(20)]);
    expect(early.handle(tick(D.longPressMs + 100))).toEqual([]);

    // Even a late move wins over the long press when it leaves the threshold.
    const late = createGestureMachine();
    late.handle(down(0, 100, 100, T1));
    expect(late.handle(move(500, 130, 100, T1))).toEqual([pan(30)]);
  });

  it('tap: a quick release with little movement shows the crosshair at the tap point', () => {
    const quick = createGestureMachine();
    quick.handle(down(0, 80, 60, T1));
    expect(quick.handle(up(120, 80, 60, T1))).toEqual([crosshair(80, 60)]);

    const atLimit = createGestureMachine();
    atLimit.handle(down(0, 80, 60, T1));
    expect(atLimit.handle(up(D.tapMaxMs, 82, 61, T1))).toEqual([crosshair(82, 61)]);
  });

  it('a slow release without moving (neither tap, drag nor long press) returns []', () => {
    const m = createGestureMachine();
    m.handle(down(0, 80, 60, T1));
    expect(m.handle(up(D.tapMaxMs + 1, 80, 60, T1))).toEqual([]);
    m.handle(down(1000, 80, 60, T1));
    expect(m.handle(up(1300, 80, 60, T1))).toEqual([]);
  });

  it('a release that moved more than tapMaxMovePx is not a tap', () => {
    const config: GestureConfigOverrides = { dragThresholdPx: 20, tapMaxMovePx: 5 };

    const tooFar = createGestureMachine(config);
    tooFar.handle(down(0, 100, 100, T1));
    expect(tooFar.handle(move(10, 110, 100, T1))).toEqual([]); // 10 px: still not a drag
    expect(tooFar.handle(up(50, 110, 100, T1))).toEqual([]);

    const exactly = createGestureMachine(config);
    exactly.handle(down(0, 100, 100, T1));
    exactly.handle(move(10, 105, 100, T1));
    expect(exactly.handle(up(50, 105, 100, T1))).toEqual([crosshair(105, 100)]);
  });
});

// ---------------------------------------------------------------------------------------------
// Touch: two fingers
// ---------------------------------------------------------------------------------------------

describe('touch: pinch', () => {
  it('zooms by the distance ratio about the midpoint, then pans by the midpoint shift', () => {
    const m = createGestureMachine();
    expect(m.handle(down(0, 100, 100, T1))).toEqual([]);
    expect(m.handle(down(5, 200, 100, T2))).toEqual([]);
    // Second finger 20 px right: distance 100 -> 120, midpoint 150 -> 160.
    expect(m.handle(move(10, 220, 100, T2))).toEqual([zoom(1.2, 160), pan(10)]);
    // First finger 20 px left: distance 120 -> 140, midpoint 160 -> 150.
    expect(m.handle(move(20, 80, 100, T1))).toEqual([zoom(140 / 120, 150), pan(-10)]);
  });

  it('emits the zoom only when the factor differs from 1 and the pan only when it is nonzero', () => {
    // The first finger moves straight down: the distance changes, the midpoint x does not.
    const zoomOnly = createGestureMachine();
    startPinch(zoomOnly);
    const z = onlyZoom(zoomOnly.handle(move(10, 100, 160, T1)));
    expect(z.factor).toBeCloseTo(Math.sqrt(100 * 100 + 60 * 60) / 100, 12);
    expect(z.anchorX).toBe(150);

    // The first finger swings on a circle around the second: the distance stays 100, the midpoint moves.
    const panOnly = createGestureMachine();
    startPinch(panOnly);
    expect(panOnly.handle(move(10, 120, 40, T1))).toEqual([pan(10)]);
  });

  it('ignores a factor within 1e-9 of 1 but not one just beyond it', () => {
    const m = createGestureMachine();
    m.handle(down(0, 0, 100, T1));
    m.handle(down(5, 1000, 100, T2));
    // Distance 1000 -> 1000.0000001: factor 1 + 1e-10, below the epsilon. Only the midpoint pans.
    const tiny = m.handle(move(10, 1000.0000001, 100, T2));
    expect(tiny.map((a) => a.type)).toEqual(['pan']);
    // Distance +1e-5: factor 1 + 1e-8, above the epsilon.
    const bigger = m.handle(move(20, 1000.0000101, 100, T2));
    expect(bigger.map((a) => a.type)).toEqual(['zoom', 'pan']);
  });

  it('cancels the one-finger gesture: the first finger stops panning on its own', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100, T1));
    expect(m.handle(move(10, 120, 100, T1))).toEqual([pan(20)]);
    expect(m.handle(down(15, 200, 100, T2))).toEqual([]);
    // Distance 80 -> 75, midpoint 160 -> 162.5. No single-finger pan(5).
    expect(m.handle(move(20, 125, 100, T1))).toEqual([zoom(75 / 80, 162.5), pan(2.5)]);
  });

  it('ignores a third pointer entirely', () => {
    const m = createGestureMachine();
    startPinch(m);
    expect(m.handle(down(10, 300, 100, T3))).toEqual([]);
    expect(m.handle(move(15, 330, 100, T3))).toEqual([]);
    expect(m.handle(up(20, 330, 100, T3))).toEqual([]);
    // The pinch carries on as if nothing happened.
    expect(m.handle(move(25, 220, 100, T2))).toEqual([zoom(1.2, 160), pan(10)]);
  });

  it('pinch, lift one finger, continue: the remaining finger drags from where it is, with no jump and no tap', () => {
    const m = createGestureMachine(NO_INERTIA);
    startPinch(m);
    m.handle(move(10, 220, 100, T2));
    expect(m.handle(up(20, 220, 100, T2))).toEqual([]); // no actions, in particular no tap crosshair
    // The first finger is still at (100,100); the drag threshold applies again.
    expect(m.handle(move(30, 102, 100, T1))).toEqual([]);
    expect(m.handle(move(40, 110, 100, T1))).toEqual([pan(10)]);
    expect(m.handle(move(50, 115, 100, T1))).toEqual([pan(5)]);
    expect(m.handle(up(60, 115, 100, T1))).toEqual([]);
  });

  it('either finger can be the one that lifts', () => {
    const m = createGestureMachine(NO_INERTIA);
    startPinch(m);
    m.handle(move(10, 220, 100, T2));
    expect(m.handle(up(20, 100, 100, T1))).toEqual([]);
    expect(m.handle(move(30, 222, 100, T2))).toEqual([]);
    expect(m.handle(move(40, 230, 100, T2))).toEqual([pan(10)]);
  });

  it('after a pinch the remaining finger neither taps nor long-presses', () => {
    const quickLift = createGestureMachine();
    startPinch(quickLift);
    quickLift.handle(up(20, 200, 100, T2));
    expect(quickLift.handle(up(50, 100, 100, T1))).toEqual([]);

    const hold = createGestureMachine();
    startPinch(hold);
    hold.handle(up(20, 200, 100, T2));
    expect(hold.handle(tick(20 + D.longPressMs + 100))).toEqual([]);
  });

  it('a pinch never starts inertia', () => {
    const m = createGestureMachine();
    startPinch(m);
    m.handle(move(10, 300, 100, T2));
    m.handle(move(20, 400, 100, T2));
    m.handle(up(25, 400, 100, T2));
    m.handle(up(30, 100, 100, T1));
    expect(m.animating).toBe(false);
    expect(m.handle(tick(60))).toEqual([]);
  });

  it('two fingers at the same point never produce a zoom factor of 0 or Infinity', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100, T1));
    m.handle(down(5, 100, 100, T2));
    expect(m.handle(move(10, 110, 100, T2))).toEqual([pan(5)]); // previous distance 0: no ratio
    expect(m.handle(move(20, 100, 100, T2))).toEqual([pan(-5)]); // distance back to 0: no zoom to 0
  });
});

// ---------------------------------------------------------------------------------------------
// Inertia
// ---------------------------------------------------------------------------------------------

describe('inertia', () => {
  it('a fast release starts it; ticks return pan = v * dt and the velocity decays', () => {
    const m = createGestureMachine();
    expect(m.animating).toBe(false);
    flingRight(m);
    expect(m.animating).toBe(true);
    expect(onlyPan(m.handle(tick(56)))).toBeCloseTo(2.5 * 16, 9);
    expect(onlyPan(m.handle(tick(72)))).toBeCloseTo(2.5 * Math.exp(-16 / D.inertia.frictionMs) * 16, 9);
  });

  it('decays monotonically and stops by itself', () => {
    const m = createGestureMachine();
    flingRight(m);
    let t = 40;
    const pans: number[] = [];
    for (let i = 0; i < 1000 && m.animating; i++) {
      t += 16;
      pans.push(onlyPan(m.handle(tick(t))));
    }
    expect(m.animating).toBe(false);
    expect(pans.length).toBeGreaterThan(10);
    expect(pans.every((p) => p > 0)).toBe(true);
    for (let i = 1; i < pans.length; i++) expect(pans[i]!).toBeLessThan(pans[i - 1]!);
    expect(m.handle(tick(t + 16))).toEqual([]);
  });

  it('emits the pan on the tick that drops |v| below the minimum, then nothing more', () => {
    const m = createGestureMachine({ inertia: { frictionMs: 100, minVelocityPxPerMs: 0.5 } });
    flingRight(m); // v = 2.5
    expect(onlyPan(m.handle(tick(140)))).toBeCloseTo(250, 9); // dt 100, v becomes 0.92
    expect(m.animating).toBe(true);
    expect(onlyPan(m.handle(tick(240)))).toBeCloseTo(2.5 * Math.exp(-1) * 100, 9); // v becomes 0.34 < 0.5
    expect(m.animating).toBe(false);
    expect(m.handle(tick(340))).toEqual([]);
  });

  it('measures the release velocity over the trailing sample window only', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100));
    m.handle(move(10, 110, 100));
    m.handle(move(20, 200, 100)); // a fast burst, long before the release
    m.handle(move(300, 201, 100));
    m.handle(move(310, 202, 100));
    m.handle(up(320, 202, 100));
    expect(m.animating).toBe(true);
    expect(onlyPan(m.handle(tick(336)))).toBeCloseTo(0.1 * 16, 9); // (202-201)/(310-300), not the burst
  });

  it('the window boundary is inclusive: a sample exactly sampleWindowMs before release counts', () => {
    const inside = createGestureMachine();
    flingRight(inside, {}, 30 + D.inertia.sampleWindowMs - 20); // release at 110: oldest sample (t=10) is 100 ms old
    expect(onlyPan(inside.handle(tick(126)))).toBeCloseTo(2.5 * 16, 9);

    const outside = createGestureMachine();
    flingRight(outside, {}, 111); // the t=10 sample is 101 ms old and drops out: (160-130)/(30-20) = 3
    expect(onlyPan(outside.handle(tick(127)))).toBeCloseTo(3 * 16, 9);
  });

  it('slow releases start no inertia', () => {
    // Below minVelocityPxPerMs: 0.2 px over 20 ms is 0.01 px/ms.
    const slow = createGestureMachine();
    slow.handle(down(0, 100, 100));
    slow.handle(move(10, 105, 100));
    slow.handle(move(20, 105.1, 100));
    slow.handle(move(30, 105.2, 100));
    slow.handle(up(40, 105.2, 100));
    expect(slow.animating).toBe(false);

    // A fast drag, then a pause longer than the window before release.
    const paused = createGestureMachine();
    flingRight(paused, {}, 200);
    expect(paused.animating).toBe(false);

    // One pan sample is not enough.
    const single = createGestureMachine();
    single.handle(down(0, 100, 100));
    single.handle(move(10, 110, 100));
    single.handle(up(15, 110, 100));
    expect(single.animating).toBe(false);

    // Two samples with the same timestamp have no elapsed time: no division by zero.
    const sameTime = createGestureMachine();
    sameTime.handle(down(0, 100, 100));
    sameTime.handle(move(10, 110, 100));
    sameTime.handle(move(10, 140, 100));
    sameTime.handle(up(12, 140, 100));
    expect(sameTime.animating).toBe(false);
  });

  it('a release at exactly minVelocityPxPerMs starts it', () => {
    const m = createGestureMachine({ inertia: { minVelocityPxPerMs: 0.25 } });
    m.handle(down(0, 100, 100));
    m.handle(move(10, 110, 100));
    m.handle(move(20, 112.5, 100)); // 2.5 px over 10 ms = 0.25 px/ms
    m.handle(up(25, 112.5, 100));
    expect(m.animating).toBe(true);
  });

  it('clamps the release speed to maxVelocityPxPerMs, in both directions', () => {
    const right = createGestureMachine();
    right.handle(down(0, 100, 100));
    right.handle(move(10, 110, 100));
    right.handle(move(20, 310, 100)); // 20 px/ms
    right.handle(up(25, 310, 100));
    expect(right.handle(tick(41))).toEqual([pan(D.inertia.maxVelocityPxPerMs * 16)]);

    const left = createGestureMachine();
    left.handle(down(0, 500, 100));
    left.handle(move(10, 490, 100));
    left.handle(move(20, 290, 100)); // -20 px/ms
    left.handle(up(25, 290, 100));
    expect(left.handle(tick(41))).toEqual([pan(-D.inertia.maxVelocityPxPerMs * 16)]);
  });

  it('works for a one-finger touch pan, with a negative velocity for a leftward fling', () => {
    const m = createGestureMachine();
    m.handle(down(0, 300, 100, T1));
    m.handle(move(10, 290, 100, T1));
    m.handle(move(20, 270, 100, T1));
    m.handle(move(30, 240, 100, T1));
    expect(m.handle(up(40, 240, 100, T1))).toEqual([]);
    expect(m.animating).toBe(true);
    expect(m.handle(tick(56))).toEqual([pan(-40)]);
  });

  it('is off when config.inertia.enabled is false', () => {
    const m = createGestureMachine(NO_INERTIA);
    flingRight(m);
    expect(m.animating).toBe(false);
    expect(m.handle(tick(56))).toEqual([]);
  });

  it('only advances on events with a larger t, and any such event type drives it', () => {
    const m = createGestureMachine();
    flingRight(m);
    expect(m.handle(tick(40))).toEqual([]);
    expect(m.handle(tick(30))).toEqual([]);
    // A hover move with a later t advances it too; the inertia pan comes first.
    expect(m.handle(move(56, 400, 100))).toEqual([pan(40), crosshair(400, 100)]);
  });

  it('is stopped at once by a pointerdown, a wheel, a key or a pointercancel', () => {
    const stoppers: Array<[string, InputEvent]> = [
      ['pointerdown', down(45, 100, 100)],
      ['wheel', wheel({ dy: 0, t: 45 })],
      ['key', key('x', { t: 45 })],
      ['pointercancel', cancel(45, 99)],
    ];
    for (const [name, event] of stoppers) {
      const m = createGestureMachine();
      flingRight(m);
      expect(m.animating, `${name}: running before`).toBe(true);
      m.handle(event);
      expect(m.animating, `${name}: stopped after`).toBe(false);
      expect(m.handle(tick(56)), `${name}: no more pans`).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------------------------

describe('keyboard', () => {
  it('arrows pan by bars (right = newer bars); shift uses panBarsShift', () => {
    const m = createGestureMachine();
    expect(m.handle(key('ArrowLeft'))).toEqual([{ type: 'pan-bars', bars: -D.keyboard.panBars }]);
    expect(m.handle(key('ArrowRight'))).toEqual([{ type: 'pan-bars', bars: D.keyboard.panBars }]);
    expect(m.handle(key('ArrowLeft', { shift: true }))).toEqual([{ type: 'pan-bars', bars: -D.keyboard.panBarsShift }]);
    expect(m.handle(key('ArrowRight', { shift: true }))).toEqual([{ type: 'pan-bars', bars: D.keyboard.panBarsShift }]);
  });

  it('+ and = zoom in, - and _ zoom out, about the plot centre', () => {
    const m = createGestureMachine();
    const zoomIn = zoom(D.keyboard.zoomStep, null);
    const zoomOut = zoom(1 / D.keyboard.zoomStep, null);
    expect(m.handle(key('+'))).toEqual([zoomIn]);
    expect(m.handle(key('='))).toEqual([zoomIn]);
    expect(m.handle(key('-'))).toEqual([zoomOut]);
    expect(m.handle(key('_'))).toEqual([zoomOut]);
  });

  it('Home, End and Escape', () => {
    const m = createGestureMachine();
    expect(m.handle(key('Home'))).toEqual([{ type: 'scroll-to-start' }]);
    expect(m.handle(key('End'))).toEqual([{ type: 'scroll-to-latest' }]);
    expect(m.handle(key('Escape'))).toEqual([HIDE]);
  });

  it('other keys return [], and every key is ignored while ctrl is held', () => {
    const m = createGestureMachine();
    expect(m.handle(key('a'))).toEqual([]);
    expect(m.handle(key('Enter'))).toEqual([]);
    expect(m.handle(key(' '))).toEqual([]);
    for (const k of ['ArrowLeft', 'ArrowRight', '+', '-', 'Home', 'End', 'Escape']) {
      expect(m.handle(key(k, { ctrl: true })), `ctrl+${k}`).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Robustness
// ---------------------------------------------------------------------------------------------

describe('robustness', () => {
  it('pointercancel clears a mouse drag and starts no inertia', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100));
    m.handle(move(10, 110, 100));
    m.handle(move(20, 130, 100));
    m.handle(move(30, 160, 100));
    expect(m.handle(cancel(35))).toEqual([]);
    expect(m.animating).toBe(false);
    expect(m.handle(move(40, 200, 100))).toEqual([crosshair(200, 100)]); // a plain hover: the drag is gone
    expect(m.handle(up(45, 200, 100))).toEqual([]);
  });

  it('pointercancel clears long-press tracking', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100, T1));
    expect(m.handle(tick(D.longPressMs))).toEqual([crosshair(100, 100)]);
    expect(m.handle(cancel(410, T1.id))).toEqual([]);
    expect(m.handle(move(420, 150, 100, T1))).toEqual([]);
  });

  it('pointercancel clears a pinch; a new touch then starts cleanly', () => {
    const m = createGestureMachine();
    startPinch(m);
    expect(m.handle(cancel(10, T2.id))).toEqual([]);
    expect(m.handle(move(15, 150, 100, T1))).toEqual([]);
    expect(m.handle(up(18, 150, 100, T1))).toEqual([]);
    expect(m.animating).toBe(false);
    m.handle(down(20, 300, 100, T3));
    expect(m.handle(move(30, 320, 100, T3))).toEqual([pan(20)]);
  });

  it('an unknown pointer id: cancel, touch move and touch up all return []', () => {
    const m = createGestureMachine();
    expect(m.handle(cancel(0, 99))).toEqual([]);
    expect(m.handle(move(1, 10, 10, { id: 99, kind: 'touch' }))).toEqual([]);
    expect(m.handle(up(2, 10, 10, { id: 99, kind: 'touch' }))).toEqual([]);
    expect(m.handle(up(3, 10, 10, { id: 99, kind: 'mouse' }))).toEqual([]);
    // A known finger is unaffected by someone else's id.
    m.handle(down(10, 100, 100, T1));
    expect(m.handle(move(20, 120, 100, { id: 99, kind: 'touch' }))).toEqual([]);
    expect(m.handle(move(30, 120, 100, T1))).toEqual([pan(20)]);
  });

  it('ignores events with non-finite numbers and keeps its state', () => {
    const m = createGestureMachine();
    m.handle(down(0, 100, 100));
    expect(m.handle(move(10, 110, 100))).toEqual([pan(10), crosshair(110, 100)]);
    expect(m.handle(move(20, Number.NaN, 100))).toEqual([]);
    expect(m.handle(move(Number.POSITIVE_INFINITY, 120, 100))).toEqual([]);
    expect(m.handle(up(25, 120, Number.NEGATIVE_INFINITY))).toEqual([]);
    expect(m.handle(down(26, Number.NaN, 100))).toEqual([]);
    expect(m.handle(wheel({ dy: Number.NaN }))).toEqual([]);
    expect(m.handle(wheel({ x: Number.POSITIVE_INFINITY, dy: 100 }))).toEqual([]);
    expect(m.handle(tick(Number.NaN))).toEqual([]);
    expect(m.handle(key('Home', { t: Number.NaN }))).toEqual([]);
    expect(m.handle(dblclick('price-axis', Number.NaN))).toEqual([]);
    expect(m.handle(cancel(Number.NaN))).toEqual([]);
    expect(m.handle(leave(Number.NaN))).toEqual([]);
    // The drag was not disturbed by any of it.
    expect(m.handle(move(30, 125, 100))).toEqual([pan(15), crosshair(125, 100)]);
  });

  it('reset clears presses, touch gestures and inertia', () => {
    const m = createGestureMachine();
    flingRight(m);
    expect(m.animating).toBe(true);
    m.reset();
    expect(m.animating).toBe(false);
    expect(m.handle(tick(56))).toEqual([]);

    m.handle(down(100, 100, 100));
    m.handle(move(110, 120, 100));
    m.reset();
    expect(m.handle(move(120, 140, 100))).toEqual([crosshair(140, 100)]); // the drag is gone

    m.handle(down(200, 100, 100, T1));
    expect(m.handle(tick(200 + D.longPressMs))).toEqual([crosshair(100, 100)]);
    m.reset();
    expect(m.handle(move(700, 120, 100, T1))).toEqual([]); // tracking is gone

    startPinch(m);
    m.reset();
    expect(m.handle(move(800, 220, 100, T2))).toEqual([]); // the pinch is gone
  });

  it('mouse and touch pointers do not interfere with each other', () => {
    const m = createGestureMachine(NO_INERTIA);
    const mouse: PointerOpts = { id: 1 };
    m.handle(down(0, 50, 50, mouse));
    m.handle(down(1, 300, 100, T1));
    expect(m.handle(move(10, 310, 100, T1))).toEqual([pan(10)]); // the touch pans
    expect(m.handle(move(11, 60, 50, mouse))).toEqual([pan(10), crosshair(60, 50)]); // the mouse pans on its own
    expect(m.handle(move(20, 320, 100, T1))).toEqual([pan(10)]);
    expect(m.handle(up(21, 60, 50, mouse))).toEqual([]); // the mouse release leaves the touch drag alone
    expect(m.handle(move(30, 330, 100, T1))).toEqual([pan(10)]);
    expect(m.handle(move(31, 200, 50, mouse))).toEqual([crosshair(200, 50)]); // the mouse hovers again
    expect(m.handle(up(40, 330, 100, T1))).toEqual([]);
  });

  it('deep-merges inertia and keyboard overrides onto the defaults, and ignores undefined overrides', () => {
    const keyboard = createGestureMachine({ keyboard: { panBars: 3 } });
    expect(keyboard.handle(key('ArrowLeft'))).toEqual([{ type: 'pan-bars', bars: -3 }]);
    expect(keyboard.handle(key('ArrowLeft', { shift: true }))).toEqual([
      { type: 'pan-bars', bars: -D.keyboard.panBarsShift },
    ]);
    expect(keyboard.handle(key('+'))).toEqual([zoom(D.keyboard.zoomStep, null)]);

    // Only the minimum speed is overridden: 2.5 px/ms is still below 3, and the rest stays default.
    const inertia = createGestureMachine({ inertia: { minVelocityPxPerMs: 3 } });
    flingRight(inertia);
    expect(inertia.animating).toBe(false);

    const wide = createGestureMachine({ dragThresholdPx: 20 });
    wide.handle(down(0, 100, 100));
    expect(wide.handle(move(10, 115, 100))).toEqual([crosshair(115, 100)]);

    const undefinedOverrides = createGestureMachine({ dragThresholdPx: undefined, inertia: { enabled: undefined } });
    flingRight(undefinedOverrides);
    expect(undefinedOverrides.animating).toBe(true);
  });

  it('is deterministic: the same events give the same actions, also after reset()', () => {
    const script: InputEvent[] = [
      move(0, 50, 40),
      move(5, 300, 40, { zone: 'price-axis' }),
      down(10, 100, 100),
      move(20, 110, 100),
      move(30, 140, 100),
      move(40, 190, 120),
      up(50, 190, 120),
      tick(66),
      tick(82),
      wheel({ dy: 120, x: 200, t: 90 }),
      wheel({ dx: 40, dy: 5, t: 95 }),
      down(100, 10, 10, T1),
      down(105, 110, 10, T2),
      move(110, 130, 10, T2),
      move(120, 40, 60, T1),
      up(130, 130, 10, T2),
      move(140, 60, 60, T1),
      move(150, 90, 60, T1),
      up(160, 90, 60, T1),
      tick(176),
      tick(192),
      down(200, 20, 20, T3),
      tick(700),
      move(710, 60, 20, T3),
      up(720, 60, 20, T3),
      key('ArrowRight', { shift: true, t: 730 }),
      key('+', { t: 731 }),
      dblclick('price-axis', 740),
      leave(750),
    ];
    const run = (m: GestureMachine): GestureAction[][] => script.map((e) => m.handle(e));

    const first = run(createGestureMachine());
    // The script is not trivial: it exercises every kind of action, including inertia ticks (v = 4 px/ms, dt = 16).
    const kinds = new Set(first.flat().map((a) => a.type));
    for (const kind of ['pan', 'zoom', 'crosshair', 'crosshair-hide', 'pan-bars', 'price-scale-reset']) {
      expect(kinds.has(kind as GestureAction['type']), kind).toBe(true);
    }
    expect(first[7]).toEqual([pan(64)]);
    expect(run(createGestureMachine())).toEqual(first);

    const reused = createGestureMachine();
    run(reused);
    reused.reset();
    expect(run(reused)).toEqual(first);
  });

  it('never throws and never emits a non-finite or non-positive number, whatever it is fed', () => {
    const numbers: unknown[] = [0, 1, -1, 3, 4, 5, 12, 100, -100, 250.5, 1e9, -1e9, Number.NaN, Number.POSITIVE_INFINITY, undefined, null, '7'];
    const kinds: unknown[] = ['mouse', 'touch', 'pen', 'bogus', undefined];
    const zones: unknown[] = ['plot', 'price-axis', 'time-axis', 'bogus', undefined];
    const types = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave', 'wheel', 'dblclick', 'key', 'tick', 'bogus'];
    const keys: unknown[] = ['ArrowLeft', 'ArrowRight', '+', '-', 'Home', 'End', 'Escape', 'a', 42, undefined];
    const ids = [1, 2, 3, 11, 12, 13];

    for (const seed of [1, 2, 3, 4, 5]) {
      let state = seed * 7919;
      const rand = (): number => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return state / 4294967296;
      };
      const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
      // Mostly sane values so that gestures really start, with the odd bad one mixed in.
      const num = (): unknown => (rand() < 0.1 ? pick(numbers) : Math.round(rand() * 400 - 100));

      const m = createGestureMachine();
      let t = 0;
      const garbage: unknown[] = [null, undefined, 42, 'tick', {}, { type: 'nope', t: 1 }, []];
      expect(() => {
        for (let i = 0; i < 3000; i++) {
          t += Math.floor(rand() * 60) - (rand() < 0.05 ? 100 : 0);
          const event: unknown =
            rand() < 0.01
              ? pick(garbage)
              : {
                  type: pick(types),
                  id: rand() < 0.95 ? pick(ids) : num(),
                  kind: pick(kinds),
                  x: num(),
                  y: num(),
                  dx: num(),
                  dy: num(),
                  t: rand() < 0.97 ? t : num(),
                  zone: pick(zones),
                  button: rand() < 0.8 ? 0 : num(),
                  unit: pick(['pixel', 'line', 'page', 'bogus']),
                  ctrl: rand() < 0.2,
                  shift: rand() < 0.2,
                  key: pick(keys),
                };
          const actions = m.handle(event as InputEvent);
          for (const action of actions) {
            for (const value of Object.values(action)) {
              if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true);
            }
            if (action.type === 'zoom') expect(action.factor).toBeGreaterThan(0);
          }
        }
      }).not.toThrow();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Module surface and layer rules
// ---------------------------------------------------------------------------------------------

describe('module surface', () => {
  it('index.ts re-exports the machine factory and the default config', () => {
    expect(inputModule.createGestureMachine).toBe(createGestureMachine);
    expect(inputModule.DEFAULT_GESTURE_CONFIG).toBe(D);
  });

  it('gesture.ts and index.ts obey the portable-core layer rules', () => {
    const coreRoot = fileURLToPath(new URL('../../../src/core', import.meta.url));
    for (const name of ['gesture.ts', 'index.ts']) {
      const file = join(coreRoot, 'input', name);
      expect(scanSource(file, readFileSync(file, 'utf8'), coreRoot), name).toEqual([]);
    }
  });
});
