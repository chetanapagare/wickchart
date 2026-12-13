// Canvas2D renderer. Depends on the portable core, never on the DOM globals.
export { createRenderer, backingSize } from './renderer';
export type { ConnectionStatus, FrameInput, IntegrityBand, Renderer, RendererLayers, RendererOptions } from './renderer';
export { createScheduler } from './scheduler';
export type { Scheduler, SchedulerDeps } from './scheduler';
export { DARK_THEME, LIGHT_THEME, mergeTheme } from './theme';
export type { Theme } from './theme';
export { computeLayout, measureAxisWidth } from './layout';
export type { Layout, Rect } from './layout';
export { priceDecimals, formatCountdown, formatVolume, formatPercent, formatLegend, getTimeFormatter } from './format';
export type { TimeFormatter } from './format';
export { chooseTimeLabels, createTimeLabels, MIN_LABEL_PX } from './time-axis';
export type { TimeLabels } from './time-axis';
