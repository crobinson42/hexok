import { describe, expect, it } from 'vitest';
import { Connections, type RecordedAnswer } from './connections.js';
import { MemoryConnectionStore } from './memory-connection-store.js';
import { MemoryOAuthRecordStore } from './memory-oauth-record-store.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const claude = 'https://claude.test/client.json';

function given() {
  let time = Date.parse('2026-12-31T12:00:00.000Z');
  const now = () => time;
  const inactive = new Set<string>();
  const store = new MemoryConnectionStore();
  const deps = {
    connections: store,
    records: new MemoryOAuthRecordStore({ now }),
  };
  const isActive = async (owner: { userId: string; accountId?: string }) =>
    !inactive.has(owner.userId) &&
    !inactive.has(`${owner.userId}@${owner.accountId}`);
  const connections = new Connections(deps, {
    scopes: ['notes:read', 'notes:write', 'people:read'],
    isActive,
    now,
  });
  const ask = (requestId: string, clientId = claude) =>
    connections.request({
      requestId,
      clientId,
      name: 'Claude\u202E',
      host: 'claude.test',
      returnsTo: 'claude.test',
      scopes: ['people:read', 'notes:read', 'openid'],
      finishUrl: `https://connect.test/connect/${requestId}`,
      ttlMs: 30 * MINUTE,
    });
  const ticketOf = (
    answer: { ok: true; value: RecordedAnswer } | { ok: false; code: string },
  ) => {
    if (!answer.ok) throw new Error(answer.code);
    return new URL(answer.value.returnUrl).searchParams.get('ticket') ?? '';
  };
  const connect = async (
    requestId: string,
    who: { userId: string; accountId?: string },
    clientId = claude,
  ) => {
    await ask(requestId, clientId);
    const ticket = ticketOf(
      await connections.approve({
        requestId,
        ...who,
        scopes: ['notes:read', 'people:read'],
      }),
    );
    const opened = await connections.open({ requestId, ticket });
    if (!opened.ok) throw new Error(opened.code);
    return opened.value.id;
  };
  return {
    connections,
    deps,
    store,
    isActive,
    inactive,
    ask,
    ticketOf,
    connect,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('Connections', () => {
  it('shows what an app asks for, and connects it with what was left ticked', async () => {
    const { connections, ask, ticketOf, store } = given();
    await ask('r1');
    expect(await connections.getRequest('r1')).toStrictEqual({
      id: 'r1',
      app: { clientId: claude, name: 'Claude', host: 'claude.test' },
      returnsTo: 'claude.test',
      scopes: ['notes:read', 'people:read'],
      finishUrl: 'https://connect.test/connect/r1',
    });
    const answer = await connections.approve({
      requestId: 'r1',
      userId: 'ada',
      // `notes:write` was not asked for, so it is not given.
      scopes: ['notes:read', 'notes:write'],
    });
    expect(await store.listByUser('ada')).toEqual([]);
    const opened = await connections.open({
      requestId: 'r1',
      ticket: ticketOf(answer),
    });
    expect(opened).toMatchObject({
      ok: true,
      value: { userId: 'ada', scopes: ['notes:read'] },
    });
    expect(opened.ok && 'accountId' in opened.value).toBe(false);
  });

  it('answers a request once, and a ticket works once and only for its request', async () => {
    const { connections, ask, ticketOf, store } = given();
    await ask('r1');
    await ask('r2');
    const yes = { requestId: 'r1', userId: 'ada', scopes: ['notes:read'] };
    const answers = await Promise.all([
      connections.approve(yes),
      connections.approve(yes),
    ]);
    expect(answers.filter((each) => each.ok)).toHaveLength(1);
    expect(await connections.decline(yes)).toEqual({
      ok: false,
      code: 'expired',
    });
    expect(await connections.getRequest('r1')).toBeNull();
    const [won] = answers.filter((each) => each.ok);
    if (won === undefined) throw new Error('nobody won');
    const ticket = ticketOf(won);
    for (const input of [
      { requestId: 'r2', ticket },
      // Used up by the try above.
      { requestId: 'r1', ticket },
      { requestId: 'r1', ticket: 'nope' },
      { requestId: undefined as never, ticket: 'nope' },
    ]) {
      expect(await connections.open(input)).toEqual({
        ok: false,
        code: 'invalid',
      });
    }
    expect(await store.listByUser('ada')).toEqual([]);
  });

  it('connects nothing on a no, and nobody can approve nothing', async () => {
    const { connections, ask, ticketOf, store } = given();
    await ask('r1');
    for (const scopes of [[], ['notes:write'], ['openid']]) {
      expect(
        await connections.approve({ requestId: 'r1', userId: 'ada', scopes }),
      ).toEqual({ ok: false, code: 'no-scopes' });
    }
    const no = await connections.decline({ requestId: 'r1', userId: 'ada' });
    expect(
      await connections.open({ requestId: 'r1', ticket: ticketOf(no) }),
    ).toEqual({ ok: false, code: 'declined' });
    expect(await store.listByUser('ada')).toEqual([]);
  });

  it('forgets requests after their time, and tickets after two minutes', async () => {
    const { connections, ask, ticketOf, advance } = given();
    await ask('r1');
    await ask('r2');
    const yes = { userId: 'ada', scopes: ['notes:read'] };
    const ticket = ticketOf(
      await connections.approve({ requestId: 'r1', ...yes }),
    );
    advance(2 * MINUTE);
    expect(await connections.open({ requestId: 'r1', ticket })).toEqual({
      ok: false,
      code: 'invalid',
    });
    advance(28 * MINUTE);
    expect(await connections.approve({ requestId: 'r2', ...yes })).toEqual({
      ok: false,
      code: 'expired',
    });
  });

  it('asks on every use whether the person may still act, in the account', async () => {
    const { connections, connect, inactive } = given();
    const atAcme = await connect('r1', { userId: 'ada', accountId: 'acme' });
    const atLumen = await connect('r2', { userId: 'ada', accountId: 'lumen' });
    expect(await connections.resolve(atAcme)).toMatchObject({
      userId: 'ada',
      accountId: 'acme',
    });
    inactive.add('ada@acme');
    expect(await connections.resolve(atAcme)).toBeNull();
    expect(await connections.resolve(atLumen)).not.toBeNull();
    inactive.add('ada');
    expect(await connections.resolve(atLumen)).toBeNull();
    inactive.clear();
    await connections.close(atLumen);
    expect(await connections.resolve(atLumen)).toBeNull();
  });

  it('never gives a scope the app stopped offering', async () => {
    const { connections, ask, connect, deps, isActive } = given();
    const id = await connect('r1', { userId: 'ada' });
    await ask('r2');
    const later = new Connections(deps, { scopes: ['people:read'], isActive });
    const request = await later.getRequest('r2');
    expect(
      request?.scopes satisfies readonly 'people:read'[] | undefined,
    ).toEqual(['people:read']);
    expect((await connections.resolve(id))?.scopes).toEqual([
      'notes:read',
      'people:read',
    ]);
    expect((await later.resolve(id))?.scopes).toEqual(['people:read']);
    expect((await later.listApps('ada'))[0]?.scopes).toEqual(['people:read']);
  });

  it('lists an app once for each account, and disconnects one entry, an account, or all', async () => {
    const { connections, connect, advance } = given();
    const first = await connect('r1', { userId: 'ada', accountId: 'acme' });
    advance(DAY);
    const again = await connect('r2', { userId: 'ada', accountId: 'acme' });
    const lumen = await connect('r3', { userId: 'ada', accountId: 'lumen' });
    const other = await connect('r4', { userId: 'ada' }, 'registered');
    const beas = await connect('r5', { userId: 'bea', accountId: 'acme' });
    advance(DAY);
    await connections.resolve(first);

    const apps = await connections.listApps('ada');
    expect(apps).toHaveLength(3);
    expect(apps.find((each) => each.accountId === 'acme')).toStrictEqual({
      app: { clientId: claude, name: 'Claude', host: 'claude.test' },
      accountId: 'acme',
      scopes: ['notes:read', 'people:read'],
      connectedAt: new Date('2027-01-01T12:00:00.000Z'),
      lastUsedAt: new Date('2027-01-02T12:00:00.000Z'),
    });

    const mine = { userId: 'ada', clientId: claude };
    await connections.disconnect({ ...mine, accountId: 'acme' });
    expect(await connections.resolve(first)).toBeNull();
    expect(await connections.resolve(again)).toBeNull();
    expect(await connections.resolve(lumen)).not.toBeNull();
    // Without an account, only the entry without one.
    await connections.disconnect(mine);
    await connections.disconnect(mine);
    expect(await connections.resolve(lumen)).not.toBeNull();
    await connections.disconnectAccount({ userId: 'ada', accountId: 'lumen' });
    expect(await connections.resolve(lumen)).toBeNull();
    expect(await connections.resolve(other)).not.toBeNull();
    await connections.disconnectUser('ada');
    expect(await connections.resolve(other)).toBeNull();
    expect(await connections.resolve(beas)).not.toBeNull();
  });

  it('refuses scopes that no token can hold', () => {
    const { deps, isActive } = given();
    for (const scopes of [[], ['a', 'a'], ['a b'], [''], ['a"b'], ['é']]) {
      expect(() => new Connections(deps, { scopes, isActive })).toThrow(
        RangeError,
      );
    }
  });
});
