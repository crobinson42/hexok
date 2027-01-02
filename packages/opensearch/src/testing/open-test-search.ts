import { randomUUID } from 'node:crypto';
import { OpenSearchConnection } from '../open-search-connection.js';

export interface TestSearch {
  readonly connection: OpenSearchConnection;
  /** Put it in front of each family, so that runs don't share an index. */
  readonly prefix: string;
  /** Deletes every index whose name starts with `prefix`, and disconnects. */
  stop(): Promise<void>;
}

/** Indexes of one test file's own, on a server that others use too. */
export function openTestSearch(url: string): TestSearch {
  const connection = new OpenSearchConnection({ url });
  const prefix = `test-${randomUUID().slice(0, 8)}-`;
  return {
    connection,
    prefix,
    async stop() {
      const found = await connection.ask((client) =>
        client.indices.get({ index: `${prefix}*` }),
      );
      const index = Object.keys(found);
      if (index.length > 0) {
        await connection.ask((client) => client.indices.delete({ index }));
      }
      await connection.stop();
    },
  };
}
