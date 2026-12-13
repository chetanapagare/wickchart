import type { InputEvent, PointerKind } from '../core/input/types';
import { HANDLED_KEYS, toKeyInput, toPointerInput, toWheelInput, zoneAt } from './convert';
import type { KeyLike, PointerLike, WheelLike, ZoneLayout } from './convert';

/** The slice of an HTMLElement the input layer needs. Tests pass a fake one. */
export interface InputTarget extends EventTarget {
  getBoundingClientRect(): { left: number; top: number };
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
  focus?(options?: { preventScroll?: boolean }): void;
}

export interface InputSink {
  input(event: InputEvent): void;
  resetInput(): void;
  /** True while inertia runs. */
  readonly animating: boolean;
}

export interface DomInputOptions {
  element: InputTarget;
  layout: () => ZoneLayout;
  sink: InputSink;
  /** Same time base as DOM event `timeStamp` (performance.now). */
  now: () => number;
  requestFrame: (callback: (time: number) => void) => number;
  cancelFrame: (id: number) => void;
  /** When the tab is hidden the gesture state is dropped, so a stale drag or inertia cannot resume. */
  visibility?: { target: EventTarget; hidden: () => boolean };
}

type Listener = (event: Event) => void;

/**
 * Wires DOM pointer, wheel and key events to the gesture machine and runs the frame loop that long-press
 * detection and inertia need. Returns a dispose function that removes everything it added.
 */
export function attachDomInput(options: DomInputOptions): () => void {
  const { element, sink } = options;
  let disposed = false;
  let frame: number | null = null;
  const down = new Set<number>();
  const registered: Array<{ target: EventTarget; type: string; listener: Listener; capture: AddEventListenerOptions | undefined }> = [];

  const listen = (target: EventTarget, type: string, listener: Listener, opts?: AddEventListenerOptions): void => {
    target.addEventListener(type, listener, opts);
    registered.push({ target, type, listener, capture: opts });
  };

  const origin = (): { left: number; top: number } => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top };
  };
  const zoneFor = (clientX: number, clientY: number, o: { left: number; top: number }) => zoneAt(options.layout(), clientX - o.left, clientY - o.top);

  const loop = (): void => {
    frame = null;
    if (disposed) return;
    sink.input({ type: 'tick', t: options.now() });
    if (down.size > 0 || sink.animating) frame = options.requestFrame(loop);
  };
  const ensureLoop = (): void => {
    if (!disposed && frame === null && (down.size > 0 || sink.animating)) frame = options.requestFrame(loop);
  };

  const onPointer = (type: 'pointerdown' | 'pointermove' | 'pointerup') => (event: Event): void => {
    const e = event as unknown as PointerLike;
    const o = origin();
    if (type === 'pointerdown') {
      down.add(e.pointerId);
      try {
        element.setPointerCapture?.(e.pointerId);
      } catch {
        // the pointer may already be gone; dragging still works while it stays over the chart
      }
      element.focus?.({ preventScroll: true });
    }
    if (type === 'pointerup') {
      down.delete(e.pointerId);
      try {
        element.releasePointerCapture?.(e.pointerId);
      } catch {
        // already released
      }
    }
    sink.input(toPointerInput(type, e, o, zoneFor(e.clientX, e.clientY, o)));
    ensureLoop();
  };

  listen(element, 'pointerdown', onPointer('pointerdown'));
  listen(element, 'pointermove', onPointer('pointermove'));
  listen(element, 'pointerup', onPointer('pointerup'));

  listen(element, 'pointercancel', (event) => {
    const e = event as unknown as PointerLike;
    down.delete(e.pointerId);
    try {
      element.releasePointerCapture?.(e.pointerId);
    } catch {
      // already released
    }
    sink.input({ type: 'pointercancel', id: e.pointerId, t: e.timeStamp });
    ensureLoop();
  });

  listen(element, 'pointerleave', (event) => {
    const e = event as unknown as PointerLike;
    const kind: PointerKind = e.pointerType === 'touch' || e.pointerType === 'pen' ? 'touch' : 'mouse';
    if (kind === 'touch') return; // a finger lifting also fires leave; the up/cancel already said it
    sink.input({ type: 'pointerleave', id: e.pointerId, t: e.timeStamp });
  });

  listen(
    element,
    'wheel',
    (event) => {
      event.preventDefault(); // the chart owns the wheel; the page must not scroll under it
      const e = event as unknown as WheelLike;
      const o = origin();
      sink.input(toWheelInput(e, o, zoneFor(e.clientX, e.clientY, o)));
      ensureLoop();
    },
    { passive: false },
  );

  listen(element, 'dblclick', (event) => {
    const e = event as unknown as PointerLike;
    const o = origin();
    sink.input({ type: 'dblclick', x: e.clientX - o.left, y: e.clientY - o.top, zone: zoneFor(e.clientX, e.clientY, o), t: e.timeStamp });
  });

  listen(element, 'keydown', (event) => {
    const e = event as unknown as KeyLike;
    if (!HANDLED_KEYS.has(e.key) || e.ctrlKey || e.metaKey === true) return;
    event.preventDefault();
    sink.input(toKeyInput(e));
    ensureLoop();
  });

  const visibility = options.visibility;
  if (visibility !== undefined) {
    listen(visibility.target, 'visibilitychange', () => {
      if (!visibility.hidden()) return;
      down.clear();
      sink.resetInput();
    });
  }

  return () => {
    if (disposed) return;
    disposed = true;
    if (frame !== null) options.cancelFrame(frame);
    frame = null;
    down.clear();
    for (const r of registered) r.target.removeEventListener(r.type, r.listener, r.capture);
    registered.length = 0;
  };
}
