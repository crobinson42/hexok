import { describe, expect, it } from 'vitest';
import { bodyOf, hashOf } from './index-shape.js';

const properties = { title: { type: 'text' } };

describe('hashOf', () => {
  it('stays the same between releases of this package', () => {
    // A change here makes every application fill all its indexes again.
    expect(hashOf({ properties })).toBe('53157573dc34');
  });

  it('changes with the fields, the settings, and the revision', () => {
    const hashes = [
      hashOf({ properties }),
      hashOf({ properties: { title: { type: 'keyword' } } }),
      hashOf({ properties, settings: { 'index.knn': true } }),
      hashOf({ properties, revision: 1 }),
    ];
    expect(new Set(hashes).size).toBe(4);
  });
});

describe('bodyOf', () => {
  it('refuses a shape with its own id', () => {
    expect(() => bodyOf({ properties: { id: { type: 'text' } } })).toThrow(
      TypeError,
    );
  });
});
