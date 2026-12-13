import { constants as zlibConstants } from 'node:zlib';
import compress from '@fastify/compress';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import type { Config } from './config';
import { ReplaySource } from './feed/replay';
import { TwelveDataSource, type TwelveDataOptions } from './feed/twelvedata';
import type { FeedSource } from './feed/types';
import { attachGateway } from './gateway';
import { HistoryService } from './history';
import { Hub } from './hub';
import { registerRoutes } from './routes';
import { loadProxySettings, resolveFeedMode, type ProxySettings } from './settings';
import { systemClock } from './util/clock';
import { redactingLogger, type Logger } from './util/logger';

export interface AppOptions {
  /** Directory with the built demo. Omit it to serve the API only (tests). */
  staticRoot?: string;
  /** Proxy tunables. Defaults apply when omitted (index.ts passes the validated environment). */
  settings?: ProxySettings;
  /** Replaces the Fastify logger for the proxy internals (tests capture lines here). Still redacted. */
  logger?: Logger;
  /** Test hooks: point the proxy at a fake Twelve Data instead of the real one. */
  upstream?: {
    wsUrl?: string;
    restBase?: string;
    fetch?: typeof fetch;
    feed?: Partial<TwelveDataOptions>;
  };
}

/** The one error shape every route returns. Never contains stack traces or internals. */
export interface ErrorBody {
  error: { code: string; message: string };
}

const fromFastify = (log: FastifyBaseLogger): Logger => ({
  debug: (message, meta) => log.debug(meta ?? {}, message),
  info: (message, meta) => log.info(meta ?? {}, message),
  warn: (message, meta) => log.warn(meta ?? {}, message),
  error: (message, meta) => log.error(meta ?? {}, message),
});

export async function buildApp(config: Config, options: AppOptions = {}): Promise<FastifyInstance> {
  const settings = options.settings ?? loadProxySettings({});
  const key = config.TWELVE_DATA_API_KEY;
  const mode = resolveFeedMode(settings, key);

  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: { paths: ['req.headers.authorization', 'req.headers.cookie'], remove: true },
          },
    bodyLimit: 16 * 1024,
    // Behind Render's proxy every request would otherwise appear to come from the proxy's IP.
    // Trust exactly the nearest N hops: request.ip becomes the address the last trusted proxy appended.
    trustProxy: settings.trustProxyHops > 0 ? (_address: string, hop: number) => hop < settings.trustProxyHops : false,
  });
  // Every line the proxy internals log is scrubbed of the API key on the way out.
  const log = redactingLogger(options.logger ?? fromFastify(app.log), key);

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'self'"],
        formAction: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });

  // gzip/brotli. Brotli's default quality (11) takes seconds for a 500 KB history page; 4 is fast and still small.
  await app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ['br', 'gzip'],
    brotliOptions: { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } },
  });

  // Per-IP token bucket. Not global: only the routes that opt in (/api/history) are limited.
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) =>
      Object.assign(new Error(`Too many requests, retry in ${context.after}`), { statusCode: context.statusCode, code: 'rate_limited' }),
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    if (status >= 500) request.log.error({ err: error }, 'request failed');
    const body: ErrorBody = {
      error:
        status >= 500
          ? { code: 'internal_error', message: 'Internal server error' }
          : { code: error.code ?? 'bad_request', message: error.message },
    };
    return reply.status(status).send(body);
  });

  app.setNotFoundHandler((_request, reply) => {
    const body: ErrorBody = { error: { code: 'not_found', message: 'Not found' } };
    return reply.status(404).send(body);
  });

  app.get('/healthz', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { status: 'ok', uptimeSec: Math.round(process.uptime()) };
  });

  // --- the proxy: history (REST) and the hub + gateway (WebSocket) -----------------------------------------------
  const history = new HistoryService({
    mode,
    apiKey: key,
    baseUrl: options.upstream?.restBase,
    fetch: options.upstream?.fetch,
    cacheMax: settings.historyCacheMax,
    log,
  });

  let feed: FeedSource;
  if (mode === 'replay') {
    log.info('feed mode: replay (simulated ticks and history)', { reason: settings.feedMode === 'replay' ? 'FEED_MODE=replay' : 'no API key' });
    feed = new ReplaySource({ clock: systemClock, seed: settings.replaySeed, priceHint: (symbol) => history.lastKnownPrice(symbol) });
  } else {
    const wsBase = options.upstream?.wsUrl ?? 'wss://ws.twelvedata.com/v1/quotes/price';
    feed = new TwelveDataSource({ url: `${wsBase}?apikey=${encodeURIComponent(key!)}`, key, log, ...options.upstream?.feed });
  }

  const hub = new Hub(feed, {
    graceMs: settings.unsubscribeGraceMs,
    maxUpstreamSymbols: settings.maxUpstreamSymbols,
    maxSubscriptionsPerClient: settings.maxSubscriptionsPerConnection,
    allowlist: settings.symbolAllowlist,
  });
  const gateway = attachGateway(app.server, {
    hub,
    log,
    allowedOrigins: settings.allowedOrigins,
    maxConnectionsPerIp: settings.maxConnectionsPerIp,
    trustProxyHops: settings.trustProxyHops,
    enableChaos: settings.enableChaos,
  });
  registerRoutes(app, { history, hub, allowlist: settings.symbolAllowlist, rateLimitPerMin: settings.rateLimitPerMin });

  // Lifecycle: start the feed when the server is ready; on shutdown close the sockets BEFORE the HTTP server
  // (an open WebSocket would keep server.close() waiting), then stop the feed and every timer.
  app.addHook('onReady', async () => hub.start());
  app.addHook('preClose', async () => gateway.close());
  app.addHook('onClose', async () => hub.stop());

  if (options.staticRoot) {
    await app.register(fastifyStatic, {
      root: options.staticRoot,
      cacheControl: false,
      // Bundles are not fingerprinted yet, so always revalidate (ETag) instead of caching blindly.
      setHeaders: (res) => {
        res.header('Cache-Control', 'no-cache');
      },
    });
  }

  return app;
}
