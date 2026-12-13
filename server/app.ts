import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import type { Config } from './config';

export interface AppOptions {
  /** Directory with the built demo. Omit it to serve the API only (tests). */
  staticRoot?: string;
}

/** The one error shape every route returns. Never contains stack traces or internals. */
export interface ErrorBody {
  error: { code: string; message: string };
}

export async function buildApp(config: Config, options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: { paths: ['req.headers.authorization', 'req.headers.cookie'], remove: true },
          },
    bodyLimit: 16 * 1024,
  });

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
