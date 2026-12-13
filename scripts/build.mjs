// Builds the library bundles, the demo and the server into dist/.
// Usage: node scripts/build.mjs   (or: npm run build)
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { scanForSecrets } from './check-secrets.mjs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/demo', { recursive: true });

const common = { bundle: true, sourcemap: true, logLevel: 'info' };
const browser = { ...common, platform: 'browser', target: 'es2022' };

await Promise.all([
  // Library, script-tag build: exposes the global `Wickchart`.
  build({ ...browser, entryPoints: ['src/index.ts'], outfile: 'dist/demo/wickchart.js', format: 'iife', globalName: 'Wickchart', minify: true }),
  // Library, ES module build.
  build({ ...browser, entryPoints: ['src/index.ts'], outfile: 'dist/demo/wickchart.esm.js', format: 'esm' }),
  // Demo page script.
  build({ ...browser, entryPoints: ['demo/main.ts'], outfile: 'dist/demo/demo.js', format: 'iife', minify: true }),
  // Runnable TypeScript integration example.
  build({ ...browser, entryPoints: ['demo/typescript-example.ts'], outfile: 'dist/demo/typescript-example.js', format: 'iife', minify: true }),
  // Plain script-tag integration page.
  build({ ...browser, entryPoints: ['demo/integration.ts'], outfile: 'dist/demo/integration.js', format: 'iife', minify: true }),
  // Server: dependencies stay external and come from node_modules.
  build({ ...common, platform: 'node', target: 'node22', entryPoints: ['server/index.ts'], outfile: 'dist/server/index.js', format: 'esm', packages: 'external' }),
]);

cpSync('demo/index.html', 'dist/demo/index.html');
cpSync('demo/style.css', 'dist/demo/style.css');
cpSync('demo/embed.html', 'dist/demo/embed.html');
cpSync('demo/integration.html', 'dist/demo/integration.html');
cpSync('demo/cleanup.html', 'dist/demo/cleanup.html');
cpSync('demo/typescript.html', 'dist/demo/typescript.html');

const findings = scanForSecrets();
if (findings.length > 0) {
  for (const f of findings) console.error(`SECRET CHECK FAILED: ${f.file}: ${f.reason}`);
  process.exit(1);
}
console.log('build ok, secret scan clean');
