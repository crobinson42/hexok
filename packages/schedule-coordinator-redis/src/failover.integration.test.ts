import { describeFailover } from '@hexok/test-redis';
import { afterEach, expect, it } from 'vitest';
import { RedisScheduleCoordinator } from './redis-schedule.js';

describeFailover('RedisScheduleCoordinator', (context) => {
  let coordinator: RedisScheduleCoordinator | undefined;

  afterEach(async () => {
    await coordinator?.stop();
    coordinator = undefined;
  });

  it('takes the lock on the new primary', async () => {
    const { host, port } = context.redis.proxy;
    const errors: unknown[] = [];
    let tick = async (): Promise<void> => {};
    coordinator = new RedisScheduleCoordinator({
      redis: { host, port },
      logger: {
        debug() {},
        info() {},
        warn() {},
        error: (error) => errors.push(error),
      },
      scheduler: {
        schedule({ onTick }) {
          tick = async () => onTick();
          return { stop() {}, fire: tick };
        },
      },
    });
    await coordinator.start();
    const locks: (string | null)[] = [];
    coordinator.register({
      name: 'report',
      cron: '* * * * *',
      onTick: async () => {
        locks.push(await context.redis.primary.get('hexok:sched:lock:report'));
      },
    });
    await context.redis.failOver();
    await tick();
    expect(locks).toEqual([expect.any(String)]);
    expect(errors).toEqual([]);
  });
});
