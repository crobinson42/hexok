import { randomUUID } from 'node:crypto';
import {
  describeConnectionStore,
  describeOAuthRecordStore,
} from '@hexok/test-oauth-server';
import { type Db, MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoConnectionStore } from './mongo-connection-store.js';
import { MongoOAuthRecordStore } from './mongo-oauth-record-store.js';

const url = process.env.MONGO_URL;
if (process.env.CI && url === undefined) {
  throw new Error('MONGO_URL is required when CI is set');
}

describe.skipIf(url === undefined)('MongoDB', () => {
  let client: MongoClient;
  let db: Db;

  beforeAll(async () => {
    client = await MongoClient.connect(url as string);
    db = client.db(`hexok_test_${randomUUID().slice(0, 8)}`);
  });
  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });

  const connections = async () => {
    const store = new MongoConnectionStore({ db });
    await store.start();
    return store;
  };
  const records = async () => {
    const store = new MongoOAuthRecordStore({ db });
    await store.start();
    return store;
  };

  describeConnectionStore('MongoDB', connections);
  describeOAuthRecordStore('MongoDB', records);

  it('stores the hash of a token, never the token', async () => {
    const store = await records();
    const token = `secret-${randomUUID()}`;
    await store.put('AccessToken', token, {
      payload: { clientId: 'c' },
      expiresAt: new Date(Date.now() + 60_000),
    });
    const stored = await db.collection('oauth_records').find().toArray();
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  // Connected apps live through a deploy only while these stay as they are.
  it('keeps the stored format', async () => {
    const createdAt = new Date('2027-01-01T10:00:00.000Z');
    const doc = {
      userId: 'ada',
      app: { clientId: 'c', name: 'Claude', host: 'claude.test' },
      scopes: ['notes:read'],
      createdAt,
      lastUsedAt: createdAt,
    };
    await (await connections()).add({ id: 'k1', ...doc });
    expect(
      await db.collection<{ _id: string }>('connections').findOne({
        _id: 'k1',
      }),
    ).toStrictEqual({ _id: 'k1', ...doc });

    const expiresAt = new Date(Date.now() + 60_000);
    await (await records()).put('AccessToken', 'token', {
      payload: { clientId: 'c' },
      grantId: 'k1',
      expiresAt,
    });
    expect(
      await db.collection('oauth_records').findOne({ grantId: 'k1' }),
    ).toStrictEqual({
      // sha256('AccessToken:token')
      _id: 'b2rOZA7D6ommL7Ld8-nmX7MbKlRERq3qocFUPitXHyU',
      kind: 'AccessToken',
      payload: { clientId: 'c' },
      grantId: 'k1',
      expiresAt,
    });
  });

  it('reads a document with fields it does not know', async () => {
    const store = await connections();
    const at = new Date('2027-01-01T10:00:00.000Z');
    await db.collection<{ _id: string }>('connections').insertOne({
      _id: 'versioned',
      userId: 'bea',
      app: { clientId: 'c', name: 'Claude' },
      scopes: ['notes:read'],
      createdAt: at,
      lastUsedAt: at,
      _v: 3,
    } as never);
    expect(await store.get('versioned')).toStrictEqual({
      id: 'versioned',
      userId: 'bea',
      app: { clientId: 'c', name: 'Claude' },
      scopes: ['notes:read'],
      createdAt: at,
      lastUsedAt: at,
    });
  });

  it('lets MongoDB delete what ended', async () => {
    await connections();
    await records();
    expect(await db.collection('connections').indexes()).toMatchObject([
      {},
      { name: 'connections_user', key: { userId: 1, createdAt: -1 } },
      { name: 'connections_idle', expireAfterSeconds: 90 * 86_400 },
    ]);
    expect(await db.collection('oauth_records').indexes()).toMatchObject([
      {},
      { name: 'oauth_records_grant', key: { grantId: 1, kind: 1 } },
      { name: 'oauth_records_expiration', expireAfterSeconds: 0 },
    ]);
  });

  // A partial index that a query can't use is easy to make, and then every
  // refresh reads the whole collection.
  it('finds what belongs to a connection through its index', async () => {
    await records();
    const plan = await db
      .collection('oauth_records')
      .find({ kind: 'AccessToken', grantId: 'k1' })
      .explain('queryPlanner');
    expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain(
      'oauth_records_grant',
    );
  });
});
