import { PFError } from '@ts-pf/protocol';
import { CodedError, type StandardSchemaV1 } from 'hexok';
import { DomainError } from '#data/errors/domain.js';
import { domainErrorStatuses } from './domain-error-statuses.js';

/**
 * The error a client receives. A domain error keeps its code, message,
 * data, and status. A hexok `VALIDATION` becomes the protocol's `VALIDATION`.
 * Anything else passes through, and ts-pf sends it as `INTERNAL`.
 */
export function toRpcError(error: unknown): unknown {
  if (DomainError.is(error)) {
    const status = domainErrorStatuses[error.code];
    if (status === null) return error;
    return new PFError({
      code: error.code,
      message: error.message,
      status,
      ...(error.data === undefined ? {} : { data: error.data }),
      cause: error,
    });
  }
  if (error instanceof CodedError && error.code === 'VALIDATION') {
    return new PFError({
      code: 'VALIDATION',
      message: error.message,
      data: { issues: issuesOf(error.data) },
      cause: error,
    });
  }
  return error;
}

/** Standard Schema issues as the protocol's `{ message, path }`. */
function issuesOf(data: unknown): { message: string; path: PropertyKey[] }[] {
  if (typeof data !== 'object' || data === null || !('issues' in data)) {
    return [];
  }
  const issues = data.issues as readonly StandardSchemaV1.Issue[];
  return issues.map((issue) => ({
    message: issue.message,
    path: (issue.path ?? []).map((segment) =>
      typeof segment === 'object' ? segment.key : segment,
    ),
  }));
}
