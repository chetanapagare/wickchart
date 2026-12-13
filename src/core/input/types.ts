// Shared shapes for the gesture state machine. Pure data, no behaviour.

export type PointerKind = 'mouse' | 'touch' | 'pen';

/** Which part of the chart a pointer is over. The platform layer decides this from the coordinates. */
export type Zone = 'plot' | 'price-axis' | 'time-axis';

/**
 * Normalised input. The platform layer converts DOM events into these.
 * `t` is a monotonic timestamp in ms. The machine never reads a clock: all timing comes from `t`.
 * Coordinates are CSS px relative to the chart container.
 */
export type InputEvent =
  | { type: 'pointerdown'; id: number; kind: PointerKind; x: number; y: number; t: number; zone: Zone; button: number }
  | { type: 'pointermove'; id: number; kind: PointerKind; x: number; y: number; t: number; zone: Zone }
  | { type: 'pointerup'; id: number; kind: PointerKind; x: number; y: number; t: number; zone: Zone }
  | { type: 'pointercancel'; id: number; t: number }
  | { type: 'pointerleave'; id: number; t: number }
  | {
      type: 'wheel';
      x: number;
      y: number;
      /** Raw DOM deltas: positive dy = scrolled down = zoom out. */
      dx: number;
      dy: number;
      unit: 'pixel' | 'line' | 'page';
      ctrl: boolean;
      shift: boolean;
      zone: Zone;
      t: number;
    }
  | { type: 'dblclick'; x: number; y: number; zone: Zone; t: number }
  | { type: 'key'; key: string; shift: boolean; ctrl: boolean; t: number }
  /** Time passing with no other input. Drives long-press detection and inertia. */
  | { type: 'tick'; t: number };

/** What the chart should do. The state layer maps each action to a pure state transition. */
export type GestureAction =
  /** Pointer moved by dx px horizontally and the content follows it: dx > 0 reveals older bars. */
  | { type: 'pan'; dx: number }
  /** Keyboard pan in bars: bars > 0 moves the view toward newer bars. */
  | { type: 'pan-bars'; bars: number }
  /** factor > 1 zooms in (bars get wider). anchorX = null: the state layer picks the newest bar when following live, else the plot centre. */
  | { type: 'zoom'; factor: number; anchorX: number | null }
  | { type: 'crosshair'; x: number; y: number }
  | { type: 'crosshair-hide' }
  /** Pointer movement in px along y while dragging the price axis (+ = downward). */
  | { type: 'price-scale-drag'; dy: number }
  | { type: 'price-scale-reset' }
  | { type: 'scroll-to-latest' }
  | { type: 'scroll-to-start' };

export interface GestureConfig {
  /** Movement before a press becomes a drag (px). */
  dragThresholdPx: number;
  /** Touch: holding still this long starts crosshair tracking (ms). */
  longPressMs: number;
  /** Touch: a press shorter than this, with little movement, is a tap (ms). */
  tapMaxMs: number;
  tapMaxMovePx: number;
  /** Wheel zoom: factor = exp(-deltaYpx * wheelZoomSensitivity). Ctrl+wheel (trackpad pinch) is multiplied by ctrlWheelBoost. */
  wheelZoomSensitivity: number;
  ctrlWheelBoost: number;
  /** Px per line / per page when the wheel reports lines or pages. */
  wheelLineHeightPx: number;
  wheelPagePx: number;
  /** Momentum after a pan is released. */
  inertia: {
    enabled: boolean;
    /** Velocity decays as exp(-dt / frictionMs). */
    frictionMs: number;
    /** Below this speed (px/ms) inertia stops, and releases slower than this do not start it. */
    minVelocityPxPerMs: number;
    maxVelocityPxPerMs: number;
    /** Release velocity is measured over this trailing window (ms). */
    sampleWindowMs: number;
  };
  keyboard: {
    panBars: number;
    panBarsShift: number;
    zoomStep: number;
  };
}

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  dragThresholdPx: 4,
  longPressMs: 400,
  tapMaxMs: 250,
  tapMaxMovePx: 8,
  wheelZoomSensitivity: 0.0015,
  ctrlWheelBoost: 5,
  wheelLineHeightPx: 16,
  wheelPagePx: 800,
  inertia: { enabled: true, frictionMs: 325, minVelocityPxPerMs: 0.02, maxVelocityPxPerMs: 6, sampleWindowMs: 100 },
  keyboard: { panBars: 1, panBarsShift: 10, zoomStep: 1.15 },
};

export interface GestureMachine {
  /** Feed one normalised event; returns the actions it caused, in order. */
  handle(event: InputEvent): GestureAction[];
  /** True while inertia is running: the host must keep sending `tick` events (for example every animation frame). */
  readonly animating: boolean;
  /** Forget all state (for example when the chart is destroyed or loses focus). */
  reset(): void;
}
