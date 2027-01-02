import type { Checkpoints } from './checkpoints.js';

/** Some of what changed, oldest first. */
export interface ChangePage {
  /** What to copy again. One that comes twice is copied twice. */
  readonly ids: readonly string[];
  /**
   * When the last of them changed. Every change before it is in this page or
   * was in an earlier one. Leave it out when the source has no such order: then
   * the checkpoint moves only at the end.
   */
  readonly through?: Date | undefined;
}

/** Gives all that changed at `since` or later. */
export type Changes = (since: Date) => AsyncIterable<ChangePage>;

/**
 * Makes the copies of `ids` say what is true now, and answers those it could
 * not. Throw only when no other would do better, such as in an outage.
 */
export type Apply = (
  ids: readonly string[],
) => Promise<readonly { readonly id: string }[]>;

export interface CatchUpConfig {
  readonly checkpoints: Checkpoints;
  /**
   * How far before the checkpoint a run begins. A change gets its time before
   * it is saved, so a run can miss one that is saved a moment later. Default 10
   * minutes: longer than any write takes.
   */
  readonly overlapMs?: number;
  /**
   * How many unsettled ids are kept. With more, the checkpoint stays where it
   * is, because something else is wrong. Default 500.
   */
  readonly maxUnsettled?: number;
  readonly now?: () => Date;
}

export interface CatchUpRun {
  /**
   * Which copy this is. Use one that changes when the copy is made anew, such
   * as the server's id of an index: a key without a checkpoint starts from the
   * beginning.
   */
  readonly key: string;
  readonly changes: Changes;
  readonly apply: Apply;
  /** Starts from the beginning, whatever was copied before. */
  readonly restart?: boolean;
  /** Keeps no checkpoint. `apply` must write nothing either. */
  readonly dryRun?: boolean;
  /** Stops between two pages. The next run goes on from there. */
  readonly signal?: AbortSignal | undefined;
}

export interface CatchUpResult {
  /**
   * Whether every change up to the start of the run was read. `false` when it
   * was stopped, or when too many were unsettled to keep.
   */
  readonly isComplete: boolean;
  /** How many ids `apply` was given. */
  readonly applied: number;
  /** What still has to be copied. */
  readonly unsettled: readonly string[];
}

/**
 * Brings a copy up to date with what an event missed. It reads what changed
 * since the last run and copies it again. A new copy is filled the same way,
 * from the beginning.
 *
 * Two runs of one key at the same time do no harm. Each saves a checkpoint that
 * is true of its own work, so the last to save may only repeat some of it.
 */
export class CatchUp {
  readonly #checkpoints: Checkpoints;
  readonly #overlapMs: number;
  readonly #maxUnsettled: number;
  readonly #now: () => Date;

  constructor(config: CatchUpConfig) {
    this.#checkpoints = config.checkpoints;
    this.#overlapMs = config.overlapMs ?? 10 * 60 * 1000;
    this.#maxUnsettled = config.maxUnsettled ?? 500;
    this.#now = config.now ?? (() => new Date());
  }

  async run({
    key,
    changes,
    apply,
    restart = false,
    dryRun = false,
    signal,
  }: CatchUpRun): Promise<CatchUpResult> {
    const startedAt = this.#now();
    const stored = restart ? null : await this.#checkpoints.get(key);
    let since = stored?.since ?? new Date(0);
    const unsettled = new Set<string>();
    let applied = 0;

    const applyAll = async (ids: readonly string[]) => {
      if (ids.length === 0) return;
      const left = await apply(ids);
      applied += ids.length;
      for (const id of ids) unsettled.delete(id);
      for (const { id } of left) unsettled.add(id);
    };
    /** Never back, and never past the start: a clock can be ahead of ours. */
    const moveTo = async (at: Date): Promise<boolean> => {
      if (unsettled.size > this.#maxUnsettled) return false;
      since = new Date(
        Math.min(startedAt.getTime(), Math.max(since.getTime(), at.getTime())),
      );
      if (!dryRun) {
        await this.#checkpoints.save(key, { since, unsettled: [...unsettled] });
      }
      return true;
    };
    const resultOf = (isComplete: boolean): CatchUpResult => ({
      isComplete,
      applied,
      unsettled: [...unsettled],
    });

    // Kept at once, so that a restart that is stopped goes on as one.
    if (restart) await moveTo(since);
    await applyAll(stored?.unsettled ?? []);
    const from = new Date(Math.max(0, since.getTime() - this.#overlapMs));
    if (signal?.aborted) return resultOf(false);
    for await (const { ids, through } of changes(from)) {
      await applyAll(ids);
      if (through !== undefined) await moveTo(through);
      if (signal?.aborted) return resultOf(false);
    }
    return resultOf(await moveTo(startedAt));
  }
}
