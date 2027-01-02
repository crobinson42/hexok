import { errors } from '@opensearch-project/opensearch';
import { Errors } from 'hexok';

/**
 * What goes wrong with the search server. Match on `code`. The message says
 * what kind of failure it was. It never holds the URL, a query, or a document:
 * the driver's own error does, so that one does not leave here.
 */
export class OpenSearchError extends Errors('opensearch', {
  /** No answer, or too busy to give one. Another try may work. */
  Unavailable: { message: 'OpenSearch does not answer' },
  /** The index is there, but not every row was copied to it yet. */
  NotFilled: { message: 'The index has not been filled yet' },
  /** The index is not there, or another one was made under its name. */
  MissingIndex: { message: 'The index is not there. Call prepare()' },
  /** The server understood the request and refused it. */
  Refused: { message: 'OpenSearch refused the request' },
  /** The server is older than what this package supports. */
  Unsupported: { message: 'This version of OpenSearch is too old' },
}) {}

/** Statuses that say the server can't answer now, and not that we asked wrong. */
const away = new Set([408, 429, 502, 503, 504]);

export const isAway = (status: number): boolean => away.has(status);

/** The error to throw for one of the driver's. Any other is returned as it is. */
export function translate(error: unknown): unknown {
  if (error instanceof errors.ResponseError) {
    const status = error.statusCode ?? 0;
    const type = typeOf(error.body) ?? 'unknown';
    if (isAway(status)) {
      return OpenSearchError.Unavailable(
        `OpenSearch does not answer: ${type} (${status})`,
      );
    }
    if (type === 'index_not_found_exception') {
      return OpenSearchError.MissingIndex();
    }
    return OpenSearchError.Refused(
      `OpenSearch refused the request: ${type} (${status})`,
    );
  }
  if (
    error instanceof errors.ConnectionError ||
    error instanceof errors.TimeoutError ||
    error instanceof errors.NoLivingConnectionsError ||
    error instanceof errors.RequestAbortedError
  ) {
    return OpenSearchError.Unavailable(
      `OpenSearch does not answer: ${error.name}`,
    );
  }
  if (error instanceof errors.OpenSearchClientError) {
    return OpenSearchError.Refused(
      `OpenSearch refused the request: ${error.name}`,
    );
  }
  return error;
}

function typeOf(body: unknown): string | undefined {
  const type = (body as { error?: { type?: unknown } } | null | undefined)
    ?.error?.type;
  return typeof type === 'string' ? type : undefined;
}
