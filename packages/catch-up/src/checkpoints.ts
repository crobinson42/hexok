import { Port } from 'hexok';

/** How far one copy has come. Save and read both parts together. */
export interface Checkpoint {
  /** Every change before this was copied, but for the unsettled. */
  readonly since: Date;
  /** What could not be copied. Each run tries these again. */
  readonly unsettled: readonly string[];
}

/** Keeps a {@link Checkpoint} for each key. */
export abstract class Checkpoints extends Port('Checkpoints') {
  /** `null` when none was saved for the key. */
  abstract get(key: string): Promise<Checkpoint | null>;

  /** Replaces the one of the key. The last to save wins. */
  abstract save(key: string, checkpoint: Checkpoint): Promise<void>;
}
