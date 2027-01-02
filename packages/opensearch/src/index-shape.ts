import { createHash } from 'node:crypto';

/** How one index stores and analyzes its documents. */
export interface IndexShape {
  /**
   * The fields, as OpenSearch names them in a mapping. A document with a field
   * that is not here is refused. `id` is added.
   */
  readonly properties: Readonly<Record<string, object>>;
  /** Index settings, such as `analysis`. One shard and no replica by default. */
  readonly settings?: Readonly<Record<string, unknown>>;
  /**
   * Raise it when documents are made in another way for the same fields. Then
   * every row is copied again, into a new index.
   */
  readonly revision?: number;
}

/**
 * Part of every name. Raise it only when this package stores something in
 * another way: each application then fills all its indexes again.
 */
const layout = 1;

/** Changes when the shape does, whatever version of this package made it. */
export function hashOf({ properties, settings, revision }: IndexShape): string {
  return createHash('sha256')
    .update(JSON.stringify([layout, properties, settings ?? {}, revision ?? 0]))
    .digest('hex')
    .slice(0, 12);
}

export function bodyOf({ properties, settings }: IndexShape) {
  if (Object.hasOwn(properties, 'id')) {
    throw new TypeError(
      'opensearch: leave `id` out of the properties. Each index has it',
    );
  }
  return {
    settings: {
      number_of_shards: 1,
      number_of_replicas: 0,
      ...settings,
    },
    mappings: {
      dynamic: 'strict' as const,
      properties: { id: { type: 'keyword' as const }, ...properties },
    },
  };
}
