import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  vi,
} from 'vitest';
import { hasDocker, RedisFailover } from './failover.js';

/** How often `@hexok/ioredis-lifecycle` asks Redis for its role. */
const CHECK_MS = 30_000;

export interface FailoverContext {
  /** A new primary and replica for each test. */
  readonly redis: RedisFailover;
  /** Runs every interval timer for the 30 s until the next role check. The test does not wait for them. */
  nextCheck(): void;
}

/**
 * Declares tests that need a Redis failover. `body` gets a context whose `redis` is started before each test.
 * Only interval timers are fake, so ioredis, sockets, and timeouts run in real time.
 * It skips when `REDIS_URL` is unset or Docker does not answer, and throws when `CI` is set and Docker does not answer.
 */
export function describeFailover(
  name: string,
  body: (context: FailoverContext) => void,
): void {
  describe.skipIf(!process.env.REDIS_URL)(`${name} failover`, () => {
    let redis: RedisFailover | undefined;
    let docker = false;

    beforeAll(async () => {
      docker = await hasDocker();
      if (!docker && process.env.CI) {
        throw new Error('Docker is required when CI is set');
      }
    });

    beforeEach(async (context) => {
      if (!docker) {
        context.skip('Docker does not answer');
        return;
      }
      redis = await RedisFailover.start();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    });

    // Vitest runs these in reverse order, so a file's own afterEach stops its adapters first.
    afterEach(async () => {
      vi.useRealTimers();
      await redis?.stop();
      redis = undefined;
    });

    afterAll(() => {
      vi.useRealTimers();
    });

    body({
      get redis() {
        if (redis === undefined) throw new Error('read redis inside a test');
        return redis;
      },
      nextCheck: () => {
        vi.advanceTimersByTime(CHECK_MS);
      },
    });
  });
}
