import { pathToFileURL } from 'node:url';
import { JsonLineLogger } from '@hexok/logger';
import { Maintenance, MemoryMaintenanceSwitch } from '@hexok/maintenance';
import { serve } from 'srvx';
import type { Env } from '#config/env.js';
import { httpConfig } from '#config/http-config.js';
import { healthPath, healthResponse } from '#edge/health.js';
import { onShutdown } from './shutdown.js';

/**
 * Stands in for HTTP while the application or Redis is stopped. It answers 503, and passes the health check.
 * It reads `PORT` and nothing else, so it starts when nothing else can.
 */
export async function main(env: Env): Promise<void> {
  const { port } = httpConfig(env);
  const logger = new JsonLineLogger();
  const maintenance = new Maintenance({
    switch: new MemoryMaintenanceSwitch({ active: true, notice: {} }),
    allow: [healthPath],
    logger,
  });
  await maintenance.start();
  const server = serve({
    port,
    // Only the health check and CORS preflights reach this handler.
    fetch: maintenance.fetch(healthResponse),
    gracefulShutdown: false,
    silent: true,
  });
  onShutdown(logger, async () => {
    await server.close();
    await maintenance.stop();
  });
  await server.ready();
  logger.info('http listening, maintenance only', { url: server.url });
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.env).catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
