/** Which of the three stacked canvas layers need redrawing. Bit flags, shared by the core and the renderer. */
export const LAYER_BACKGROUND = 1; // grid, axes and axis labels
export const LAYER_MAIN = 2; // candles, volume, price line
export const LAYER_OVERLAY = 4; // crosshair, legend, floating labels
export const LAYER_ALL = LAYER_BACKGROUND | LAYER_MAIN | LAYER_OVERLAY;
