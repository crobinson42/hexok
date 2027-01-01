import type { Connection } from '@hexok/oauth-server';

/** A stored connection. It holds no token. */
export type ConnectionDoc = Omit<Connection, 'id'> & { readonly _id: string };

export function toDoc({ id, ...rest }: Connection): ConnectionDoc {
  return { _id: id, ...rest };
}

/** Names each field, so what another writer added to the document stays there. */
export function fromDoc(doc: ConnectionDoc): Connection {
  const { clientId, name, host } = doc.app;
  return {
    id: doc._id,
    userId: doc.userId,
    ...(doc.accountId == null ? {} : { accountId: doc.accountId }),
    app: { clientId, name, ...(host == null ? {} : { host }) },
    scopes: doc.scopes,
    createdAt: doc.createdAt,
    lastUsedAt: doc.lastUsedAt,
  };
}
