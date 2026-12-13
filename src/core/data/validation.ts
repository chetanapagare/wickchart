/** Result of checking untrusted input. `reason` is safe to show: it never echoes the input. */
export type Validation = { ok: true } | { ok: false; reason: string };

const OK: Validation = { ok: true };
const fail = (reason: string): Validation => ({ ok: false, reason });
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Checks a live tick coming from the host page or the proxy. Never throws. */
export function validateTick(input: unknown): Validation {
  if (typeof input !== 'object' || input === null) return fail('tick must be an object');
  const t = input as Record<string, unknown>;
  if (typeof t.symbol !== 'string' || t.symbol.length === 0) return fail('symbol must be a non-empty string');
  if (!isFiniteNumber(t.time) || t.time < 0) return fail('time must be finite epoch milliseconds >= 0');
  if (!isFiniteNumber(t.price) || t.price <= 0) return fail('price must be a finite number > 0');
  if (t.seq !== undefined && !(isFiniteNumber(t.seq) && Number.isInteger(t.seq) && t.seq >= 0)) {
    return fail('seq must be a non-negative integer');
  }
  if (t.rt !== undefined && !isFiniteNumber(t.rt)) return fail('rt must be a finite number');
  return OK;
}

/** Checks a candle: finite positive prices, high >= open/close/low, low <= open/close, volume >= 0. */
export function validateBar(input: unknown): Validation {
  if (typeof input !== 'object' || input === null) return fail('bar must be an object');
  const b = input as Record<string, unknown>;
  if (!isFiniteNumber(b.time) || b.time < 0) return fail('time must be finite epoch seconds >= 0');
  const { open, high, low, close } = b;
  if (!isFiniteNumber(open) || open <= 0) return fail('open must be a finite number > 0');
  if (!isFiniteNumber(high) || high <= 0) return fail('high must be a finite number > 0');
  if (!isFiniteNumber(low) || low <= 0) return fail('low must be a finite number > 0');
  if (!isFiniteNumber(close) || close <= 0) return fail('close must be a finite number > 0');
  if (high < low) return fail('high must not be below low');
  if (high < open || high < close) return fail('high must not be below open or close');
  if (low > open || low > close) return fail('low must not be above open or close');
  if (b.volume !== undefined && (!isFiniteNumber(b.volume) || b.volume < 0)) {
    return fail('volume must be a finite number >= 0');
  }
  return OK;
}
