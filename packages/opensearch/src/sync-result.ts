/** A document is an object of plain JSON with the id of its row. */
export type SearchDocument = { readonly id: string };

/** What the index holds of a document now: the JSON it was stored as. */
export type HeldDocument = Readonly<Record<string, unknown>>;

/**
 * Gives the documents of these rows as they are now. Leave out a row that is
 * gone or that nobody may find: its document is removed. `held` has what the
 * index holds of each, for work that is not worth doing twice.
 */
export type ReadDocuments<D extends SearchDocument> = (
  ids: readonly string[],
  held: ReadonlyMap<string, HeldDocument>,
) => Promise<readonly D[]>;

export interface UnsettledDocument {
  readonly id: string;
  /**
   * `read` threw it, or why the document was not stored. An error of the
   * server's holds nothing of the document.
   */
  readonly error: unknown;
}

/** What happened to each id. */
export interface SyncResult {
  readonly saved: readonly string[];
  readonly removed: readonly string[];
  readonly unchanged: readonly string[];
  /** Not copied. The others were. Try these again later. */
  readonly unsettled: readonly UnsettledDocument[];
}
