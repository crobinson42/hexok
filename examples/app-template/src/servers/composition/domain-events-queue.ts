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
    // A handler that is down longer loses the events it missed.
    keepUnfinishedFor: { days: 7 },
    keyPrefix: 'domain:',
    logger: deps.logger,
    quarantine: deps.quarantine,
  });
}
