// Text widths, measured once per (font, text). Bounded, so a changing label (the crosshair price) cannot grow it forever.

export type TextMeter = (font: string, text: string) => number;

const MAX_ENTRIES_PER_FONT = 500;

export function createTextMeter(ctx: CanvasRenderingContext2D): TextMeter {
  const byFont = new Map<string, Map<string, number>>();
  return (font, text) => {
    let widths = byFont.get(font);
    if (widths === undefined) {
      widths = new Map();
      byFont.set(font, widths);
    }
    let width = widths.get(text);
    if (width === undefined) {
      if (widths.size >= MAX_ENTRIES_PER_FONT) widths.clear();
      const previous = ctx.font;
      ctx.font = font;
      width = ctx.measureText(text).width;
      ctx.font = previous;
      widths.set(text, width);
    }
    return width;
  };
}
