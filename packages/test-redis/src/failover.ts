import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Redis } from 'ioredis';
import { RedisProxy } from './proxy.js';

const run = promisify(execFile);

/** The container ends on its own after this long, so a killed test run leaves nothing behind. */
const CONTAINER_SECONDS = 300;

/** Whether `docker` answers. A failover needs two Redis servers of its own, because a role belongs to the whole server. */
export async function hasDocker(): Promise<boolean> {
  try {
    await run('docker', ['info', '--format', '{{.ServerVersion}}']);
    return true;
  } catch {
    return false;
  }
}

/**
 * A primary and its replica in one Docker container, behind a proxy that stands for the address an application uses.
 * `failOver()` promotes the replica, moves the address to it, and demotes the old primary without closing its connections.
 * Set `REDIS_IMAGE` to test another version. Default `redis:7.2`.
 */
export class RedisFailover {
  readonly proxy: RedisProxy;
  /** Admin clients that go around the proxy. */
  primary: Redis;
  replica: Redis;
  readonly #container: string;

  private constructor(
    container: string,
    proxy: RedisProxy,
    primary: Redis,
    replica: Redis,
  ) {
    this.#container = container;
    this.proxy = proxy;
    this.primary = primary;
    this.replica = replica;
  }

  static async start(): Promise<RedisFailover> {
    const { stdout } = await run('docker', [
      ...['run', '--detach', '--rm', '--label', 'hexok-test'],
      ...['--publish', '127.0.0.1::6379', '--publish', '127.0.0.1::6380'],
      process.env.REDIS_IMAGE ?? 'redis:7.2',
      ...['timeout', String(CONTAINER_SECONDS), 'sh', '-c'],
      `${server(6380)} & exec ${server(6379)}`,
    ]);
    const container = stdout.trim();
    try {
      const primary = new Redis(await hostPort(container, 6379), quiet);
      const replica = new Redis(await hostPort(container, 6380), quiet);
      // Redis is still starting, so the first attempts can fail.
      for (const admin of [primary, replica]) admin.on('error', () => {});
      await replica.replicaof('127.0.0.1', 6379);
      await until(async () =>
        (await replica.info('replication')).includes('master_link_status:up'),
      );
      const proxy = await RedisProxy.start(urlOf(primary));
      return new RedisFailover(container, proxy, primary, replica);
    } catch (error) {
      await run('docker', ['rm', '--force', container]);
      throw error;
    }
  }

  /** Connections an application still has to the server that is now a replica. */
  get leftBehind(): number {
    return this.proxy.connectionsTo(urlOf(this.replica));
  }

  /**
   * Swaps the roles. Open connections stay on the old primary, which is now a replica and gets nothing from the new one.
   * With `moveAddress: false`, the address still leads to the old primary until `moveAddress()`.
   */
  async failOver(options: { moveAddress?: boolean } = {}): Promise<void> {
    const old = this.primary;
    this.primary = this.replica;
    this.replica = old;
    // The replica has every write made so far, so a test can tell a stale read from a lost write.
    await until(() => inStep(old, this.primary));
    await this.primary.replicaof('NO', 'ONE');
    if (options.moveAddress !== false) this.moveAddress();
    await old.replicaof('127.0.0.1', 1);
  }

  /** New connections reach the current primary. */
  moveAddress(): void {
    this.proxy.target(urlOf(this.primary));
  }

  async stop(): Promise<void> {
    await this.proxy.close();
    this.primary.disconnect();
    this.replica.disconnect();
    await run('docker', ['rm', '--force', this.#container]);
  }
}

async function inStep(primary: Redis, replica: Redis): Promise<boolean> {
  const offset = async (redis: Redis, field: string) =>
    new RegExp(`${field}:(\\d+)`).exec(await redis.info('replication'))?.[1];
  const written = await offset(primary, 'master_repl_offset');
  return written === (await offset(replica, 'slave_repl_offset'));
}

/** Without a delay of 0, a primary waits 5 s for more replicas before it sends the first copy. */
function server(port: number): string {
  return `redis-server --port ${port} --protected-mode no --repl-diskless-sync-delay 0`;
}

const quiet = { maxRetriesPerRequest: null } as const;

function urlOf(redis: Redis): string {
  return `redis://127.0.0.1:${redis.options.port}`;
}

async function hostPort(container: string, port: number): Promise<number> {
  const { stdout } = await run('docker', ['port', container, `${port}/tcp`]);
  return Number(stdout.trim().split(':').at(-1));
}

/** Waits until `check` is true. Throws after `ms`. */
export async function until(
  check: () => boolean | Promise<boolean>,
  ms = 10_000,
): Promise<void> {
  const deadline = performance.now() + ms;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
