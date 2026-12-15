import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import {
  blocked,
  claim,
  publish,
  register,
  resolveBlock,
  settle,
} from './store.js';

// The reference model keeps an independent FIFO for every key in every group.
// It knows nothing about the adapter's shared storage, offsets, or scheduling order.
class History {
  readonly pending = new Map<string, string[]>();
  readonly attempts = new Map<string, number>();
  readonly blocked = new Set<string>();

  publish(key: string, id: string) {
    const fifo = this.pending.get(key) ?? [];
    fifo.push(id);
    this.pending.set(key, fifo);
  }

  grant(key: string, id: string, deliveries: number) {
    expect(this.blocked.has(key)).toBe(false);
    expect(this.pending.get(key)?.[0]).toBe(id);
    const next = (this.attempts.get(key) ?? 0) + 1;
    expect(deliveries).toBe(next);
    this.attempts.set(key, next);
  }

  finish(key: string, action: 'ack' | 'retry' | 'skip') {
    this.blocked.delete(key);
    this.attempts.delete(key);
    if (action === 'retry') return;
    const fifo = this.pending.get(key);
    fifo?.shift();
    if (!fifo?.length) this.pending.delete(key);
  }
}

describe.each([process.env.REDIS_URL, process.env.REDIS62_URL])(
  'ordered histories %#',
  (url) => {
    it.skipIf(!url)(
      'matches independent FIFOs through interleaved joins, retries, blocks, and resolutions',
      async () => {
        const client = new Redis(url ?? '');
        const root = `hexok:ordered:history:${randomUUID()}:`;
        let seed = 42;
        const random = (n: number) => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return Math.floor((seed / 2 ** 32) * n);
        };
        const groups = new Map<string, History>();
        const join = async (consumerGroup: string) => {
          const group = await register(client, root, {
            consumerGroup,
            maxDeliveries: 2,
          });
          groups.set(group.generation, new History());
          return group;
        };
        try {
          const workers = [await join('a')];
          for (let step = 0; step < 1000; step++) {
            if (step === 60 || step === 120)
              workers.push(await join(`g${step}`));
            const key = `key:${random(6)}`;
            if (step < 300 && random(4) === 0) {
              const id = await publish(client, root, key, JSON.stringify(step));
              for (const model of groups.values()) model.publish(key, id);
              continue;
            }
            const group = workers[random(workers.length)];
            if (!group) throw new Error('missing group');
            const model = groups.get(group.generation);
            if (!model) throw new Error('missing model');
            if (model.blocked.size && (random(4) === 0 || step >= 300)) {
              const page = await blocked(client, group);
              expect(
                new Set(page.items.map((item) => item.orderingKey)),
              ).toEqual(model.blocked);
              const item = page.items[0];
              if (!item) throw new Error('missing block');
              expect(item.id).toBe(model.pending.get(item.orderingKey)?.[0]);
              const action = random(2) ? 'retry' : 'skip';
              await resolveBlock(client, group, { ...item, action });
              model.finish(item.orderingKey, action);
              continue;
            }
            const grant = await claim(client, group, 30_000);
            if (typeof grant !== 'object') {
              expect(grant).toBe('idle');
              expect(model.pending.size).toBe(model.blocked.size);
              continue;
            }
            model.grant(grant.orderingKey, grant.id, grant.deliveries);
            const retry = step < 300 && random(3) !== 0;
            await settle(client, group, grant, retry ? 0 : 'ack');
            if (!retry) model.finish(grant.orderingKey, 'ack');
            else if (grant.deliveries === 2)
              model.blocked.add(grant.orderingKey);
            if (
              step >= 300 &&
              [...groups.values()].every((m) => !m.pending.size)
            )
              break;
          }
          for (const model of groups.values())
            expect(model.pending.size).toBe(0);
          expect(await client.hlen(`${root}data`)).toBe(0);
        } finally {
          await client.del(
            `${root}groups`,
            `${root}data`,
            ...[...groups.keys()].map((id) => `${root}due:${id}`),
          );
          await client.quit();
        }
      },
    );
  },
);
