import { describe, expect, it } from 'vitest';
import { DARK_THEME, LIGHT_THEME, fontString, mergeTheme } from '../../../src/render/theme';
import type { Theme } from '../../../src/render/theme';

function luminance(hex: string): number {
  const channel = (i: number): number => {
    const v = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe.each([
  ['dark', DARK_THEME],
  ['light', LIGHT_THEME],
])('%s theme contrast (WCAG)', (_name, theme: Theme) => {
  it('text is at least 4.5:1 on its background', () => {
    expect(contrast(theme.axisText, theme.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.legendText, theme.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.labelText, theme.labelBackground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.priceLabelText, theme.up)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.priceLabelText, theme.down)).toBeGreaterThanOrEqual(4.5);
  });

  it('candles, markers and status colours are at least 3:1 on the background', () => {
    for (const colour of [theme.up, theme.down, theme.crosshair, theme.gapMarker, theme.repairedMarker, theme.statusLive, theme.statusReconnecting, theme.statusStale, theme.statusDown, theme.statusSimulated]) {
      expect(contrast(colour, theme.background)).toBeGreaterThanOrEqual(3);
    }
  });

  it('offers a non-colour cue for direction (hollow rising bodies) as an option', () => {
    expect(typeof theme.hollowUp).toBe('boolean');
    expect(mergeTheme(theme, { hollowUp: true }).hollowUp).toBe(true);
  });
});

describe('mergeTheme', () => {
  it('overlays a partial theme without touching the base', () => {
    const merged = mergeTheme(DARK_THEME, { background: '#000000', fontSize: 13 });
    expect(merged.background).toBe('#000000');
    expect(merged.fontSize).toBe(13);
    expect(merged.grid).toBe(DARK_THEME.grid);
    expect(DARK_THEME.background).toBe('#131722');
  });

  it('recolours the wicks with up and down unless they are set explicitly', () => {
    expect(mergeTheme(DARK_THEME, { up: '#00ff00' }).wickUp).toBe('#00ff00');
    expect(mergeTheme(DARK_THEME, { down: '#ff0000' }).wickDown).toBe('#ff0000');
    expect(mergeTheme(DARK_THEME, { up: '#00ff00', wickUp: '#ffffff' }).wickUp).toBe('#ffffff');
    expect(mergeTheme(DARK_THEME).wickUp).toBe(DARK_THEME.up);
  });

  it('builds font shorthands', () => {
    expect(fontString(11, 'Menlo, monospace')).toBe('11px Menlo, monospace');
    expect(fontString(11, 'Menlo, monospace', true)).toBe('bold 11px Menlo, monospace');
  });
});
