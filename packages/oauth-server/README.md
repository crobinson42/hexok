# @hexok/oauth-server

Let outside apps, such as Claude and ChatGPT, act for your users through your API or MCP server. Install with `npm i @hexok/oauth-server @hexok/oauth-server-oidc-provider @hexok/oauth-server-mongo`.

A person connects an app once, on your consent page, and picks what it may do. The app gets a token. Your API checks the token on every call.

`@hexok/auth` proves who your own users are. This package is for apps that other people wrote. It signs nobody in.

| Part | Where |
| --- | --- |
| What a person allowed, and whether it still holds | `Connections`, in this package |
| The OAuth 2.1 server: registration, codes, tokens | `OidcOAuthServer`, in `@hexok/oauth-server-oidc-provider` |
| Storage | `@hexok/oauth-server-mongo`, or the memory stores here |
| Scope names and their wording, the consent page, sign-in | Your application |

## Quick start

```ts
import { Connections } from '@hexok/oauth-server';
import { MongoConnectionStore, MongoOAuthRecordStore } from '@hexok/oauth-server-mongo';
import { OidcOAuthServer } from '@hexok/oauth-server-oidc-provider';

const store = new MongoConnectionStore({ db });
const records = new MongoOAuthRecordStore({ db });
await store.start();
await records.start();

const connections = new Connections(
  { connections: store, records },
  {
    scopes: ['notes:read', 'notes:write'],
    isActive: async ({ userId, accountId }) => members.isActive(userId, accountId),
  },
);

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

`rateLimiter` is a `RateLimiter` from `@hexok/rate-limit`. Use one that every process shares, such as `@hexok/rate-limit-redis`.

At the edge of the API:

```ts
import { bearerToken } from '@hexok/auth';

const answer = await oauth.fetch(request, { clientIp });
if (answer !== null) return answer;

const bearer = bearerToken(request.headers.get('authorization'));
const token = bearer === undefined ? null : await oauth.verify(bearer);
if (token === null) return unauthorized();
// token: { userId, accountId?, scopes, clientId, connectionId, expiresAt }
```

`verify` says who the token acts for and its scopes. Checking a scope before each call is the application's job. Use cases receive the application's own actor, and never the token.

The use cases behind the consent page and the account page take `Connections` on `deps`. They check the caller first: `Connections` does what it is told. `OAuthServer` is for the edge, and `request`, `open`, `resolve`, and `close` are for its adapter.

## The consent page

The OAuth server sends the browser to `<consentUrl>/<request id>`. The page is yours, and the person is signed in on it.

```ts
// Show what the app asks for.
const request = await connections.getRequest(requestId);
// null: it has expired, or was answered

// The person said yes.
const answer = await connections.approve({ requestId, userId, scopes: ticked });
if (answer.ok) redirectTo(answer.value.returnUrl);

// The person said no. Redirect here too, so the app hears it.
const no = await connections.decline({ requestId, userId });
```

- `userId` comes from the session, never from the page.
- `request.app.name` is what the app calls itself. Anyone can write any name there. `request.app.host` is the site that published the app's details, when one did. Show the host, and `request.returnsTo`, the site the person goes to next. It is null for an app on the person's own computer.
- `approve` ignores a scope the app did not ask for. It refuses with `no-scopes` when none is left, and the request can still be answered. It refuses with `expired` when the request is gone.
- Text that your API returns can hold instructions meant for a model. So do not tick a scope that changes things before the person does.
- Send the browser to `returnUrl` and do nothing else with it. It holds a ticket that works once, for two minutes, and only in the browser where the app started. A person who is sent someone else's request connects nothing.

## Accounts

A person can be in several organizations or workspaces. Ask on the consent page which one the app may use, check that the person is in it, and pass it to `approve` as `accountId`. It comes back from `verify`. Leave it out when a connection belongs to the person alone.

It is any string the application can read back. When people act as more than one kind of actor, always set it, for example to the organization's id, `staff`, or `pro`. Else a token can't say which of them was approved.

`isActive` is asked on every use of a token, with the `userId` and the `accountId`. Return false for a deleted or locked user and for a person who is not in the organization. Their apps stop at once. It costs the reads you do in it, on every call.

That is a pause: the apps work again when it returns true again. When someone leaves for good, call `disconnectAccount` too, or their apps come back with them.

## The account page

| Method | Does |
| --- | --- |
| `listApps(userId)` | The apps a person connected, one entry for each app and account, the last one first. |
| `disconnect({ userId, clientId, accountId? })` | Ends one entry of `listApps`. Pass its `accountId`, or leave it out when the entry has none. |
| `disconnectAccount({ userId, accountId })` | Ends the person's connections in one account. Call it when they leave it. |
| `disconnectUser(userId)` | Ends every connection of a person. Call it when you delete the user. |

A connection is the authority. When it is gone, its tokens stop working on the next call. A connection that nobody used for 90 days ends by itself.

## Scopes

`scopes` lists every scope, in the order to show them. An app that asks for none of them is offered all of them, and the person chooses.

- Pass them `as const`, or from a Zod enum's `options`, and the scopes you get back have those types.
- A new scope does not reach the apps that are already connected. The person connects again to give it.
- A scope you remove from the list stops working at once, and stays out of `getRequest`, `resolve`, `verify`, and `listApps`. Stored connections need no migration.
- Never use a removed name again for something else. A connection that had it gets it back.

## What the application still has to do

- Serve the protected resource metadata (RFC 9728) of the API or MCP server, and name it in `WWW-Authenticate` on a 401. That is how an MCP client finds this server.
- Limit how often a connection may call, for example `rateLimiter.take(`connection:${connectionId}`, { rate: 120, perMs: 60_000, burst: 120 })`.
- Limit what an app may send other people, such as invites and messages. Count by `connectionId`.
- Pass `clientIp` as your trusted proxy reports it. Without it, every caller counts as one.

## Extending

Keep what is yours beside a connection, under its id or the request's id, and do it in the use case that calls `Connections`. To act on every change, wherever it comes from, extend the class:

```ts
class AuditedConnections extends Connections {
  override async open(input: { requestId: string; ticket: string }) {
    const opened = await super.open(input);
    if (opened.ok) await audit.appConnected(opened.value);
    return opened;
  }
}
```

- An app is connected in `open`, not in `approve`: a person who never returns to the app connects nothing.
- Connections end in `disconnect`, `disconnectAccount`, `disconnectUser`, and `close`. `close` gets only an id.
- A connection that ends because nobody used it is deleted by the store, and nothing is called.
- Another database is a new adapter of `ConnectionStore` and `OAuthRecordStore`.

## Ports

`ConnectionStore` keeps the connections. `OAuthRecordStore` keeps tokens, registered apps, and waiting requests, by kind and id. Each must show a write to every process at once, so an adapter reads from the primary. `OAuthServer` is `fetch` and `verify`.

The rules each storage method must keep are in its comments. `MemoryConnectionStore` and `MemoryOAuthRecordStore` are for tests and single-process development. They lose everything on restart, and they keep idle connections.
