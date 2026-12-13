import { describe, expect, it } from 'vitest';
import { attachDomInput } from '../../../src/platform/dom-input';
import type { InputTarget } from '../../../src/platform/dom-input';
import type { InputEvent } from '../../../src/core/input/types';

class FakeElement extends EventTarget implements InputTarget {
  readonly added: Array<{ type: string; listener: unknown; options: unknown }> = [];
  readonly removed: Array<{ type: string; listener: unknown }> = [];
  captured: number[] = [];
  released: number[] = [];
  focused = 0;
  throwOnCapture = false;
  rect = { left: 100, top: 50 };
  getBoundingClientRect() {
    return this.rect;
  }
  setPointerCapture(id: number): void {
    if (this.throwOnCapture) throw new Error('NotFoundError');
    this.captured.push(id);
  }
  releasePointerCapture(id: number): void {
    this.released.push(id);
  }
  focus(): void {
    this.focused++;
  }
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    this.added.push({ type, listener, options });
    super.addEventListener(type, listener, options);
  }
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
    this.removed.push({ type, listener });
    super.removeEventListener(type, listener, options);
  }
}

function fire(target: EventTarget, type: string, props: Record<string, unknown> = {}): Event {
  const event = new Event(type, { cancelable: true, bubbles: true });
  for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value, configurable: true }); // timeStamp is a getter on Event
  target.dispatchEvent(event);
  return event;
}

