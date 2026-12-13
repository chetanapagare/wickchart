// Everything the renderer paints with. Colours are CSS strings, sizes are CSS px.

export interface Theme {
  background: string;
  grid: string;
  axisBorder: string;
  axisText: string;
  up: string;
  down: string;
  wickUp: string;
  wickDown: string;
  /** Rising bodies are drawn as outlines, so up and down differ by shape and not only by colour. */
  hollowUp: boolean;
  crosshair: string;
  labelBackground: string;
  labelText: string;
  /** Text on the coloured live-price pill. */
  priceLabelText: string;
  /** Live price line while the last close equals the previous close. */
  priceLine: string;
  /** Translucent. */
  volumeUp: string;
  volumeDown: string;
  gapMarker: string;
  repairedMarker: string;
  liveHighlight: string;
  staleBand: string;
  reconnectBand: string;
  legendText: string;
  /** Plate behind the legend, the feed badge and the integrity legend. */
  legendBackground: string;
  statusLive: string;
  statusReconnecting: string;
  statusStale: string;
  statusDown: string;
  statusSimulated: string;
  fontFamily: string;
  /** Numbers (prices, legend, countdown): digits have equal width, so labels stay aligned. */
  monoFamily: string;
  fontSize: number;
  legendFontSize: number;
  timeAxisHeight: number;
}

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const MONO = "'SF Mono', 'Roboto Mono', Menlo, Consolas, 'Liberation Mono', monospace";

export const DARK_THEME: Theme = {
  background: '#131722',
  grid: 'rgba(255, 255, 255, 0.06)',
  axisBorder: '#363a45',
  axisText: '#b2b5be',
  up: '#26a69a',
  down: '#ef5350',
  wickUp: '#26a69a',
  wickDown: '#ef5350',
  hollowUp: false,
  crosshair: '#9598a1',
  labelBackground: '#363a45',
  labelText: '#ffffff',
  priceLabelText: '#131722',
  priceLine: '#9598a1',
  volumeUp: 'rgba(38, 166, 154, 0.35)',
  volumeDown: 'rgba(239, 83, 80, 0.35)',
  gapMarker: '#ffca28',
  repairedMarker: '#4fc3f7',
  liveHighlight: 'rgba(255, 255, 255, 0.05)',
  staleBand: 'rgba(158, 158, 158, 0.16)',
  reconnectBand: 'rgba(255, 152, 0, 0.16)',
  legendText: '#d1d4dc',
  legendBackground: 'rgba(19, 23, 34, 0.75)',
  statusLive: '#26a69a',
  statusReconnecting: '#ff9800',
  statusStale: '#bdbdbd',
  statusDown: '#ef5350',
  statusSimulated: '#b388ff',
  fontFamily: FONT,
  monoFamily: MONO,
  fontSize: 11,
  legendFontSize: 12,
  timeAxisHeight: 26,
};

export const LIGHT_THEME: Theme = {
  ...DARK_THEME,
  background: '#ffffff',
  grid: 'rgba(0, 0, 0, 0.07)',
  axisBorder: '#d1d4dc',
  axisText: '#434651',
  up: '#0a7c6a',
  down: '#d32f3c',
  wickUp: '#0a7c6a',
  wickDown: '#d32f3c',
  crosshair: '#5d606b',
  labelBackground: '#434651',
  labelText: '#ffffff',
  priceLabelText: '#ffffff',
  priceLine: '#5d606b',
  volumeUp: 'rgba(10, 124, 106, 0.3)',
  volumeDown: 'rgba(211, 47, 60, 0.3)',
  gapMarker: '#a35f00',
  repairedMarker: '#0b63a8',
  liveHighlight: 'rgba(0, 0, 0, 0.04)',
  staleBand: 'rgba(120, 120, 120, 0.14)',
  reconnectBand: 'rgba(230, 120, 0, 0.14)',
  legendText: '#131722',
  legendBackground: 'rgba(255, 255, 255, 0.8)',
  statusLive: '#0a7c6a',
  statusReconnecting: '#b35900',
  statusStale: '#616161',
  statusDown: '#d32f3c',
  statusSimulated: '#6a3fc4',
};

/**
 * `partial` laid over `base`. Changing `up` or `down` alone also recolours the wicks of that side,
 * unless the same call sets `wickUp` or `wickDown`.
 */
export function mergeTheme(base: Theme, partial: Partial<Theme> = {}): Theme {
  const merged: Theme = { ...base, ...partial };
  if (partial.up !== undefined && partial.wickUp === undefined) merged.wickUp = partial.up;
  if (partial.down !== undefined && partial.wickDown === undefined) merged.wickDown = partial.down;
  return merged;
}

/** A CSS font shorthand, for example `bold 11px Menlo, monospace`. */
export function fontString(size: number, family: string, bold = false): string {
  return `${bold ? 'bold ' : ''}${size}px ${family}`;
}
