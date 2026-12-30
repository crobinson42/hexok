import type { Logger } from '@hexok/logger';
import { Maintenance } from '@hexok/maintenance';
import { RedisMaintenanceSwitch } from '@hexok/maintenance-redis';
import { healthPath } from '#edge/health.js';

/** The `maintenance` script in package.json passes the same key. */
const MAINTENANCE_KEY = 'app-template:maintenance';

/** Starts following the switch in Redis. HTTP wraps its handler with the result, and the worker pauses its work with it. */
export async function startMaintenance(deps: {
  redisUrl: string;
  logger: Logger;
}): Promise<{ maintenance: Maintenance; stop(): Promise<void> }> {
  const logger = deps.logger.child({ component: 'maintenance' });
  const maintenanceSwitch = new RedisMaintenanceSwitch({
    redis: deps.redisUrl,
    key: MAINTENANCE_KEY,
    logger,
  });
  await maintenanceSwitch.start();
  const maintenance = new Maintenance({
    switch: maintenanceSwitch,
    allow: [healthPath],
    logger,
  });
  await maintenance.start();
  return {
    maintenance,
    async stop() {
      await maintenance.stop();
      await maintenanceSwitch.stop();
    },
  };
}