function setup(animating = false) {
  const element = new FakeElement();
  const doc = new EventTarget();
  const events: InputEvent[] = [];
  let resets = 0;
  let hidden = false;
  let isAnimating = animating;
  let time = 1000;
  const frames = new Map<number, (t: number) => void>();
  let nextFrame = 1;
  const dispose = attachDomInput({
    element,
    layout: () => ({ plot: { x: 0, y: 0, width: 700, height: 300 } }),
    sink: {
      input: (e) => events.push(e),
      resetInput: () => {
        resets++;
      },
      get animating() {
        return isAnimating;
      },
    },
    now: () => time,
    requestFrame: (cb) => {
      const id = nextFrame++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
    visibility: { target: doc, hidden: () => hidden },
  });
  return {
    element,
    doc,
    events,
    dispose,
    frames,
    resets: () => resets,
    setHidden: (v: boolean) => (hidden = v),
    setAnimating: (v: boolean) => (isAnimating = v),
    runFrame: () => {
      const [[id, cb]] = [...frames.entries()] as [[number, (t: number) => void]];
      frames.delete(id);
      time += 16;
      cb(time);
    },
  };
}

const ptr = (extra: Record<string, unknown> = {}) => ({ pointerId: 1, pointerType: 'mouse', clientX: 300, clientY: 150, button: 0, timeStamp: 10, ...extra });

describe('attachDomInput', () => {
  it('converts pointer events to container coordinates and zones', () => {
    const t = setup();
    fire(t.element, 'pointerdown', ptr());
    fire(t.element, 'pointermove', ptr({ clientX: 820, clientY: 120 }));
    fire(t.element, 'pointerup', ptr({ clientX: 820, clientY: 400 }));
    expect(t.events[0]).toMatchObject({ type: 'pointerdown', x: 200, y: 100, zone: 'plot', button: 0, kind: 'mouse', id: 1 });
    expect(t.events[1]).toMatchObject({ type: 'pointermove', x: 720, y: 70, zone: 'price-axis' });
    expect(t.events[2]).toMatchObject({ type: 'pointerup', x: 720, y: 350, zone: 'price-axis' });
    expect(t.element.captured).toEqual([1]);
    expect(t.element.released).toEqual([1]);
    expect(t.element.focused).toBe(1);
  });

  it('survives setPointerCapture throwing', () => {
    const t = setup();
    t.element.throwOnCapture = true;
    expect(() => fire(t.element, 'pointerdown', ptr())).not.toThrow();
    expect(t.events).toHaveLength(1);
  });

  it('forwards pointerleave for the mouse only', () => {
    const t = setup();
    fire(t.element, 'pointerleave', ptr());
    fire(t.element, 'pointerleave', ptr({ pointerType: 'touch', pointerId: 2 }));
    expect(t.events.map((e) => e.type)).toEqual(['pointerleave']);
  });

  it('forwards pointercancel and releases capture', () => {
    const t = setup();
    fire(t.element, 'pointercancel', ptr());
    expect(t.events).toEqual([{ type: 'pointercancel', id: 1, t: 10 }]);
    expect(t.element.released).toEqual([1]);
  });

  it('forwards wheel and double click, and stops page scrolling on wheel', () => {
    const t = setup();
    const wheel = fire(t.element, 'wheel', { clientX: 150, clientY: 80, deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, shiftKey: false, timeStamp: 5 });
    expect(wheel.defaultPrevented).toBe(true);
    fire(t.element, 'dblclick', ptr({ clientX: 850, clientY: 100 }));
    expect(t.events[0]).toMatchObject({ type: 'wheel', x: 50, y: 30, dy: 100, unit: 'pixel', zone: 'plot' });
    expect(t.events[1]).toMatchObject({ type: 'dblclick', zone: 'price-axis' });
    const registered = t.element.added.find((a) => a.type === 'wheel');
    expect(registered?.options).toMatchObject({ passive: false });
  });

  it('handles only the chart keys and leaves other shortcuts alone', () => {
    const t = setup();
    const handled = fire(t.element, 'keydown', { key: 'ArrowLeft', shiftKey: false, ctrlKey: false, metaKey: false, timeStamp: 1 });
    const other = fire(t.element, 'keydown', { key: 'F5', shiftKey: false, ctrlKey: false, metaKey: false, timeStamp: 2 });
    const ctrlC = fire(t.element, 'keydown', { key: 'c', shiftKey: false, ctrlKey: true, metaKey: false, timeStamp: 3 });
    expect(handled.defaultPrevented).toBe(true);
    expect(other.defaultPrevented).toBe(false);
    expect(ctrlC.defaultPrevented).toBe(false);
    expect(t.events).toHaveLength(1);
    expect(t.events[0]).toMatchObject({ type: 'key', key: 'ArrowLeft' });
  });

  it('runs a frame loop only while a touch is down or inertia runs, sending tick events', () => {
    const t = setup();
    fire(t.element, 'pointerdown', ptr({ pointerType: 'touch' }));
    expect(t.frames.size).toBe(1);
    t.runFrame();
    expect(t.events.at(-1)).toMatchObject({ type: 'tick' });
    expect(t.frames.size).toBe(1);
    fire(t.element, 'pointerup', ptr({ pointerType: 'touch' }));
    t.runFrame(); // pointer is up and nothing animates
    expect(t.frames.size).toBe(0);
    t.setAnimating(true);
    fire(t.element, 'pointerup', ptr({ pointerType: 'mouse', pointerId: 9 }));
    expect(t.frames.size).toBe(1);
    t.runFrame();
    expect(t.frames.size).toBe(1);
    t.setAnimating(false);
    t.runFrame();
    expect(t.frames.size).toBe(0);
  });

  it('does not start a second loop while one is running', () => {
    const t = setup();
    fire(t.element, 'pointerdown', ptr({ pointerType: 'touch', pointerId: 1 }));
    fire(t.element, 'pointerdown', ptr({ pointerType: 'touch', pointerId: 2 }));
    expect(t.frames.size).toBe(1);
  });

  it('resets input when the tab becomes hidden', () => {
    const t = setup();
    t.setHidden(true);
    fire(t.doc, 'visibilitychange');
    expect(t.resets()).toBe(1);
    t.setHidden(false);
    fire(t.doc, 'visibilitychange');
    expect(t.resets()).toBe(1);
  });

  it('dispose removes every listener it added, cancels the frame, and ignores later events', () => {
    const t = setup();
    fire(t.element, 'pointerdown', ptr({ pointerType: 'touch' }));
    expect(t.frames.size).toBe(1);
    t.dispose();
    t.dispose();
    expect(t.frames.size).toBe(0);
    const added = t.element.added.map((a) => `${a.type}`).sort();
    const removed = t.element.removed.map((r) => `${r.type}`).sort();
    expect(removed).toEqual(added);
    for (const a of t.element.added) expect(t.element.removed.some((r) => r.type === a.type && r.listener === a.listener)).toBe(true);
    const count = t.events.length;
    fire(t.element, 'pointermove', ptr());
    fire(t.doc, 'visibilitychange');
    expect(t.events.length).toBe(count);
  });
});
