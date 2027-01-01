import { randomUUID } from 'node:crypto';
import type { Connection, ConnectionStore } from '@hexok/oauth-server';
import { describe, expect, it } from 'vitest';

const at = (time: string) => new Date(`2027-01-01T${time}:00.000Z`);

function connection(over: Partial<Connection> = {}): Connection {
  return {
    id: randomUUID(),
    userId: randomUUID(),
    app: { clientId: 'https://claude.test/client.json', name: 'Claude' },
    scopes: ['notes:read'],
    createdAt: at('10:00'),
    lastUsedAt: at('10:00'),
    ...over,
  };
}

/** What every `ConnectionStore` must do. `make` gives a started store, which may hold other people's connections. */
export function describeConnectionStore(
  name: string,
  make: () => Promise<ConnectionStore> | ConnectionStore,
): void {
  describe(`ConnectionStore contract: ${name}`, () => {
    it('gives back what was added, with and without the optional parts', async () => {
      const store = await make();
      const plain = connection();
      const full = connection({
        accountId: 'acme',
        app: { clientId: 'c', name: 'Claude', host: 'claude.test' },
      });
      await store.add(plain);
      await store.add(full);
      expect(await store.get(plain.id)).toStrictEqual(plain);
      expect(await store.get(full.id)).toStrictEqual(full);
      expect(await store.get(randomUUID())).toBeNull();
    });

    it('refuses an id that exists', async () => {
      const store = await make();
      const first = connection();
      await store.add(first);
      await expect(
        store.add({ ...first, userId: 'someone else' }),
      ).rejects.toThrow();
      expect(await store.get(first.id)).toStrictEqual(first);
    });

    it("lists one person's connections, newest first", async () => {
      const store = await make();
      const userId = randomUUID();
      const old = connection({ userId, createdAt: at('09:00') });
      const recent = connection({ userId, createdAt: at('11:00') });
      await store.add(old);
      await store.add(recent);
      await store.add(connection());
      expect(await store.listByUser(userId)).toStrictEqual([recent, old]);
    });

    it('records a use only when the last one is old enough', async () => {
      const store = await make();
      const one = connection();
      await store.add(one);
      await store.recordUse(one.id, at('10:30'), at('09:30'));
      expect((await store.get(one.id))?.lastUsedAt).toEqual(at('10:00'));
      await store.recordUse(one.id, at('12:00'), at('11:00'));
      expect(await store.get(one.id)).toStrictEqual({
        ...one,
        lastUsedAt: at('12:00'),
      });
      await store.recordUse(randomUUID(), at('12:00'), at('11:00'));
    });

    it('deletes one, and a missing one succeeds', async () => {
      const store = await make();
      const one = connection();
      await store.add(one);
      await store.delete(one.id);
      await store.delete(one.id);
      expect(await store.get(one.id)).toBeNull();
    });

    it('deletes by app in one account or in none, by account, and by person', async () => {
      const store = await make();
      const userId = randomUUID();
      const acme = connection({ userId, accountId: 'acme' });
      const lumen = connection({ userId, accountId: 'lumen' });
      const personal = connection({ userId });
      const otherApp = connection({
        userId,
        app: { clientId: 'other', name: 'Other' },
      });
      const otherPerson = connection({ accountId: 'acme' });
      const all = [acme, lumen, personal, otherApp, otherPerson];
      for (const each of all) await store.add(each);
      const left = async () => {
        const found = await Promise.all(all.map((each) => store.get(each.id)));
        return found.flatMap((each) => (each === null ? [] : [each.id]));
      };

      await store.deleteByApp(userId, acme.app.clientId, 'acme');
      expect(await left()).toEqual(
        [lumen, personal, otherApp, otherPerson].map((each) => each.id),
      );
      await store.deleteByApp(userId, acme.app.clientId, undefined);
      expect(await left()).toEqual(
        [lumen, otherApp, otherPerson].map((each) => each.id),
      );
      await store.deleteByAccount(userId, 'acme');
      await store.deleteByAccount(userId, 'lumen');
      expect(await left()).toEqual(
        [otherApp, otherPerson].map((each) => each.id),
      );
      await store.deleteByUser(userId);
      expect(await left()).toEqual([otherPerson.id]);
    });
  });
}
