import type { Logger } from '@hexok/logger';
import { MemoryQuarantine } from '@hexok/quarantine';
import type { RedisQueue } from '@hexok/queue-redis';
import type { RedisScheduleCoordinator } from '@hexok/schedule-coordinator-redis';
import { connectRedis } from '#adapters/redis/redis-client.js';
import { RedisOrganizations } from '#adapters/redis/redis-organizations.js';
import { RedisPosts } from '#adapters/redis/redis-posts.js';
import { RedisSubscribers } from '#adapters/redis/redis-subscribers.js';
import { RedisUsers } from '#adapters/redis/redis-users.js';
import type { LoggerConfig } from '#config/logger-config.js';
import type { RedisConfig } from '#config/redis-config.js';
import { createDomainEventsQueue } from './domain-events-queue.js';
import { createLogger } from './logger.js';
import { createScheduleCoordinator } from './schedule.js';

/** Infrastructure every process shares. Mail and SMS are created by `createChannelDeliveryServices`. */
export type Runtime = {
  /** The Redis every queue and repository uses. */
  redisUrl: string;
  logger: Logger;
  quarantine: MemoryQuarantine;
  posts: RedisPosts;
  subscribers: RedisSubscribers;
  users: RedisUsers;
  organizations: RedisOrganizations;
  domainEventsQueue: RedisQueue;
  scheduleCoordinator: RedisScheduleCoordinator;
  /** Stop the queue and coordinator, then close Redis. */
  stop(): Promise<void>;
};

export async function createRuntime(config: {
  redis: RedisConfig;
  logger: LoggerConfig;
}): Promise<Runtime> {
  const url = config.redis.url;
  const logger = await createLogger(config.logger);
  const quarantine = new MemoryQuarantine();
  const redis = await connectRedis(url);
  const domainEventsQueue = createDomainEventsQueue({
    redis: url,
    logger,
    quarantine,
  });
  const scheduleCoordinator = createScheduleCoordinator({
    redis: url,
    logger,
  });
  return {
    redisUrl: url,
    logger,
    quarantine,
    posts: new RedisPosts({ redis }),
    subscribers: new RedisSubscribers({ redis }),
    users: new RedisUsers({ redis }),
    organizations: new RedisOrganizations({ redis }),
    domainEventsQueue,
    scheduleCoordinator,
    async stop() {
      await scheduleCoordinator.stop();
      await domainEventsQueue.stop();
      await redis.close();
    },
  };
}
