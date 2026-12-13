// Smoke test for a running instance (local or production).
// Usage: node scripts/smoke.mjs <baseUrl>      e.g. node scripts/smoke.mjs https://wickchart.onrender.com
// Exits non-zero if any check fails. Each request may take up to 90 s so a cold start on free hosting passes.
const base = (process.argv[2] ?? process.env.SMOKE_URL ?? '').replace(/\/+$/, '');
if (!/^https?:\/\/[^/]+/.test(base)) {
  console.error('Usage: node scripts/smoke.mjs <baseUrl>   (e.g. http://localhost:8080)');
  process.exit(2);
}

const get = (path) => fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(90_000) });
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

let failed = 0;
async function check(name, fn) {
  const t0 = performance.now();
  try {
    await fn();
    console.log(`PASS  ${name} (${Math.round(performance.now() - t0)} ms)`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL  ${name}: ${err.message}`);
  }
}

await check('GET /healthz is 200 with status ok and no-store', async () => {
  const res = await get('/healthz');
  assert(res.status === 200, `status ${res.status}`);
  assert((await res.json()).status === 'ok', 'body.status is not "ok"');
  assert((res.headers.get('cache-control') ?? '').includes('no-store'), 'missing Cache-Control: no-store');
});

await check('GET / serves the demo page', async () => {
  const res = await get('/');
  assert(res.status === 200, `status ${res.status}`);
  assert((res.headers.get('content-type') ?? '').includes('text/html'), 'not HTML');
  assert((await res.text()).includes('<title>wickchart</title>'), 'title not found');
});

await check('GET /wickchart.js serves the script-tag build', async () => {
  const res = await get('/wickchart.js');
  assert(res.status === 200, `status ${res.status}`);
  assert((res.headers.get('content-type') ?? '').includes('javascript'), 'not JavaScript');
});

await check('security headers are present', async () => {
  const res = await get('/');
  assert((res.headers.get('content-security-policy') ?? '').includes("default-src 'self'"), 'CSP missing or weak');
  assert(res.headers.get('x-content-type-options') === 'nosniff', 'missing nosniff');
  assert(res.headers.get('x-powered-by') === null, 'x-powered-by is exposed');
});

await check('unknown path returns the uniform 404 error', async () => {
  const res = await get('/definitely-not-here');
  assert(res.status === 404, `status ${res.status}`);
  const body = await res.json();
  assert(body?.error?.code === 'not_found', 'error.code is not "not_found"');
  assert(!JSON.stringify(body).includes('stack'), 'response mentions a stack');
});

console.log(failed === 0 ? `\nall checks passed against ${base}` : `\n${failed} check(s) failed against ${base}`);
process.exit(failed === 0 ? 0 : 1);
