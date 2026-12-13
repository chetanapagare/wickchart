import { describe, expect, it } from 'vitest';
import { checkSymbol, parseSymbolList } from '../../../server/util/symbols';

describe('checkSymbol', () => {
  it('accepts the usual Twelve Data shapes and upper-cases them', () => {
    for (const [input, expected] of [
      ['BTC/USD', 'BTC/USD'],
      ['aapl', 'AAPL'],
      ['BRK.B', 'BRK.B'],
      ['eur-usd', 'EUR-USD'],
      ['A', 'A'],
    ] as const) {
      expect(checkSymbol(input)).toEqual({ ok: true, symbol: expected });
    }
  });

  it('rejects anything outside the pattern', () => {
    for (const bad of ['', ' ', 'BTC USD', 'BTC//USD', '../etc', 'A'.repeat(16), 'BTC/USD/X', '<script>', 'BTC/USD\n', "a'b", 'é']) {
      expect(checkSymbol(bad)).toEqual({ ok: false, reason: 'invalid_symbol' });
    }
  });

  it('enforces an allowlist (case-insensitively) when one is configured', () => {
    const allow = parseSymbolList('btc/usd, ETH/USD ,,');
    expect(allow).toEqual(new Set(['BTC/USD', 'ETH/USD']));
    expect(checkSymbol('btc/usd', allow)).toEqual({ ok: true, symbol: 'BTC/USD' });
    expect(checkSymbol('AAPL', allow)).toEqual({ ok: false, reason: 'symbol_not_allowed' });
  });

  it('treats an empty or missing list as "no allowlist"', () => {
    expect(parseSymbolList(undefined)).toBeUndefined();
    expect(parseSymbolList(' , ')).toBeUndefined();
  });
});
