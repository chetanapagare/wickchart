// Measured, not claimed: the numbers the performance panel shows. The page frame rate comes from its own
// requestAnimationFrame loop, which runs only while the panel is open.

export interface FpsMeter {
  /** Frames per second over the last window, or null until one has passed. */
  readonly fps: number | null;
  stop(): void;
}

export function startFpsMeter(windowMs = 500): FpsMeter {
  let frames = 0;
  let started = performance.now();
  let fps: number | null = null;
  let id: number | null = null;
  const loop = (now: number): void => {
    frames++;
    const elapsed = now - started;
    if (elapsed >= windowMs) {
      fps = (frames * 1000) / elapsed;
      frames = 0;
      started = now;
    }
    id = requestAnimationFrame(loop);
  };
  id = requestAnimationFrame(loop);
  return {
    get fps() {
      return fps;
    },
    stop() {
      if (id !== null) cancelAnimationFrame(id);
      id = null;
    },
  };
}

export const fmtMs = (v: number | null | undefined, digits = 1): string => (v === null || v === undefined || !Number.isFinite(v) ? '–' : `${v.toFixed(digits)} ms`);
export const fmtInt = (v: number): string => v.toLocaleString('en-US');
