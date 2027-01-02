import type { Apply } from './catch-up.js';

export interface LeftoversOptions {
  /** The ids of the copies, in order, from after `after` on. */
  readonly list: (page: {
    readonly after: string | undefined;
    readonly limit: number;
  }) => Promise<readonly string[]>;
  /** Which of these still have a row. */
  readonly existing: (ids: readonly string[]) => Promise<Iterable<string>>;
  /** Copies them again. A row that is gone takes its copy with it. */
  readonly apply: Apply;
  /** Removes them even when there are too many. */
  readonly force?: boolean;
  readonly dryRun?: boolean;
  readonly pageSize?: number;
  /** Stops before anything is removed. */
  readonly signal?: AbortSignal | undefined;
}

export interface LeftoversResult {
  /** How many copies there are. */
  readonly copies: number;
  /** The copies without a row. */
  readonly leftovers: readonly string[];
  /** Whether there were too many, so that none was removed. */
  readonly isTooMany: boolean;
  /** The leftovers that could not be removed. */
  readonly unsettled: readonly string[];
}

/** So many may always go. Past that, no more than this share of all. */
const alwaysMax = 20;
const shareMax = 0.1;

/**
 * Removes the copies whose row is gone. A deleted row is not among what
 * changed, so a catch-up never sees it. Many leftovers at once more likely mean
 * that the rows were not read than that they went, so then none is removed
 * unless forced.
 */
export async function removeLeftovers({
  list,
  existing,
  apply,
  force = false,
  dryRun = false,
  pageSize = 500,
  signal,
}: LeftoversOptions): Promise<LeftoversResult> {
  const leftovers: string[] = [];
  let copies = 0;
  let after: string | undefined;
  for (;;) {
    const ids = await list({ after, limit: pageSize });
    copies += ids.length;
    after = ids.at(-1);
    if (after === undefined) break;
    const there = new Set(await existing(ids));
    leftovers.push(...ids.filter((id) => !there.has(id)));
    if (signal?.aborted) {
      return { copies, leftovers, isTooMany: false, unsettled: leftovers };
    }
    if (ids.length < pageSize) break;
  }
  const isTooMany =
    !force &&
    leftovers.length > alwaysMax &&
    leftovers.length > copies * shareMax;
  if (dryRun || isTooMany) {
    return { copies, leftovers, isTooMany, unsettled: leftovers };
  }
  const unsettled: string[] = [];
  for (let at = 0; at < leftovers.length; at += pageSize) {
    const left = await apply(leftovers.slice(at, at + pageSize));
    unsettled.push(...left.map(({ id }) => id));
  }
  return { copies, leftovers, isTooMany, unsettled };
}
