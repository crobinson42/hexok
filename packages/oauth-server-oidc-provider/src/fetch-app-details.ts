import { acceptAppDetails } from './accept-app-details.js';
import { bodyWithin } from './body-within.js';
import { jsonObject } from './json-object.js';

const maxBytes = 64 * 1024;

/**
 * Reads an app's published details, or its keys, for `oidc-provider`. The
 * library stops it after 2.5 seconds, follows no redirect, and passes a
 * `dispatcher` that refuses private addresses. Should that ever fail to set
 * up, nothing is fetched.
 */
export function fetchAppDetails(send: typeof fetch | undefined): typeof fetch {
  return async (input, init) => {
    if (
      send === undefined &&
      !(init as { dispatcher?: unknown } | undefined)?.dispatcher
    )
      throw new Error('The guard against private addresses is missing');
    const response = await (send ?? fetch)(input, init);
    if (response.status !== 200) return response;
    const body = await bodyWithin(response, maxBytes);
    if (body === null) throw new Error("The app's details are too large");
    const details = jsonObject(body.toString());
    const { headers } = response;
    return details !== null && 'client_id' in details
      ? new Response(JSON.stringify(acceptAppDetails(details)), {
          headers: { 'cache-control': headers.get('cache-control') ?? '' },
        })
      : new Response(body, { headers: { 'content-type': 'application/json' } });
  };
}
