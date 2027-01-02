import { Adapter } from 'hexok';
import { describe, expect, it } from 'vitest';
import { Checkpoints } from '../checkpoints.js';
import { MemoryCheckpoints } from '../memory-checkpoints.js';
import { verifyCheckpoints } from './verify-checkpoints.js';

describe('verifyCheckpoints', () => {
  it('accepts the memory adapter', async () => {
    await expect(
      verifyCheckpoints(new MemoryCheckpoints()),
    ).resolves.toBeUndefined();
  });

  it('rejects one that forgets', async () => {
    class Forgets extends Adapter(Checkpoints) {
      override async get() {
        return null;
      }
      override async save() {}
    }
    await expect(verifyCheckpoints(new Forgets())).rejects.toThrow(
      'it reads back what was saved',
    );
  });
});
