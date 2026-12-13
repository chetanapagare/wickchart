# wickchart

A lean, framework-agnostic charting library built from scratch (Canvas2D and strict TypeScript), plus a thin Node proxy that keeps the Twelve Data API key on the server. Built solo for the Twelve Data hackathon.

**Live demo:** https://wickchart.onrender.com/

The chart handles live history, duplicate and out-of-order ticks, reconnect/resync, missing intervals, pan/zoom/pinch, keyboard input, and time-anchored timeframe switching. Its two original features are an integrity layer for gaps/reconnects/repairs and focus-anchored timeframe changes.

## Review materials

- [Locked build prompt](docs/spec/build_prompt_locked.md) — the authoritative requirements and judging criteria.
- [Demo architecture slide](docs/demo-slides.html) — local, non-deployed cheat sheet for the final demo.

## Quick start

```bash
npm install
cp .env.example .env   # put your Twelve Data key in .env; never commit it
npm run dev            # build, then serve on http://localhost:8080
```

Needs Node 22.9 or newer.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Build, then serve on http://localhost:8080 (loads `.env` if present) |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run typecheck` | Type-check everything, then type-check `src/core` again with no DOM or Node typings |
| `npm run check` | Typecheck, tests, build |
| `npm run test:e2e` | Build and run the Playwright browser suite |
| `npm run load-test` | Run 500 WebSocket clients against a local replay server |
| `npm run smoke -- <url>` | Smoke-test a running instance (local or production) |
| `npm run probe` | Probe the Twelve Data feed and write fixtures to `tests/fixtures/` (uses the key) |

## Layout

```
src/core/     portable chart logic, no DOM (enforced by tests and a separate tsc build)
src/index.ts  public entry of the library
server/       Fastify proxy, history route, WebSocket fan-out and replay feed
demo/         main demo, script-tag, iframe, TypeScript and cleanup examples
scripts/      build, secret scan, smoke test, feed probe
tests/        unit, property, integration and browser tests
docs/         spec, decisions, research and Flutter porting notes
```

## Integration examples

- [Script-tag page](demo/integration.html) uses the IIFE build with no framework.
- [Embedded page](demo/embed.html) loads the chart in a same-origin iframe.
- [TypeScript example](demo/typescript-example.ts) uses the public API, history REST, and live WebSocket.
- [Cleanup proof](demo/cleanup.html) is used by the 500-cycle E2E test.

The public browser API is exported from `src/index.ts`: `createChart`, `createChartCore`, chart types, integrity tracking, themes, and gesture/input types.

## Deploy (Render)

1. Push the repo to GitHub.
2. In the Render dashboard choose New, then Blueprint, and select the repo. It reads `render.yaml`.
3. Set `TWELVE_DATA_API_KEY` in the Render dashboard.
4. After every deploy run `npm run smoke -- https://<your-service>.onrender.com`.

The free plan sleeps after about 15 minutes idle. Use a paid plan for the live demo.

## Verification

- 915 unit/integration tests
- 17 Playwright tests, including touch/pinch and 500× cleanup
- Production build and key-leak scan
- Production smoke test
- 500 WebSocket clients: 1,000 ticks delivered in 1.914 seconds; p50 20 ms, p95 50 ms, max 56 ms

The load result is from the local replay server on this machine. Run `npm run load-test` to reproduce it.

## Security notes

- The API key lives only in the server's environment. `npm run build` fails if the key, or anything key-shaped, appears in the browser output.
- Errors never include stack traces or internals, and responses carry a strict Content Security Policy.
- The browser receives only normalized chart data; the Twelve Data key never enters browser output.
