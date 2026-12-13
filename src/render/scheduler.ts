// Frame scheduler: dirty layer flags are OR-ed together and drawn once per animation frame.
// The platform supplies requestFrame/cancelFrame; nothing here touches a browser global.

export interface SchedulerDeps {
  requestFrame(callback: (time: number) => void): number;
  cancelFrame(id: number): void;
  draw(layers: number): void;
}

export interface Scheduler {
  /** Marks layers dirty (a LAYER_* bitmask) and asks for a frame if none is pending. */
  invalidate(layers: number): void;
  /** True while a frame is requested and has not run yet. */
  readonly pending: boolean;
  /** Cancels the pending frame. Later `invalidate` calls do nothing. Safe to call twice. */
  destroy(): void;
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  let dirty = 0;
  let frameId: number | null = null;
  let destroyed = false;

  const run = (): void => {
    frameId = null;
    const layers = dirty;
    dirty = 0;
    if (layers !== 0) deps.draw(layers);
  };

  return {
    invalidate(layers: number): void {
      if (destroyed || layers === 0) return;
      dirty |= layers;
      if (frameId === null) frameId = deps.requestFrame(run);
    },
    get pending(): boolean {
      return frameId !== null;
    },
    destroy(): void {
      destroyed = true;
      dirty = 0;
      if (frameId !== null) {
        deps.cancelFrame(frameId);
        frameId = null;
      }
    },
  };
}
