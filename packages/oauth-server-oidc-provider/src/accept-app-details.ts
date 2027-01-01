/**
 * What an app says about itself, as `oidc-provider` takes it. The library
 * refuses details that OAuth lets a server settle, and real apps send them:
 * - `scope`: it knows none of ours. What an app may do is asked for later;
 * - a kind of client secret: it gets none, and is told so;
 * - no `application_type` for an app that isn't a website.
 */
export function acceptAppDetails(
  details: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const { scope: _asked, ...accepted }: Record<string, unknown> = details;
  const method = accepted.token_endpoint_auth_method;
  if (typeof method === 'string' && method.startsWith('client_secret_'))
    accepted.token_endpoint_auth_method = 'none';
  const redirects = accepted.redirect_uris;
  if (
    accepted.application_type === undefined &&
    Array.isArray(redirects) &&
    redirects.some((each) => !String(each).startsWith('https:'))
  )
    accepted.application_type = 'native';
  return accepted;
}
