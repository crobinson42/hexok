import { describe, expect, it } from 'vitest';
import { clientErrors } from './client-errors.js';

describe('clientErrors', () => {
  it('adds the status to each client-facing domain definition', () => {
    expect(clientErrors.PostNotFound.status).toBe(404);
    expect(clientErrors.PostNotFound.message).toBe('Post was not found');
    expect(clientErrors.PostNotFound.data).toBeDefined();
    expect(clientErrors.AlreadyPublished.status).toBe(409);
    expect(clientErrors).not.toHaveProperty('InternalCallerRequired');
  });
});
