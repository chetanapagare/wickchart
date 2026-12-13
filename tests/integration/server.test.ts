import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/app';
import { loadConfig } from '../../server/config';

let app: FastifyInstance;
let staticRoot: string;

beforeAll(async () => {
  staticRoot = mkdtempSync(join(tmpdir(), 'wickchart-static-'));
  writeFileSync(join(staticRoot, 'index.html'), '<!doctype html><title>wickchart</title>');
  app = await buildApp(loadConfig({ NODE_ENV: 'test' }), { staticRoot });
  app.get('/__boom', async () => {
    throw new Error('secret internal detail');
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  rmSync(staticRoot, { recursive: true, force: true });
});

describe('server skeleton', () => {
  it('GET /healthz returns ok and is never cached', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok' });
    expect(res.headers['cache-control']).toContain('no-store');
  });

  it('serves the built demo from the static root', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('<title>wickchart</title>');
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  it('returns the uniform error shape for unknown paths', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } });
  });

  it('never leaks internals when a handler throws', async () => {
    const res = await app.inject({ method: 'GET', url: '/__boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: { code: 'internal_error', message: 'Internal server error' } });
    expect(res.body).not.toContain('secret internal detail');
    expect(res.body).not.toMatch(/\bat\s.+\(.+:\d+:\d+\)/);
  });

  it('sets security headers and a strict CSP', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rejects path traversal out of the static root', async () => {
    const res = await app.inject({ method: 'GET', url: '/..%2f..%2fpackage.json' });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).not.toContain('"name": "wickchart"');
  });
});
