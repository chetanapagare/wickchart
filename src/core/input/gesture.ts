// Gesture state machine: turns normalised pointer, wheel and key events into chart actions.
//
// Pure and deterministic. The only clock is the `t` (ms) carried by each event: no timers, no
// Date, no randomness, so the same event sequence always gives the same actions. Portable core.
//
// File layout:
//   1. configuration           4. touch: one finger, long press, tap, pinch
//   2. state                   5. inertia
//   3. mouse and pen           6. wheel, keyboard, double click, dispatch

import type { GestureAction, GestureConfig, GestureMachine, InputEvent } from './types';
import { DEFAULT_GESTURE_CONFIG } from './types';

type PointerDownInput = Extract<InputEvent, { type: 'pointerdown' }>;
type PointerMoveInput = Extract<InputEvent, { type: 'pointermove' }>;
type PointerUpInput = Extract<InputEvent, { type: 'pointerup' }>;
type PointerCancelInput = Extract<InputEvent, { type: 'pointercancel' }>;
type WheelInput = Extract<InputEvent, { type: 'wheel' }>;
type DoubleClickInput = Extract<InputEvent, { type: 'dblclick' }>;
type KeyInput = Extract<InputEvent, { type: 'key' }>;
type TickInput = Extract<InputEvent, { type: 'tick' }>;

/** A pinch zoom factor closer to 1 than this counts as "no zoom". */
const ZOOM_EPSILON = 1e-9;

// ---------------------------------------------------------------------------------------------
// 1. Configuration
// ---------------------------------------------------------------------------------------------

/** What `createGestureMachine` accepts: any top-level option, and any part of `inertia` and `keyboard`. */
export type GestureConfigOverrides = Partial<Omit<GestureConfig, 'inertia' | 'keyboard'>> & {
  inertia?: Partial<GestureConfig['inertia']>;
  keyboard?: Partial<GestureConfig['keyboard']>;
};

