import { z } from 'zod';

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Optional until the live gateway lands (M2). Format-checked so a typo fails at startup.
  TWELVE_DATA_API_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{32}$/, 'must be 32 hexadecimal characters')
    .optional(),
});

export type Config = z.infer<typeof schema>;

/** Validates the environment once, at startup. Throws a ConfigError that never contains a value. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // An empty string (for example a copied .env.example) counts as unset.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ''));
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    // Field names and rules only: values may be secrets.
    const lines = result.error.issues.map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`);
    throw new ConfigError(`Invalid configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}
