import type { ChangePage, Changes } from './catch-up.js';

export interface ChangedRow {
  readonly id: string;
  readonly updatedAt: Date;
}

/**
 * Lists rows with `updatedAt` at `since` or later, by `updatedAt` and then id.
 * `after` is the last row of the page before.
 */
export type ListChanged<Row extends ChangedRow> = (
  since: Date,
  page: { readonly after: Row | undefined; readonly limit: number },
) => Promise<readonly Row[]>;

/** The {@link Changes} of rows that keep when they last changed. */
export function changedRows<Row extends ChangedRow>(
  list: ListChanged<Row>,
  { pageSize = 200 }: { readonly pageSize?: number } = {},
): Changes {
  return async function* (since): AsyncGenerator<ChangePage> {
    let after: Row | undefined;
    for (;;) {
      const rows = await list(since, { after, limit: pageSize });
      after = rows.at(-1);
      if (after === undefined) return;
      yield { ids: rows.map(({ id }) => id), through: after.updatedAt };
      if (rows.length < pageSize) return;
    }
  };
}