/** Every field is spelled out, so a new option cannot be silently dropped and an `undefined` falls back to the default. */
function mergeConfig(overrides: GestureConfigOverrides | undefined): GestureConfig {
  const d = DEFAULT_GESTURE_CONFIG;
  const o = overrides ?? {};
  return {
    dragThresholdPx: o.dragThresholdPx ?? d.dragThresholdPx,
    longPressMs: o.longPressMs ?? d.longPressMs,
    tapMaxMs: o.tapMaxMs ?? d.tapMaxMs,
    tapMaxMovePx: o.tapMaxMovePx ?? d.tapMaxMovePx,
    wheelZoomSensitivity: o.wheelZoomSensitivity ?? d.wheelZoomSensitivity,
    ctrlWheelBoost: o.ctrlWheelBoost ?? d.ctrlWheelBoost,
    wheelLineHeightPx: o.wheelLineHeightPx ?? d.wheelLineHeightPx,
    wheelPagePx: o.wheelPagePx ?? d.wheelPagePx,
    inertia: {
      enabled: o.inertia?.enabled ?? d.inertia.enabled,
      frictionMs: o.inertia?.frictionMs ?? d.inertia.frictionMs,
      minVelocityPxPerMs: o.inertia?.minVelocityPxPerMs ?? d.inertia.minVelocityPxPerMs,
      maxVelocityPxPerMs: o.inertia?.maxVelocityPxPerMs ?? d.inertia.maxVelocityPxPerMs,
      sampleWindowMs: o.inertia?.sampleWindowMs ?? d.inertia.sampleWindowMs,
    },
    keyboard: {
      panBars: o.keyboard?.panBars ?? d.keyboard.panBars,
      panBarsShift: o.keyboard?.panBarsShift ?? d.keyboard.panBarsShift,
      zoomStep: o.keyboard?.zoomStep ?? d.keyboard.zoomStep,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 2. State
// ---------------------------------------------------------------------------------------------

/** One horizontal pointer position taken while panning, used to estimate the release velocity. */
interface PanSample {
  t: number;
  x: number;
}

/**
 * A one-pointer press that may become a pan.
 * 'pending': the pointer has not yet moved further than dragThresholdPx from where it went down.
 * 'panning': it has; every move now pans.
 */
interface DragState {
  phase: 'pending' | 'panning';
  downX: number;
  downY: number;
  lastX: number;
  /** Pan moves from the trailing sampleWindowMs only. */
  samples: PanSample[];
}

/** The mouse or pen press (button 0). Hover needs no state. */
interface MouseState {
  phase: 'idle' | 'drag' | 'price-scale';
  id: number;
  drag: DragState;
  /** y of the previous move while dragging the price axis. */
  priceScaleLastY: number;
}

interface Finger {
  id: number;
  x: number;
  y: number;
}

/**
 * The touch gesture. At most two fingers are tracked; a third is ignored.
 * 'idle':     no finger down. first and second are null.
 * 'drag':     one finger. A press that may tap, long-press or pan (see drag.phase).
 * 'tracking': one finger, after a long press. Moves show the crosshair.
 * 'pinch':    two fingers.
 */
interface TouchState {
  phase: 'idle' | 'drag' | 'tracking' | 'pinch';
  first: Finger | null;
  second: Finger | null;
  drag: DragState;
  /** When the one-finger press began (or was re-baselined after a pinch). */
  downT: number;
  /** True when this one finger is the rest of a pinch: it can drag but never taps or long-presses. */
  resumed: boolean;
  /** Finger distance and midpoint x at the previous pinch step. */
  pinchDistance: number;
  pinchMidX: number;
}

/** Momentum after a pan was released. velocity is px/ms, signed (positive moves content right). */
interface InertiaState {
  velocity: number;
  lastT: number;
}

interface MachineState {
  mouse: MouseState;
  touch: TouchState;
  inertia: InertiaState | null;
}

function newDrag(x: number, y: number): DragState {
  return { phase: 'pending', downX: x, downY: y, lastX: x, samples: [] };
}

function newMouseState(): MouseState {
  return { phase: 'idle', id: 0, drag: newDrag(0, 0), priceScaleLastY: 0 };
}

function newTouchState(): TouchState {
  return {
    phase: 'idle',
    first: null,
    second: null,
    drag: newDrag(0, 0),
    downT: 0,
    resumed: false,
    pinchDistance: 0,
    pinchMidX: 0,
  };
}

function newMachineState(): MachineState {
  return { mouse: newMouseState(), touch: newTouchState(), inertia: null };
}

function resetMachineState(state: MachineState): void {
  state.mouse = newMouseState();
  state.touch = newTouchState();
  state.inertia = null;
}

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

/** Euclidean length. Plain sqrt (not Math.hypot) so every platform rounds the same way. */
function distance(dx: number, dy: number): number {
  return Math.sqrt(dx * dx + dy * dy);
}

function fingerDistance(a: Finger, b: Finger): number {
  return distance(a.x - b.x, a.y - b.y);
}

/**
 * Advances a one-pointer press by one move and returns the pan dx that move produces,
 * or null while the press is still inside the drag threshold.
 * The move that crosses the threshold pans by the whole displacement since the pointer went down,
 * so no pixels are lost; every later move pans by the delta since the previous move.
 */
function stepDrag(config: GestureConfig, drag: DragState, x: number, y: number, t: number): number | null {
  let dx: number;
  if (drag.phase === 'pending') {
    if (distance(x - drag.downX, y - drag.downY) <= config.dragThresholdPx) return null;
    drag.phase = 'panning';
    dx = x - drag.downX;
  } else {
    dx = x - drag.lastX;
  }
  drag.lastX = x;
  recordSample(drag.samples, t, x, config.inertia.sampleWindowMs);
  return dx;
}

/** Keeps only samples that can still fall inside a release window (assuming time moves forward). */
function recordSample(samples: PanSample[], t: number, x: number, windowMs: number): void {
  samples.push({ t, x });
  let stale = 0;
  while (stale < samples.length - 1 && t - samples[stale]!.t > windowMs) stale += 1;
  if (stale > 0) samples.splice(0, stale);
}

function crosshairAction(x: number, y: number): GestureAction {
  return { type: 'crosshair', x, y };
}

// ---------------------------------------------------------------------------------------------
// 3. Mouse and pen
// ---------------------------------------------------------------------------------------------

/** Pointer moving with no press: the crosshair follows it over the plot and hides elsewhere. */
function hoverAction(e: PointerMoveInput): GestureAction {
  return e.zone === 'plot' ? crosshairAction(e.x, e.y) : { type: 'crosshair-hide' };
}

function mouseDown(mouse: MouseState, e: PointerDownInput): void {
  if (e.button !== 0) return; // only the primary button does anything
  if (e.zone === 'plot') {
    mouse.phase = 'drag';
    mouse.id = e.id;
    mouse.drag = newDrag(e.x, e.y);
  } else if (e.zone === 'price-axis') {
    mouse.phase = 'price-scale';
    mouse.id = e.id;
    mouse.priceScaleLastY = e.y;
  }
  // A press on the time axis starts nothing.
}

function mouseMove(config: GestureConfig, mouse: MouseState, e: PointerMoveInput, out: GestureAction[]): void {
  if (mouse.phase === 'idle' || mouse.id !== e.id) {
    out.push(hoverAction(e));
    return;
  }
  if (mouse.phase === 'price-scale') {
    out.push({ type: 'price-scale-drag', dy: e.y - mouse.priceScaleLastY });
    mouse.priceScaleLastY = e.y;
    return;
  }
  const dx = stepDrag(config, mouse.drag, e.x, e.y, e.t);
  if (dx !== null) out.push({ type: 'pan', dx });
  out.push(crosshairAction(e.x, e.y));
}

function mouseUp(config: GestureConfig, state: MachineState, e: PointerUpInput): void {
  const mouse = state.mouse;
  if (mouse.phase === 'idle' || mouse.id !== e.id) return;
  if (mouse.phase === 'drag' && mouse.drag.phase === 'panning') {
    startInertia(config, state, mouse.drag.samples, e.t);
  }
  endMouse(mouse);
}

function endMouse(mouse: MouseState): void {
  mouse.phase = 'idle';
  mouse.drag = newDrag(0, 0);
}

// ---------------------------------------------------------------------------------------------
// 4. Touch
// ---------------------------------------------------------------------------------------------

function findFinger(touch: TouchState, id: number): Finger | null {
  if (touch.first !== null && touch.first.id === id) return touch.first;
  if (touch.second !== null && touch.second.id === id) return touch.second;
  return null;
}

function touchDown(touch: TouchState, e: PointerDownInput): void {
  if (touch.phase === 'pinch') return; // a third pointer is ignored
  const first = touch.first;
  if (first === null || first.id === e.id) {
    // The first finger. The same id again means the earlier pointerup was lost: start over.
    startOneFinger(touch, e);
    return;
  }
  startPinch(touch, first, e);
}

function startOneFinger(touch: TouchState, e: PointerDownInput): void {
  touch.phase = 'drag';
  touch.first = { id: e.id, x: e.x, y: e.y };
  touch.second = null;
  touch.drag = newDrag(e.x, e.y);
  touch.downT = e.t;
  touch.resumed = false;
}

/** A second finger cancels the one-finger gesture (pan, long press or tracking) and starts a pinch. */
function startPinch(touch: TouchState, first: Finger, e: PointerDownInput): void {
  const second: Finger = { id: e.id, x: e.x, y: e.y };
  touch.phase = 'pinch';
  touch.second = second;
  touch.drag = newDrag(first.x, first.y); // forget pan samples: a pinch never starts inertia
  touch.pinchDistance = fingerDistance(first, second);
  touch.pinchMidX = (first.x + second.x) / 2;
}

function touchMove(config: GestureConfig, touch: TouchState, e: PointerMoveInput, out: GestureAction[]): void {
  const finger = findFinger(touch, e.id);
  if (finger === null) return;
  finger.x = e.x;
  finger.y = e.y;

  if (touch.phase === 'drag') {
    const dx = stepDrag(config, touch.drag, e.x, e.y, e.t);
    if (dx !== null) out.push({ type: 'pan', dx }); // no crosshair while panning
    else startTrackingOnLongPress(config, touch, e.t, out);
  } else if (touch.phase === 'tracking') {
    out.push(crosshairAction(e.x, e.y));
  } else if (touch.phase === 'pinch') {
    stepPinch(touch, out);
  }
}

/**
 * Long press: a finger that is still inside the drag threshold when t reaches downT + longPressMs
 * gets the crosshair at its current position and enters tracking mode. Checked on the finger's
 * own moves and on ticks, nowhere else.
 */
function startTrackingOnLongPress(config: GestureConfig, touch: TouchState, t: number, out: GestureAction[]): void {
  const finger = touch.first;
  if (touch.phase !== 'drag' || touch.drag.phase !== 'pending' || touch.resumed || finger === null) return;
  if (t - touch.downT < config.longPressMs) return;
  touch.phase = 'tracking';
  out.push(crosshairAction(finger.x, finger.y));
}

/** Zoom by the change in finger distance about the midpoint, then pan by the midpoint's x shift. */
function stepPinch(touch: TouchState, out: GestureAction[]): void {
  const first = touch.first;
  const second = touch.second;
  if (first === null || second === null) return;
  const currentDistance = fingerDistance(first, second);
  const midX = (first.x + second.x) / 2;
  const factor = pinchFactor(touch.pinchDistance, currentDistance);
  const panDx = midX - touch.pinchMidX;
  touch.pinchDistance = currentDistance;
  touch.pinchMidX = midX;
  if (Math.abs(factor - 1) > ZOOM_EPSILON) out.push({ type: 'zoom', factor, anchorX: midX });
  if (panDx !== 0) out.push({ type: 'pan', dx: panDx });
}

/** current / previous, or 1 (no zoom) when either distance is 0 and the ratio would be 0 or infinite. */
function pinchFactor(previous: number, current: number): number {
  if (!(previous > 0) || !(current > 0)) return 1;
  return current / previous;
}

function touchUp(config: GestureConfig, state: MachineState, e: PointerUpInput, out: GestureAction[]): void {
  const touch = state.touch;
  if (findFinger(touch, e.id) === null) return;

  if (touch.phase === 'pinch') {
    resumeAfterPinch(touch, e.id, e.t);
    return;
  }
  if (touch.phase === 'drag') {
    if (touch.drag.phase === 'panning') startInertia(config, state, touch.drag.samples, e.t);
    else if (isTap(config, touch, e)) out.push(crosshairAction(e.x, e.y));
    // Otherwise a slow release without moving: nothing.
  }
  // Tracking ends here too, and leaves the crosshair where it is.
  endTouch(touch);
}

function isTap(config: GestureConfig, touch: TouchState, e: PointerUpInput): boolean {
  if (touch.resumed) return false;
  const moved = distance(e.x - touch.drag.downX, e.y - touch.drag.downY);
  return e.t - touch.downT <= config.tapMaxMs && moved <= config.tapMaxMovePx;
}

/**
 * One finger of a pinch lifted. The other carries on as a one-finger drag, re-baselined to where
 * it is now so the content does not jump; the drag threshold applies again. No tap, no long press.
 */
function resumeAfterPinch(touch: TouchState, liftedId: number, t: number): void {
  const first = touch.first;
  const second = touch.second;
  if (first === null || second === null) {
    endTouch(touch);
    return;
  }
  const remaining = first.id === liftedId ? second : first;
  touch.phase = 'drag';
  touch.first = remaining;
  touch.second = null;
  touch.drag = newDrag(remaining.x, remaining.y);
  touch.downT = t;
  touch.resumed = true;
}

function endTouch(touch: TouchState): void {
  touch.phase = 'idle';
  touch.first = null;
  touch.second = null;
  touch.drag = newDrag(0, 0);
  touch.resumed = false;
}

// ---------------------------------------------------------------------------------------------
// 5. Inertia
// ---------------------------------------------------------------------------------------------

/** Starts momentum from the pan moves that ended in a release at `releaseT`, if they were fast enough. */
function startInertia(config: GestureConfig, state: MachineState, samples: PanSample[], releaseT: number): void {
  if (!config.inertia.enabled) return;
  const velocity = releaseVelocity(samples, releaseT, config.inertia.sampleWindowMs);
  const speed = Math.abs(velocity);
  if (!isFastEnough(speed, config.inertia.minVelocityPxPerMs)) return;
  const clamped = Math.min(speed, config.inertia.maxVelocityPxPerMs);
  state.inertia = { velocity: velocity < 0 ? -clamped : clamped, lastT: releaseT };
}

/**
 * Net x displacement over the elapsed time between the first and last pan sample inside the
 * trailing window before the release, in px/ms. 0 when there are fewer than two samples or no time passed.
 */
function releaseVelocity(samples: PanSample[], releaseT: number, windowMs: number): number {
  let first: PanSample | null = null;
  let last: PanSample | null = null;
  let count = 0;
  for (const sample of samples) {
    if (releaseT - sample.t > windowMs) continue;
    if (first === null) first = sample;
    last = sample;
    count += 1;
  }
  if (first === null || last === null || count < 2) return 0;
  const elapsed = last.t - first.t;
  if (!(elapsed > 0)) return 0;
  return (last.x - first.x) / elapsed;
}

function isFastEnough(speed: number, minSpeed: number): boolean {
  return speed > 0 && speed >= minSpeed;
}

/**
 * Called for every event that does not stop inertia. On an event with a later t than the last one
 * seen, emits pan = velocity * dt, decays the velocity, and stops once it is below the minimum.
 */
function advanceInertia(config: GestureConfig, state: MachineState, t: number, out: GestureAction[]): void {
  const inertia = state.inertia;
  if (inertia === null || !(t > inertia.lastT)) return;
  const dt = t - inertia.lastT;
  out.push({ type: 'pan', dx: inertia.velocity * dt });
  inertia.velocity *= Math.exp(-dt / config.inertia.frictionMs);
  inertia.lastT = t;
  if (!isFastEnough(Math.abs(inertia.velocity), config.inertia.minVelocityPxPerMs)) state.inertia = null;
}

/** A new press, a wheel, a key or a cancel takes control back from the momentum. */
function stopsInertia(event: InputEvent): boolean {
  return (
    event.type === 'pointerdown' || event.type === 'wheel' || event.type === 'key' || event.type === 'pointercancel'
  );
}

// ---------------------------------------------------------------------------------------------
// 6. Wheel, keyboard, double click, dispatch
// ---------------------------------------------------------------------------------------------

function wheelUnitPx(config: GestureConfig, unit: WheelInput['unit']): number {
  if (unit === 'line') return config.wheelLineHeightPx;
  if (unit === 'page') return config.wheelPagePx;
  return 1;
}

/**
 * Horizontal scroll (shift held, or more sideways than vertical) pans: scrolling right or down moves
 * toward newer bars, so the content moves left and the pan is negative. Otherwise it zooms about the pointer.
 */
function onWheel(config: GestureConfig, e: WheelInput, out: GestureAction[]): void {
  if (e.zone !== 'plot' && e.zone !== 'time-axis') return; // the price axis ignores the wheel
  const unitPx = wheelUnitPx(config, e.unit);
  const dxPx = e.dx * unitPx;
  const dyPx = e.dy * unitPx;
  const sideways = Math.abs(dxPx) > Math.abs(dyPx);

  if (e.shift || sideways) {
    const amountPx = sideways ? dxPx : dyPx;
    if (amountPx !== 0) out.push({ type: 'pan', dx: -amountPx });
    return;
  }
  if (dyPx === 0) return;
  const sensitivity = config.wheelZoomSensitivity * (e.ctrl ? config.ctrlWheelBoost : 1);
  const factor = Math.exp(-dyPx * sensitivity);
  // An absurd delta would underflow to 0 or overflow to Infinity: never hand that on.
  if (!(factor > 0) || !Number.isFinite(factor)) return;
  out.push({ type: 'zoom', factor, anchorX: e.x });
}

function onKey(config: GestureConfig, e: KeyInput, out: GestureAction[]): void {
  if (e.ctrl) return; // leave browser and OS shortcuts alone
  const keyboard = config.keyboard;
  switch (e.key) {
    case 'ArrowLeft':
      out.push({ type: 'pan-bars', bars: -(e.shift ? keyboard.panBarsShift : keyboard.panBars) });
      break;
    case 'ArrowRight':
      out.push({ type: 'pan-bars', bars: e.shift ? keyboard.panBarsShift : keyboard.panBars });
      break;
    case '+':
    case '=':
      out.push({ type: 'zoom', factor: keyboard.zoomStep, anchorX: null });
      break;
    case '-':
    case '_':
      out.push({ type: 'zoom', factor: 1 / keyboard.zoomStep, anchorX: null });
      break;
    case 'Home':
      out.push({ type: 'scroll-to-start' });
      break;
    case 'End':
      out.push({ type: 'scroll-to-latest' });
      break;
    case 'Escape':
      out.push({ type: 'crosshair-hide' });
      break;
    default:
      break;
  }
}

function onDoubleClick(e: DoubleClickInput, out: GestureAction[]): void {
  if (e.zone === 'price-axis') out.push({ type: 'price-scale-reset' });
  else if (e.zone === 'time-axis') out.push({ type: 'scroll-to-latest' });
  // A double click on the plot does nothing.
}

/** Time passing with no input: drives long-press detection (inertia was already advanced). */
function onTick(config: GestureConfig, state: MachineState, e: TickInput, out: GestureAction[]): void {
  startTrackingOnLongPress(config, state.touch, e.t, out);
}

function onPointerCancel(state: MachineState, e: PointerCancelInput): void {
  if (state.mouse.phase !== 'idle' && state.mouse.id === e.id) endMouse(state.mouse);
  if (findFinger(state.touch, e.id) !== null) endTouch(state.touch); // a cancelled pinch drops both fingers
}

function allFinite(...values: number[]): boolean {
  for (const value of values) {
    if (!Number.isFinite(value)) return false;
  }
  return true;
}

/** An event with a missing or non-finite number is dropped whole: it changes nothing and returns []. */
function isUsable(event: InputEvent): boolean {
  if (typeof event !== 'object' || event === null) return false;
  switch (event.type) {
    case 'pointerdown':
      return allFinite(event.id, event.x, event.y, event.t, event.button);
    case 'pointermove':
    case 'pointerup':
      return allFinite(event.id, event.x, event.y, event.t);
    case 'pointercancel':
    case 'pointerleave':
      return allFinite(event.id, event.t);
    case 'wheel':
      return allFinite(event.x, event.y, event.dx, event.dy, event.t);
    case 'dblclick':
      return allFinite(event.x, event.y, event.t);
    case 'key':
    case 'tick':
      return allFinite(event.t);
    default:
      return false;
  }
}

function handleEvent(config: GestureConfig, state: MachineState, event: InputEvent): GestureAction[] {
  const out: GestureAction[] = [];
  if (!isUsable(event)) return out;

  if (stopsInertia(event)) state.inertia = null;
  else advanceInertia(config, state, event.t, out);

  switch (event.type) {
    case 'pointerdown':
      if (event.kind === 'touch') touchDown(state.touch, event);
      else mouseDown(state.mouse, event);
      break;
    case 'pointermove':
      if (event.kind === 'touch') touchMove(config, state.touch, event, out);
      else mouseMove(config, state.mouse, event, out);
      break;
    case 'pointerup':
      if (event.kind === 'touch') touchUp(config, state, event, out);
      else mouseUp(config, state, event);
      break;
    case 'pointercancel':
      onPointerCancel(state, event);
      break;
    case 'pointerleave':
      out.push({ type: 'crosshair-hide' });
      break;
    case 'wheel':
      onWheel(config, event, out);
      break;
    case 'dblclick':
      onDoubleClick(event, out);
      break;
    case 'key':
      onKey(config, event, out);
      break;
    case 'tick':
      onTick(config, state, event, out);
      break;
  }
  return out;
}

/** Creates a gesture machine. `inertia` and `keyboard` overrides are merged field by field onto the defaults. */
export function createGestureMachine(overrides?: GestureConfigOverrides): GestureMachine {
  const config = mergeConfig(overrides);
  const state = newMachineState();
  return {
    handle(event: InputEvent): GestureAction[] {
      return handleEvent(config, state, event);
    },
    get animating(): boolean {
      return state.inertia !== null;
    },
    reset(): void {
      resetMachineState(state);
    },
  };
}
