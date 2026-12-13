// Device-pixel helpers. Layers draw in CSS px under a dpr transform, so a value that is a whole
// number of device pixels draws crisp edges. Snapping uses the same dpr as the transform.

/** Nearest device-pixel boundary, in CSS px. Use for box edges. */
export function snap(css: number, dpr: number): number {
  return Math.round(css * dpr) / dpr;
}

/** Line width in device px: whole, at least 1 (a 1 CSS px line on a 2x screen is 2 device px). */
export function lineDevicePx(dpr: number): number {
  return Math.max(1, Math.floor(dpr));
}

/** Line width in CSS px for `ctx.lineWidth`: a whole number of device px. */
export function lineWidth(dpr: number): number {
  return lineDevicePx(dpr) / dpr;
}

/** Position for a line of `lineWidth(dpr)`: centred on a device pixel (odd width) or on a pixel boundary (even width), so it stays crisp. */
export function snapLine(css: number, dpr: number): number {
  const odd = lineDevicePx(dpr) % 2 === 1;
  return (odd ? Math.floor(css * dpr) + 0.5 : Math.round(css * dpr)) / dpr;
}

/** Canvas backing-store size for a CSS size: whole device pixels, at least 1. The platform assigns it once per resize. */
export function backingSize(cssWidth: number, cssHeight: number, dpr: number): { width: number; height: number } {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return { width: Math.max(1, Math.round(cssWidth * ratio)), height: Math.max(1, Math.round(cssHeight * ratio)) };
}

/** Candle body and wick widths in whole device px. Same parity, so the wick sits exactly in the middle of the body. */
export function candleWidths(barSpacingCss: number, dpr: number): { body: number; wick: number } {
  const wick = lineDevicePx(dpr);
  let body = Math.max(wick, Math.floor(barSpacingCss * dpr * 0.75));
  if ((body - wick) % 2 !== 0) body -= 1;
  return { body, wick };
}
