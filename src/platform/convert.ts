import type { InputEvent, PointerKind, Zone } from '../core/input/types';

/** Only the plot rectangle matters for hit-testing: the price axis is right of it, the time axis below it. */
export interface ZoneLayout {
  plot: { x: number; y: number; width: number; height: number };
}

export interface PointerLike {
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
  button: number;
  timeStamp: number;
}

export interface WheelLike {
  clientX: number;
  clientY: number;
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  shiftKey: boolean;
  timeStamp: number;
}

export interface KeyLike {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey?: boolean;
  timeStamp: number;
}

/** Keys the chart handles. The platform calls preventDefault only for these, so other shortcuts keep working. */
export const HANDLED_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', '+', '=', '-', '_', 'Home', 'End', 'Escape']);

/** The corner where the axes meet belongs to the price axis. */
export function zoneAt(layout: ZoneLayout, x: number, y: number): Zone {
  const { plot } = layout;
  if (x >= plot.x + plot.width) return 'price-axis';
  if (y >= plot.y + plot.height) return 'time-axis';
  return 'plot';
}

export function pointerKind(pointerType: string): PointerKind {
  return pointerType === 'touch' || pointerType === 'pen' ? pointerType : 'mouse';
}

/** `origin` is the container's top-left corner in client coordinates. */
export function toPointerInput(
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  e: PointerLike,
  origin: { left: number; top: number },
  zone: Zone,
): InputEvent {
  const base = { id: e.pointerId, kind: pointerKind(e.pointerType), x: e.clientX - origin.left, y: e.clientY - origin.top, t: e.timeStamp, zone };
  if (type === 'pointerdown') return { type, ...base, button: e.button };
  return { type, ...base };
}

export function toWheelInput(e: WheelLike, origin: { left: number; top: number }, zone: Zone): Extract<InputEvent, { type: 'wheel' }> {
  return {
    type: 'wheel',
    x: e.clientX - origin.left,
    y: e.clientY - origin.top,
    dx: e.deltaX,
    dy: e.deltaY,
    unit: e.deltaMode === 1 ? 'line' : e.deltaMode === 2 ? 'page' : 'pixel',
    ctrl: e.ctrlKey,
    shift: e.shiftKey,
    zone,
    t: e.timeStamp,
  };
}

/** The meta key counts as ctrl: the machine ignores keys with ctrl held, which leaves browser shortcuts alone. */
export function toKeyInput(e: KeyLike): InputEvent {
  return { type: 'key', key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey === true, t: e.timeStamp };
}
