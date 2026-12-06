import type { Logger } from '@hexok/logger';
import type { MemoryQuarantine } from '@hexok/quarantine';
import { RedisQueue } from '@hexok/queue-redis';

export function createDomainEventsQueue(deps: {
  redis: string;
  logger: Logger;
  quarantine: MemoryQuarantine;
}): RedisQueue {
  return new RedisQueue({
    redis: deps.redis,
    keyPrefix: 'domain:',
    logger: deps.logger,
    quarantine: deps.quarantine,
  });
}
