// Per-renderer state shared by the three layer painters. Created once, mutated in place, never reallocated per frame.

import type { Columns } from './lod';
import { createColumns } from './lod';
import type { Layout } from './layout';
import { fontString } from './theme';
import type { Theme } from './theme';
import type { TimeFormatter } from './format';
import type { TimeLabels } from './time-axis';
import { createTimeLabels } from './time-axis';

export interface Fonts {
  /** Price labels. */
  mono: string;
  /** Live price pill and countdown. */
  monoBold: string;
  /** Time labels. */
  text: string;
  textBold: string;
  legend: string;
}

export interface Env {
  theme: Theme;
  fonts: Fonts;
  layout: Layout;
  dpr: number;
  /** Decimals set by `setPriceDecimals`; the axis width is measured for these. */
  decimals: number;
  /** Decimals the last background draw used for labels: `decimals`, or more when the scale is zoomed far in. */
  axisDecimals: number;
  fmt: TimeFormatter;
  labels: TimeLabels;
  columns: Columns;
}

export function createFonts(theme: Theme): Fonts {
  return {
    mono: fontString(theme.fontSize, theme.monoFamily),
    monoBold: fontString(theme.fontSize, theme.monoFamily, true),
    text: fontString(theme.fontSize, theme.fontFamily),
    textBold: fontString(theme.fontSize, theme.fontFamily, true),
    legend: fontString(theme.legendFontSize, theme.monoFamily),
  };
}

export function createEnv(theme: Theme, layout: Layout, fmt: TimeFormatter, decimals: number): Env {
  return { theme, fonts: createFonts(theme), layout, dpr: 1, decimals, axisDecimals: decimals, fmt, labels: createTimeLabels(), columns: createColumns() };
}
