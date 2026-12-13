/** One symbol, optionally with a quote part: BTC/USD, BRK.B, EUR-USD, AAPL. */
export const SYMBOL_PATTERN = /^[A-Za-z0-9]{1,15}([/.:_-][A-Za-z0-9]{1,15})?$/;

export type SymbolCheck = { ok: true; symbol: string } | { ok: false; reason: 'invalid_symbol' | 'symbol_not_allowed' };

/** "btc/usd, ETH/USD" -> Set{"BTC/USD","ETH/USD"}. Undefined when nothing usable is configured. */
export function parseSymbolList(csv: string | undefined): Set<string> | undefined {
  const items = (csv ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s !== '');
  return items.length > 0 ? new Set(items) : undefined;
}

/** Validates the shape, upper-cases (Twelve Data symbols are upper case), then applies the optional allowlist. */
export function checkSymbol(raw: string, allowlist?: ReadonlySet<string>): SymbolCheck {
  if (!SYMBOL_PATTERN.test(raw)) return { ok: false, reason: 'invalid_symbol' };
  const symbol = raw.toUpperCase();
  if (allowlist && !allowlist.has(symbol)) return { ok: false, reason: 'symbol_not_allowed' };
  return { ok: true, symbol };
}
