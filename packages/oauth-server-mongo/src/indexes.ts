import { CONNECTION_IDLE_DAYS } from '@hexok/oauth-server';

/** An index as MongoDB's `createIndexes` takes it, always with a name. */
export interface NamedIndex {
  readonly name: string;
  readonly key: Record<string, 1 | -1>;
  readonly expireAfterSeconds?: number;
  readonly partialFilterExpression?: Record<string, unknown>;
}

/** What `MongoConnectionStore` needs. One of them deletes unused connections. */
export const connectionIndexes: readonly NamedIndex[] = [
  { name: 'connections_user', key: { userId: 1, createdAt: -1 } },
  {
    name: 'connections_idle',
    key: { lastUsedAt: 1 },
    expireAfterSeconds: CONNECTION_IDLE_DAYS * 24 * 60 * 60,
  },
];

/** What `MongoOAuthRecordStore` needs. One of them deletes expired records. */
export const oauthRecordIndexes: readonly NamedIndex[] = [
  {
    name: 'oauth_records_grant',
    key: { grantId: 1, kind: 1 },
    partialFilterExpression: { grantId: { $exists: true } },
  },
  {
    name: 'oauth_records_expiration',
    key: { expiresAt: 1 },
    expireAfterSeconds: 0,
  },
];
