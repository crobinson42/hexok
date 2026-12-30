import { randomUUID } from 'node:crypto';
import { MaintenanceError } from '@hexok/maintenance';
import { documentedAclRules, RedisProxy, withAclUser } from '@hexok/test-redis';
import { Redis } from 'ioredis';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { RedisMaintenanceSwitch } from './redis-maintenance-switch.js';
import { runCli } from './run-cli.js';

if (process.env.CI && !process.env.REDIS_URL) {
  throw new Error('REDIS_URL is required when CI is set');
}

const url = process.env.REDIS_URL;
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

describe.skipIf(!url)('RedisMaintenanceSwitch', () => {
  const switches: RedisMaintenanceSwitch[] = [];
  const keys: string[] = [];

  afterEach(() => Promise.all(switches.splice(0).map((one) => one.stop())));
  afterAll(async () => {
    const admin = new Redis(url ?? '');
    if (keys.length > 0) await admin.del(...keys);
    await admin.quit();
  });

  function newKey(): string {
    const key = `hexok:maintenance:it:${randomUUID()}`;
    keys.push(key);
    return key;
  }

  async function started(key: string, redis = url ?? '') {
    const one = new RedisMaintenanceSwitch({
      redis,
      key,
      logger: quiet,
      commandTimeoutMs: 200,
    });
    switches.push(one);
    await one.start();
    return one;
  }

  it('shares the state between processes, and leaves no key when off', async () => {
    const key = newKey();
    const [a, b] = [await started(key), await started(key)];
    expect(await b.read()).toEqual({ active: false });
    await a.turnOn({ message: 'm', retryAfterSeconds: 9 });
    expect(await b.read()).toEqual({
      active: true,
      notice: { message: 'm', retryAfterSeconds: 9 },
    });
    await a.turnOn();
    expect(await b.read()).toEqual({ active: true, notice: {} });
    await b.turnOff();
    expect(await a.read()).toEqual({ active: false });
    const admin = new Redis(url ?? '');
    expect(await admin.exists(key)).toBe(0);
    await admin.quit();
  });

  it('reads any value set by hand as on', async () => {
    const key = newKey();
    const one = await started(key);
    const admin = new Redis(url ?? '');
    for (const value of ['1', 'on', '', 'null', '{"retryAfterSeconds":-1}']) {
      await admin.set(key, value);
      expect(await one.read()).toEqual({ active: true, notice: {} });
    }
    await admin.quit();
  });

  it('rejects with Unavailable within commandTimeoutMs when Redis stops answering', async () => {
    const proxy = await RedisProxy.start();
    try {
      const one = await started(newKey(), proxy.url);
      proxy.blackhole();
      const begun = performance.now();
      const error = await one.read().catch((reason: unknown) => reason);
      expect(MaintenanceError.is(error)).toBe(true);
      expect(performance.now() - begun).toBeLessThan(1000);
    } finally {
      await proxy.close();
    }
  });

  it('works with the ACL the README documents', async () => {
    const readme = new URL('../README.md', import.meta.url);
    await withAclUser(
      url ?? '',
      await documentedAclRules(readme),
      async (user) => {
        const one = await started('hexok:maintenance', user.url);
        await one.turnOn();
        await one.read();
        await one.turnOff();
        expect(await user.refusals()).toEqual([]);
      },
    );
  });

  it('is turned on and off by the command', async () => {
    const key = newKey();
    const lines: string[] = [];
    const run = (...args: string[]) =>
      runCli(
        [...args, '--key', key],
        { REDIS_URL: url },
        {
          log: (line) => lines.push(line),
          error: (line) => lines.push(line),
        },
      );
    expect(await run('status')).toBe(0);
    expect(await run('on', '--message', 'm', '--retry-after', '60')).toBe(0);
    expect(await (await started(key)).read()).toEqual({
      active: true,
      notice: { message: 'm', retryAfterSeconds: 60 },
    });
    expect(await run('off')).toBe(0);
    expect(lines).toEqual([
      'maintenance: off',
      'maintenance: on\n  message: m\n  retry after: 60 s',
      'maintenance: off',
    ]);
  });
});
