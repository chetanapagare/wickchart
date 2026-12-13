# wickchart

A lean, framework-agnostic charting library built from scratch (Canvas2D, TypeScript, no runtime dependencies in the core), plus a thin Node proxy that keeps the Twelve Data API key on the server. Built solo for the Twelve Data hackathon.

**Status: M0 (skeleton).** The build chain, tests and a deployable server with `/healthz` and a static demo page exist. The chart itself is not built yet. The plan is in [docs/spec/build_prompt_locked.md](docs/spec/build_prompt_locked.md) and the reasons behind each choice are in [docs/DECISIONS.md](docs/DECISIONS.md).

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
| `npm run smoke -- <url>` | Smoke-test a running instance (local or production) |
| `npm run probe` | Probe the Twelve Data feed and write fixtures to `tests/fixtures/` (uses the key) |

## Layout

```
src/core/     portable chart logic, no DOM (enforced by a test and by tsc)
src/index.ts  public entry of the library
server/       Fastify proxy: config, health check, static demo
demo/         demo page, built like a user of the library would
scripts/      build, secret scan, smoke test, feed probe
tests/        unit and integration tests (property and e2e tests arrive in later milestones)
docs/         spec, DECISIONS, RESEARCH
```

## Deploy (Render)

1. Push the repo to GitHub.
2. In the Render dashboard choose New, then Blueprint, and select the repo. It reads `render.yaml`.
3. Set `TWELVE_DATA_API_KEY` when prompted. It can stay empty until the live feed lands.
4. After every deploy run `npm run smoke -- https://<your-service>.onrender.com`.

The free plan sleeps after about 15 minutes idle. Use a paid plan for the live demo.

## Security notes

- The API key lives only in the server's environment. `npm run build` fails if the key, or anything key-shaped, appears in the browser output.
- Errors never include stack traces or internals, and responses carry a strict Content Security Policy.
