import { randomUUID } from 'node:crypto';
import type { OAuthRecordStore } from '@hexok/oauth-server';
import { describe, expect, it } from 'vitest';

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);

/** What every `OAuthRecordStore` must do. `make` gives a started store, which may hold other records. */
export function describeOAuthRecordStore(
  name: string,
  make: () => Promise<OAuthRecordStore> | OAuthRecordStore,
): void {
  describe(`OAuthRecordStore contract: ${name}`, () => {
    it('keeps a record under its kind and id', async () => {
      const store = await make();
      const id = randomUUID();
      const record = {
        payload: { clientId: 'c', nested: { list: [1, 'two', null] } },
        grantId: 'g',
        expiresAt: inMinutes(5),
      };
      await store.put('AccessToken', id, record);
      expect(await store.get('AccessToken', id)).toStrictEqual(record);
      expect(await store.get('RefreshToken', id)).toBeNull();
      expect(await store.get('AccessToken', randomUUID())).toBeNull();

      const next = { payload: { clientId: 'd' }, expiresAt: inMinutes(9) };
      await store.put('AccessToken', id, next);
      expect(await store.get('AccessToken', id)).toStrictEqual(next);
      await store.delete('AccessToken', id);
      await store.delete('AccessToken', id);
      expect(await store.get('AccessToken', id)).toBeNull();
    });

    it('gives a taken record to one caller', async () => {
      const store = await make();
      const id = randomUUID();
      await store.put('Answer', id, {
        payload: { a: 1 },
        expiresAt: inMinutes(5),
      });
      const taken = await Promise.all(
        Array.from({ length: 5 }, () => store.take('Answer', id)),
      );
      expect(taken.filter((each) => each !== null)).toMatchObject([
        { payload: { a: 1 } },
      ]);
    });

    it('lets one caller consume a record, which stays readable', async () => {
      const store = await make();
      const id = randomUUID();
      await store.put('Code', id, { payload: {}, expiresAt: inMinutes(5) });
      const consumed = await Promise.all(
        Array.from({ length: 5 }, () => store.consume('Code', id)),
      );
      expect(consumed.filter(Boolean)).toHaveLength(1);
      expect((await store.get('Code', id))?.consumedAt).toBeInstanceOf(Date);
      expect(await store.consume('Code', randomUUID())).toBe(false);
    });

    it('treats an expired record as absent', async () => {
      const store = await make();
      const id = randomUUID();
      await store.put('Code', id, { payload: {}, expiresAt: inMinutes(-1) });
      expect(await store.get('Code', id)).toBeNull();
      expect(await store.consume('Code', id)).toBe(false);
      await store.extend('Code', id, inMinutes(5));
      expect(await store.get('Code', id)).toBeNull();
      expect(await store.take('Code', id)).toBeNull();
    });

    it('moves the end later, never earlier', async () => {
      const store = await make();
      const id = randomUUID();
      const end = inMinutes(5);
      await store.put('Client', id, { payload: {}, expiresAt: end });
      await store.extend('Client', id, inMinutes(1));
      expect((await store.get('Client', id))?.expiresAt).toEqual(end);
      const later = inMinutes(60);
      await store.extend('Client', id, later);
      expect((await store.get('Client', id))?.expiresAt).toEqual(later);
      await store.extend('Client', randomUUID(), later);
    });

    it("deletes one kind of a connection's records", async () => {
      const store = await make();
      const [grantId, other] = [randomUUID(), randomUUID()];
      const put = async (kind: string, grant: string) => {
        const id = randomUUID();
        await store.put(kind, id, {
          payload: {},
          grantId: grant,
          expiresAt: inMinutes(5),
        });
        return { kind, id };
      };
      const mine = await put('AccessToken', grantId);
      const kept = [
        await put('RefreshToken', grantId),
        await put('AccessToken', other),
      ];
      await store.deleteByGrant('AccessToken', grantId);
      expect(await store.get(mine.kind, mine.id)).toBeNull();
      for (const each of kept) {
        expect(await store.get(each.kind, each.id)).not.toBeNull();
      }
    });
  });
}
