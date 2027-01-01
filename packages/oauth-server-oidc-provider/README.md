# @hexok/oauth-server-oidc-provider

An OAuth 2.1 server for outside apps and MCP clients, on [`oidc-provider`](https://github.com/panva/node-oidc-provider). Install with `npm i @hexok/oauth-server @hexok/oauth-server-oidc-provider`. The [`@hexok/oauth-server` README](https://amsof.github.io/hexok/packages/oauth-server/) has the setup, the consent page, and what the application owns.

```ts
import { OidcOAuthServer } from '@hexok/oauth-server-oidc-provider';

const oauth = new OidcOAuthServer(
  { connections, records, rateLimiter, logger },
  {
    url: 'https://connect.example.com',
    resource: 'https://connect.example.com/mcp',
    consentUrl: 'https://example.com/connect',
    cookieSecrets: env.SESSION_SECRETS,
  },
);
```

`fetch` is a Fetch handler. It runs on Node, because `oidc-provider` does. It answers these addresses, and gives null for any other:

| Address | Does |
| --- | --- |
| `/.well-known/oauth-authorization-server` | The server's metadata. |
| `/oauth/authorize` | Checks what an app asks for and opens the consent page. |
| `/oauth/register` | An app registers itself. |
| `/oauth/token`, `/oauth/revoke`, `/oauth/jwks` | Issues, refreshes, and ends tokens. |
| `/connect/<request id>` | Where the person's browser brings the answer back. |

## Options

| Option | Default | Does |
| --- | --- | --- |
| `url` | required | The origin the server is at, and its issuer. |
| `resource` | required | What the tokens are for: the address of the API or MCP server, as `new URL(address).href` gives it. |
| `consentUrl` | required | Your consent page, at any address. The request's id is added to it. |
| `cookieSecrets` | required | At least 32 characters each, newest first. A key is derived from each, so a session secret can be reused. |
| `errorPage` | a plain page in English | `(status) => Response`, for a request that can't go on. Repeat nothing from the request on it. |
| `fetch` | guarded | Only for tests. The default refuses private addresses. |
| `logger` (a dependency) | the console, `warn` and `error` only | `@hexok/logger` or `console`. Only fixed texts and error names are logged. |

Apps hold on to `url` and `resource`. When either changes, everyone has to connect again.

Replacing the last of the `cookieSecrets` ends only the sign-ins under way. Connected apps are not affected.

## What it does

- Authorization code flow with PKCE (S256), and nothing else. Apps get no secret. The answer goes back in the redirect: `response_mode=form_post` is refused.
- Access tokens are opaque and last an hour. Refresh tokens last 90 days and are replaced on each use. When a used one comes back, the whole connection ends, because someone else may hold it. An app that loses the answer to a refresh and tries again is one of those, and has to connect again.
- An app that gives up a token, of either kind, gives up the connection.
- After a year an app has to be connected again.
- An app says who it is with published details (a Client ID Metadata Document) or registers itself. MCP prefers the first since its 2026-07-28 version. Both are on.
- An app that nobody connects is forgotten after 7 days.
- It adjusts details that `oidc-provider` refuses and OAuth lets a server settle, because real MCP clients send them: an unknown `scope`, a client secret method, and a missing `application_type`.
- The browser never goes to an app before the person answered. Anyone can register an app with any address, so a refused request shows the error page instead.

## Limits

Each network has its own limits: an IPv4 address, or an IPv6 `/64`. For the limit on registrations a day, it is an IPv6 `/48`.

| Address | Calls a minute |
| --- | --- |
| `/oauth/authorize`, `/connect` | 60 |
| `/oauth/register` | 120, and 1000 a day |
| `/oauth/token` | 1200 |
| `/oauth/revoke` | 600 |

Claude's and ChatGPT's servers call for all of their users from a few addresses, so the limits on those are high. When the limiter cannot reach its store, the answer is a 503 with `Retry-After`, and the error's name is logged.

## Behind a proxy

The server builds its own addresses from `url` and ignores the `Host` and `Forwarded` headers it is sent. Pass the caller's address as `clientIp`.
