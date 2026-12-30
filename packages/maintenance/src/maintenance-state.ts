/** What to tell callers while maintenance is on. */
export interface MaintenanceNotice {
  /** Shown to callers, so keep it free of internal detail. */
  readonly message?: string;
  /** Sent as `Retry-After`. A positive integer. */
  readonly retryAfterSeconds?: number;
}

export type MaintenanceState =
  | { readonly active: false }
  | { readonly active: true; readonly notice: MaintenanceNotice };

/** Returns a copy with only the known fields. Throws a `RangeError` or `TypeError` that names a bad field. */
export function parseMaintenanceNotice(
  notice: MaintenanceNotice,
): MaintenanceNotice {
  const { message, retryAfterSeconds } = notice;
  if (message !== undefined && typeof message !== 'string') {
    throw new TypeError('maintenance: message must be a string');
  }
  if (
    retryAfterSeconds !== undefined &&
    (!Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 1)
  ) {
    throw new RangeError(
      'maintenance: retryAfterSeconds must be a positive integer',
    );
  }
  return {
    ...(message === undefined ? {} : { message }),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  };
}
