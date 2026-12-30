/** The host polls this path. It checks no dependency: a Redis outage would fail every replica at once. */
export const healthPath = '/healthz';

export function healthResponse(): Response {
  return new Response('ok');
}
