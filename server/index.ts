import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app';
import { ConfigError, loadConfig } from './config';
import { loadProxySettings, resolveFeedMode } from './settings';

async function main(): Promise<void> {
  let config;
  let settings;
  try {
    config = loadConfig();
    settings = loadProxySettings();
  } catch (err) {
    // Fail fast with a clear message. ConfigError never contains a value.
    console.error(err instanceof ConfigError ? err.message : 'Failed to load configuration');
    process.exit(1);
  }

  // dist/server/index.js -> dist/demo
  const staticRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../demo');
  const app = await buildApp(config, { staticRoot, settings });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      app.log.error('shutdown timed out');
      process.exit(1);
    }, 10_000);
    force.unref();
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    app.log.error({ err: reason }, 'unhandled rejection');
  });
  process.on('uncaughtException', (err) => {
    app.log.fatal({ err }, 'uncaught exception');
    process.exit(1);
  });

  await app.listen({ port: config.PORT, host: config.HOST });
  app.log.info(
    {
      port: config.PORT,
      node: process.version,
      apiKeyConfigured: config.TWELVE_DATA_API_KEY !== undefined,
      feedMode: resolveFeedMode(settings, config.TWELVE_DATA_API_KEY),
      chaos: settings.enableChaos,
    },
    'wickchart server started',
  );
}

void main();
