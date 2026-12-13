// Fails the build if the Twelve Data key, or anything key-shaped, ends up in build output.
// Never prints a match: only file names and reasons.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

const KEY_SHAPE = /\b[0-9a-fA-F]{32}\b/;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

/**
 * - The exact configured key must not appear anywhere in dist/.
 * - Nothing key-shaped (32 hex characters) may appear in the browser-facing output, dist/demo.
 */
export function scanForSecrets({ distDir = 'dist', key = process.env.TWELVE_DATA_API_KEY } = {}) {
  if (!existsSync(distDir)) return [];
  const clientDir = join(distDir, 'demo');
  const findings = [];
  for (const file of walk(distDir)) {
    const text = readFileSync(file, 'utf8');
    const inClient = !relative(clientDir, file).startsWith('..');
    if (key && text.includes(key)) findings.push({ file, reason: 'contains the configured API key' });
    else if (inClient && KEY_SHAPE.test(text)) findings.push({ file, reason: 'contains a key-shaped string (32 hex characters)' });
  }
  return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const findings = scanForSecrets();
  for (const f of findings) console.error(`SECRET CHECK FAILED: ${f.file}: ${f.reason}`);
  console.log(findings.length ? 'secret scan failed' : 'secret scan clean');
  process.exit(findings.length ? 1 : 0);
}
