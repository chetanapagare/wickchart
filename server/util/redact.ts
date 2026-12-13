/**
 * Every log line and error message passes through here before it leaves the process.
 * Twelve Data takes the key as ?apikey=..., so any URL we print could contain it.
 */
export function redactKey(text: string, key?: string): string {
  let out = text.replace(/apikey=[^&\s"']*/gi, 'apikey=***');
  if (key) out = out.split(key).join('***');
  return out;
}

/** The message of an error, redacted. Never the stack (stacks can embed URLs). */
export function redactError(err: unknown, key?: string): string {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : 'unknown error';
  return redactKey(message, key);
}
