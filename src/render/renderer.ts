// The Canvas2D renderer. The platform owns the canvases, the clock and the animation frames; this module only paints
// into the three 2D contexts it is given and never touches a browser global.

import { LAYER_BACKGROUND, LAYER_MAIN, LAYER_OVERLAY } from '../core/layers';
import { drawBackground } from './draw-background';
import { drawMain } from './draw-main';
import { drawOverlay } from './draw-overlay';
import { createEnv, createFonts } from './env';
import type { Env } from './env';
import { getTimeFormatter } from './format';
import { computeLayout, measureAxisWidth } from './layout';
import type { Layout } from './layout';
import { createTextMeter } from './text-meter';
import type { TextMeter } from './text-meter';
import { DARK_THEME } from './theme';
import type { Theme } from './theme';
import type { FrameInput } from './types';

export { backingSize } from './pixel';
export type { ConnectionStatus, FrameInput, IntegrityBand } from './types';

export interface RendererLayers {
  background: CanvasRenderingContext2D;
  main: CanvasRenderingContext2D;
  overlay: CanvasRenderingContext2D;
}

export interface RendererOptions {
  theme?: Theme;
  /** IANA zone for time labels. Undefined: the runtime's local zone. */
  timeZone?: string;
  locale?: string;
}

export interface Renderer {
  /**
   * Sets the CSS size and the device pixel ratio, recomputes the layout and applies the dpr transform to all layers.
   * The platform sets each canvas's width and height (see `backingSize`) BEFORE calling this, once per resize.
   */
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  /** Decimals of the price labels. Re-measures the axis width: call `layout()` afterwards. */
  setPriceDecimals(decimals: number): void;
  /** The current regions in CSS px. Size the ChartState with `layout().plot`. */
  layout(): Layout;
  /** Redraws the layers in the `layers` bitmask (LAYER_*) and only those. */
  draw(layers: number, frame: FrameInput): void;
  /** Applies a theme. Fonts may change the axis width: call `layout()` and redraw every layer afterwards. */
  setTheme(theme: Theme): void;
  /** Drops the contexts. Later calls do nothing. Safe to call twice. */
  destroy(): void;
}

export function createRenderer(layers: RendererLayers, options: RendererOptions = {}): Renderer {
  let contexts: RendererLayers | null = layers;
  let meters: { background: TextMeter; overlay: TextMeter } | null = {
    background: createTextMeter(layers.background),
    overlay: createTextMeter(layers.overlay),
  };
  const theme = options.theme ?? DARK_THEME;
  const env: Env = createEnv(theme, computeLayout(0, 0, 0, theme), getTimeFormatter(options.timeZone, options.locale), 2);
  let cssWidth = 0;
  let cssHeight = 0;
  let sized = false;

  const relayout = (): void => {
    if (contexts === null) return;
    env.layout = computeLayout(cssWidth, cssHeight, measureAxisWidth(contexts.background, env.theme, env.decimals), env.theme);
  };
  relayout();

  return {
    resize(width: number, height: number, dpr: number): void {
      if (contexts === null) return;
      cssWidth = Number.isFinite(width) && width > 0 ? width : 0;
      cssHeight = Number.isFinite(height) && height > 0 ? height : 0;
      env.dpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
      sized = true;
      relayout();
      for (const ctx of [contexts.background, contexts.main, contexts.overlay]) ctx.setTransform(env.dpr, 0, 0, env.dpr, 0, 0);
    },

    setPriceDecimals(decimals: number): void {
      if (contexts === null) return;
      env.decimals = Number.isFinite(decimals) ? Math.max(0, Math.min(10, Math.floor(decimals))) : 2;
      env.axisDecimals = env.decimals;
      relayout();
    },

    layout(): Layout {
      return env.layout;
    },

    draw(mask: number, frame: FrameInput): void {
      if (contexts === null || meters === null || !sized) return;
      // Background first: it decides how many decimals the labels use, and the other layers follow it.
      if ((mask & LAYER_BACKGROUND) !== 0) drawBackground(contexts.background, env, meters.background, frame);
      if ((mask & LAYER_MAIN) !== 0) drawMain(contexts.main, env, frame);
      if ((mask & LAYER_OVERLAY) !== 0) drawOverlay(contexts.overlay, env, meters.overlay, frame);
    },

    setTheme(next: Theme): void {
      if (contexts === null) return;
      env.theme = next;
      env.fonts = createFonts(next);
      relayout();
    },

    destroy(): void {
      contexts = null;
      meters = null;
    },
  };
}
