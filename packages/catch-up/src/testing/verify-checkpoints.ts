import { deepStrictEqual } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Checkpoints } from '../checkpoints.js';

/**
 * Rejects when a `Checkpoints` adapter does not do what the port says. Await it
 * in a test of any runner. It saves under keys of its own and leaves them.
 */
export async function verifyCheckpoints(store: Checkpoints): Promise<void> {
  const [one, other] = [`verify-${randomUUID()}`, `verify-${randomUUID()}`];
  deepStrictEqual(await store.get(one), null, 'a new key has no checkpoint');

  const first = {
    since: new Date('2026-01-02T03:04:05.678Z'),
    unsettled: ['a', 'b/c'],
  };
  await store.save(one, first);
  deepStrictEqual(await store.get(one), first, 'it reads back what was saved');
  deepStrictEqual(await store.get(other), null, 'keys are kept apart');

  const second = { since: new Date(0), unsettled: [] };
  await store.save(one, second);
  deepStrictEqual(await store.get(one), second, 'the last to save wins');
}
