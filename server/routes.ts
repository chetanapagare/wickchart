import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Hub } from './hub';
import { HistoryError, INTERVALS } from './history-normalize';
import type { HistoryService } from './history';
import { checkSymbol, SYMBOL_PATTERN } from './util/symbols';

export interface RoutesDeps {
  history: HistoryService;
  hub: Hub;
  allowlist: ReadonlySet<string> | undefined;
  rateLimitPerMin: number;
}

/** Query of GET /api/history. `.strict()`: an unknown parameter is an error, not silently ignored. */
const historyQuery = z
  .object({
    symbol: z.string().regex(SYMBOL_PATTERN),
    interval: z.enum(INTERVALS),
    end: z.coerce.number().int().positive().max(4_102_444_800).optional(),
    limit: z.coerce.number().int().min(1).max(5000).default(500),
  })
  .strict();

/** The one error body every route returns. */
function sendError(reply: FastifyReply, status: number, code: string, message: string, retryAfterSec?: number): FastifyReply {
  if (retryAfterSec !== undefined) reply.header('Retry-After', String(retryAfterSec));
  return reply.code(status).send({ error: { code, message } });
}

/** If-None-Match may list several tags and may be weak (W/"..."). Compare by opaque tag. */
function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((candidate) => {
    const tag = candidate.trim().replace(/^W\//, '');
    return tag === '*' || tag === etag;
  });
}

export function registerRoutes(app: FastifyInstance, deps: RoutesDeps): void {
  app.get('/readyz', async (_request, reply) => {
    const ready = deps.hub.upstream === 'live'; // the simulated feed reports live too
    reply.header('Cache-Control', 'no-store');
    return reply.code(ready ? 200 : 503).send({ status: ready ? 'ready' : 'not_ready', upstream: deps.hub.upstream, source: deps.hub.source });
  });

  app.get(
    '/api/history',
    { config: { rateLimit: { max: deps.rateLimitPerMin, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const parsed = historyQuery.safeParse(request.query);
      if (!parsed.success) {
        // Field names only (never echo values back), and unknown parameters are summarised.
        const known = new Set(Object.keys(historyQuery.shape));
        const fields = new Set<string>();
        for (const issue of parsed.error.issues) {
          const field = String(issue.path[0] ?? '');
          fields.add(known.has(field) ? field : 'unknown parameter');
        }
        return sendError(reply, 400, 'invalid_query', `Invalid query: ${[...fields].join(', ')}`);
      }
      const { symbol: rawSymbol, interval, end, limit } = parsed.data;
      const check = checkSymbol(rawSymbol, deps.allowlist);
      if (!check.ok) return sendError(reply, check.reason === 'symbol_not_allowed' ? 403 : 400, check.reason, 'Symbol not allowed');

      try {
        const { body, etag } = await deps.history.get({ symbol: check.symbol, interval, limit, ...(end !== undefined && { end }) });
        reply.header('ETag', etag);
        // Stale answers must not be cached downstream; older pages never change; the newest page is revalidated (cheap via ETag).
        reply.header('Cache-Control', body.stale ? 'no-store' : end !== undefined ? 'public, max-age=60' : 'no-cache');
        if (etagMatches(request.headers['if-none-match'], etag)) return reply.code(304).send();
        return reply.send(body);
      } catch (error) {
        if (error instanceof HistoryError) return sendError(reply, error.status, error.code, error.message, error.retryAfterSec);
        throw error; // anything unexpected goes to the generic 500 handler (no details leak)
      }
    },
  );
}
