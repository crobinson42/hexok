/**
 * How long one request to the provider may take. It leaves time to upload large attachments.
 * Without it, a provider that accepts a request and never answers holds the caller for minutes, or for good.
 */
export const SEND_TIMEOUT_MS = 60_000;

/** Settles with `request`, or rejects after {@link SEND_TIMEOUT_MS}. `signal` aborts then, for a client that can cancel. */
export async function withDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(
        `email: the provider did not answer within ${SEND_TIMEOUT_MS}ms`,
      );
      reject(error);
      abort.abort(error);
    }, SEND_TIMEOUT_MS);
  });
  try {
    return await Promise.race([request(abort.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
