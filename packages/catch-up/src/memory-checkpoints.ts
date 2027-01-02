import { Adapter } from 'hexok';
import { type Checkpoint, Checkpoints } from './checkpoints.js';

/** For tests. Everything is gone when the process ends. */
export class MemoryCheckpoints extends Adapter(Checkpoints) {
  readonly #saved = new Map<string, Checkpoint>();

  override async get(key: string): Promise<Checkpoint | null> {
    return structuredClone(this.#saved.get(key)) ?? null;
  }

  override async save(key: string, checkpoint: Checkpoint): Promise<void> {
    this.#saved.set(key, structuredClone(checkpoint));
  }
}
