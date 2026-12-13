import { redactKey } from './redact';

/** The only logging surface the server code uses: a message plus optional structured fields. */
export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export const nullLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

/** Wraps a logger so the message and every field are scrubbed of the API key before they reach it. */
export function redactingLogger(inner: Logger, key?: string): Logger {
  const clean = (meta?: Record<string, unknown>): Record<string, unknown> | undefined => {
    if (meta === undefined) return undefined;
    try {
      return JSON.parse(redactKey(JSON.stringify(meta), key)) as Record<string, unknown>;
    } catch {
      return { meta: '[unserialisable]' }; // logging must never throw into the caller
    }
  };
  const wrap =
    (level: keyof Logger) =>
    (message: string, meta?: Record<string, unknown>): void =>
      inner[level](redactKey(message, key), clean(meta));
  return { debug: wrap('debug'), info: wrap('info'), warn: wrap('warn'), error: wrap('error') };
}
