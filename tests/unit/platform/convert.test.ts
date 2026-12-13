import { describe, expect, it } from 'vitest';
import { HANDLED_KEYS, pointerKind, toKeyInput, toPointerInput, toWheelInput, zoneAt } from '../../../src/platform/convert';
import type { ZoneLayout } from '../../../src/platform/convert';

const layout: ZoneLayout = { plot: { x: 0, y: 0, width: 700, height: 400 } };

describe('zoneAt', () => {
  it('maps coordinates to the plot, the price axis (right) and the time axis (bottom)', () => {
    expect(zoneAt(layout, 100, 100)).toBe('plot');
    expect(zoneAt(layout, 699.9, 399.9)).toBe('plot');
    expect(zoneAt(layout, 700, 100)).toBe('price-axis');
    expect(zoneAt(layout, 750, 100)).toBe('price-axis');
    expect(zoneAt(layout, 100, 400)).toBe('time-axis');
    expect(zoneAt(layout, 100, 430)).toBe('time-axis');
  });

  it('gives the corner where the two axes meet to the price axis', () => {
    expect(zoneAt(layout, 750, 430)).toBe('price-axis');
  });
});

describe('pointerKind', () => {
  it('keeps touch and pen and treats everything else as a mouse', () => {
    expect(pointerKind('touch')).toBe('touch');
    expect(pointerKind('pen')).toBe('pen');
    expect(pointerKind('mouse')).toBe('mouse');
    expect(pointerKind('')).toBe('mouse');
    expect(pointerKind('something-new')).toBe('mouse');
  });
});

describe('toPointerInput', () => {
  const e = { pointerId: 7, pointerType: 'touch', clientX: 130, clientY: 250, button: 0, timeStamp: 1234.5 };

  it('makes coordinates relative to the container and keeps the id, kind and time', () => {
    expect(toPointerInput('pointerdown', e, { left: 30, top: 50 }, 'plot')).toEqual({
      type: 'pointerdown',
      id: 7,
      kind: 'touch',
      x: 100,
      y: 200,
      t: 1234.5,
      zone: 'plot',
      button: 0,
    });
  });

  it('omits the button for move and up events', () => {
    const move = toPointerInput('pointermove', e, { left: 0, top: 0 }, 'price-axis');
    expect(move).toEqual({ type: 'pointermove', id: 7, kind: 'touch', x: 130, y: 250, t: 1234.5, zone: 'price-axis' });
    expect(toPointerInput('pointerup', e, { left: 0, top: 0 }, 'plot').type).toBe('pointerup');
  });
});

describe('toWheelInput', () => {
  const base = { clientX: 110, clientY: 60, deltaX: 3, deltaY: -40, deltaMode: 0, ctrlKey: false, shiftKey: true, timeStamp: 99 };

  it('converts position, deltas and modifiers', () => {
    expect(toWheelInput(base, { left: 10, top: 10 }, 'plot')).toEqual({
      type: 'wheel',
      x: 100,
      y: 50,
      dx: 3,
      dy: -40,
      unit: 'pixel',
      ctrl: false,
      shift: true,
      zone: 'plot',
      t: 99,
    });
  });

  it('maps the DOM delta modes to units', () => {
    expect(toWheelInput({ ...base, deltaMode: 1 }, { left: 0, top: 0 }, 'plot').unit).toBe('line');
    expect(toWheelInput({ ...base, deltaMode: 2 }, { left: 0, top: 0 }, 'plot').unit).toBe('page');
    expect(toWheelInput({ ...base, deltaMode: 9 }, { left: 0, top: 0 }, 'plot').unit).toBe('pixel');
  });
});

describe('toKeyInput', () => {
  it('treats the meta key like ctrl, so browser shortcuts are left alone', () => {
    expect(toKeyInput({ key: '+', shiftKey: false, ctrlKey: false, metaKey: true, timeStamp: 5 })).toEqual({
      type: 'key',
      key: '+',
      shift: false,
      ctrl: true,
      t: 5,
    });
    expect(toKeyInput({ key: 'ArrowLeft', shiftKey: true, ctrlKey: false, timeStamp: 6 })).toMatchObject({ shift: true, ctrl: false });
  });

  it('lists the keys the chart handles', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', '+', '=', '-', '_', 'Home', 'End', 'Escape']) expect(HANDLED_KEYS.has(key)).toBe(true);
    expect(HANDLED_KEYS.has('a')).toBe(false);
  });
});
