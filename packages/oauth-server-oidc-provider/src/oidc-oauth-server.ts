import { createHash, hkdfSync } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  type AccessToken,
  type Connections,
  type OAuthRecordStore,
  OAuthServer,
} from '@hexok/oauth-server';
import type { RateLimiter, RateRule } from '@hexok/rate-limit';
import { Adapter } from 'hexok';
import type Provider from 'oidc-provider';
import type { InteractionResults } from 'oidc-provider';
import { fetchNodeHandler } from 'srvx/node';
import { acceptAppDetails } from './accept-app-details.js';
import { bodyWithin } from './body-within.js';
import { createProvider } from './create-provider.js';
import { defaultErrorPage } from './error-page.js';
import { isLoopback } from './is-loopback.js';
import { jsonObject } from './json-object.js';
import { consoleSink, type LogSink } from './log-sink.js';
import { networkOf } from './network-of.js';

const METADATA_PATH = '/.well-known/oauth-authorization-server';
const MAX_BODY_BYTES = 64 * 1024;
const MIN_SECRET_LENGTH = 32;

/** Anyone can register an app, and each is stored: small, and only so many a day. */
const MAX_DETAILS_BYTES = 8 * 1024;
const REGISTRATIONS: RateRule = {
  rate: 1000,
  perMs: 24 * 60 * 60 * 1000,
  burst: 1000,
};

/**
 * Calls per network and minute. Claude's and ChatGPT's servers call `token`
 * and `register` for everyone from a few addresses, so those are high.
 */
const CALLS_PER_MINUTE = {
  '/oauth/authorize': 60,
  '/oauth/register': 120,
  '/oauth/token': 1200,
  '/oauth/revoke': 600,
  '/connect': 60,
} as const;

export interface OidcOAuthServerDeps {
  readonly connections: Connections;
  readonly records: OAuthRecordStore;
  readonly rateLimiter: RateLimiter;
  /** The default writes warnings and errors to the console. */
  readonly logger?: LogSink;
}

export interface OidcOAuthServerConfig {
  /**
   * The origin the server is at, such as `https://connect.example.com`. It is
   * also the issuer. Apps hold on to it, so it can't change later without
   * everyone connecting again.
   */
  readonly url: string;
  /** What the tokens are for: the address of the API or MCP server. It can't change later either. */
  readonly resource: string;
  /**
   * The app's consent page, such as `https://example.com/connect`. The browser
   * is sent to `<consentUrl>/<request id>`.
   */
  readonly consentUrl: string;
  /** At least 32 characters each, newest first. They sign the cookies of a sign-in under way. */
  readonly cookieSecrets: readonly string[];
  /** What a browser shows when a request can't go on. The default is a plain page in English. */
  readonly errorPage?: (status: number) => Response;
  /** Reads an app's published details. Only tests pass it: the default refuses private addresses. */
  readonly fetch?: typeof fetch;
}

/**
 * An OAuth 2.1 server for outside apps, on `oidc-provider`. It answers
 * `/oauth/*`, `/connect/*`, and `/.well-known/oauth-authorization-server` at
 * its `url`. It never signs anyone in. The app's own consent page does.
 */
export class OidcOAuthServer extends Adapter(OAuthServer) {
  readonly #provider: Provider;
  readonly #connections: Connections;
  readonly #rateLimiter: RateLimiter;
  readonly #logger: LogSink;
  readonly #url: string;
  readonly #resource: string;
  readonly #consentUrl: string;
  readonly #errorPage: (status: number) => Response;

  constructor(deps: OidcOAuthServerDeps, config: OidcOAuthServerConfig) {
    super();
    assertConfig(config);
    this.#connections = deps.connections;
    this.#rateLimiter = deps.rateLimiter;
    this.#logger = deps.logger ?? consoleSink;
    this.#url = new URL(config.url).origin;
    this.#resource = config.resource;
    this.#consentUrl = new URL(config.consentUrl).href.replace(/\/$/, '');
    this.#errorPage = config.errorPage ?? defaultErrorPage;
    this.#provider = createProvider(
      {
        records: deps.records,
        connections: deps.connections,
        logger: this.#logger,
      },
      {
        url: this.#url,
        resource: this.#resource,
        cookieKeys: config.cookieSecrets.map(cookieKey),
        fetch: config.fetch,
      },
    );
  }

  override async verify(token: string): Promise<AccessToken | null> {
    const found = await this.#provider.AccessToken.find(token);
    if (
      found === undefined ||
      !found.isValid ||
      found.aud !== this.#resource ||
      found.grantId === undefined
    ) {
      return null;
    }
    const connection = await this.#connections.resolve(found.grantId);
    if (connection === null || connection.userId !== found.accountId) {
      return null;
    }
    const issued = new Set(found.scope?.split(' '));
    return {
      userId: connection.userId,
      ...(connection.accountId === undefined
        ? {}
        : { accountId: connection.accountId }),
      scopes: connection.scopes.filter((scope) => issued.has(scope)),
      clientId: connection.app.clientId,
      connectionId: connection.id,
      expiresAt: new Date((found.exp ?? 0) * 1000),
    };
  }

  override async fetch(
    request: Request,
    network: { readonly clientIp: string | undefined },
  ): Promise<Response | null> {
    const { pathname, search, searchParams } = new URL(request.url);
    if (pathname === METADATA_PATH) return this.#metadata(request);
    const limited = Object.entries(CALLS_PER_MINUTE).find(
      ([path]) => pathname === path || pathname.startsWith(`${path}/`),
    );
    if (limited === undefined) {
      return pathname === '/oauth/jwks'
        ? this.#toProvider(request, pathname)
        : null;
    }
    const [path, limit] = limited;
    const client = networkOf(network.clientIp);
    const refused = await this.#limit(`oauth:${path}`, client, {
      rate: limit,
      perMs: 60_000,
      burst: limit,
    });
    if (refused !== null) return refused;

    if (path === '/connect') {
      return this.#finish(
        request,
        pathname.slice('/connect/'.length),
        searchParams.get('ticket') ?? '',
      );
    }
    if (path === '/oauth/register') {
      return this.#register(request, pathname, network.clientIp);
    }
    if (path !== '/oauth/authorize') {
      return this.#toProvider(request, pathname + search);
    }
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { allow: 'GET' },
      });
    }
    // The way back after an answer, which the browser's own cookie names.
    if (pathname !== path) {
      return this.#toConsent(await this.#toProvider(request, pathname));
    }
    if (!safeRedirect(searchParams.get('redirect_uri'))) {
      return this.#errorPage(400);
    }
    // Its answers are pages, and a "no" would come as an error page.
    if (searchParams.get('response_mode') === 'form_post') {
      return this.#errorPage(400);
    }
    searchParams.set('scope', this.#scopesToAsk(searchParams.get('scope')));
    return this.#ask(request, `${pathname}?${searchParams}`);
  }

  /** The answer to a call over its limit, or null when it may go on. */
  async #limit(
    name: string,
    client: string,
    rule: RateRule,
  ): Promise<Response | null> {
    // The limiter's store sees no address as it is.
    const key = `${name}:${createHash('sha256').update(client).digest('hex')}`;
    try {
      const decision = await this.#rateLimiter.take(key, rule);
      return decision.ok ? null : tooMany(decision.retryAfterMs);
    } catch (error) {
      // Anyone can call these addresses, so without a count nobody gets in.
      this.#logger.error('the OAuth server could not check a limit', {
        name: error instanceof Error ? error.name : 'unknown',
      });
      return new Response('Try again in a moment', {
        status: 503,
        headers: { 'retry-after': '5' },
      });
    }
  }

  /**
   * Sends the browser to the consent page, or shows an error. Never to the
   * app: anyone can register one with any address, so until the person has
   * answered, our links must not lead there (RFC 9700, 4.11.2).
   */
  async #ask(request: Request, path: string): Promise<Response> {
    const answer = await this.#toProvider(request, path);
    const response = this.#toConsent(answer);
    if (response !== answer) return response;
    const location = response.headers.get('location');
    if (response.status >= 400) return response;
    const back = location === null ? null : URL.parse(location);
    this.#logger.info("an app's request to connect was refused", {
      error:
        back?.searchParams.get('error') ??
        new URLSearchParams(back?.hash.slice(1)).get('error') ??
        'unknown',
    });
    return this.#errorPage(400);
  }

  /** Sends the browser to the consent page when the library sends it to where the answer comes back. */
  #toConsent(response: Response): Response {
    const finish = `${this.#url}/connect/`;
    const location = response.headers.get('location');
    if (!location?.startsWith(finish)) return response;
    const headers = new Headers(response.headers);
    headers.set(
      'location',
      `${this.#consentUrl}/${location.slice(finish.length)}`,
    );
    // The library's body links to the address it knows.
    headers.delete('content-length');
    headers.delete('content-type');
    return new Response(null, { status: response.status, headers });
  }

  /**
   * Where the person's browser brings the answer. The cookie set when the
   * app opened this browser names the request, and the ticket holds the
   * answer. They must be about the same one, so an answer given on one
   * computer can't connect an app on another.
   */
  async #finish(
    request: Request,
    requestId: string,
    ticket: string,
  ): Promise<Response> {
    const provider = this.#provider;
    return this.#run(
      request,
      `/connect/${requestId}`,
      async (nodeRequest, nodeResponse) => {
        const { uid, params } = await provider.interactionDetails(
          nodeRequest,
          nodeResponse,
        );
        if (uid !== requestId) return this.#errorPage(400);
        const opened = await this.#connections.open({ requestId, ticket });
        let result: InteractionResults;
        try {
          if (opened.ok) {
            const { id, userId, app, scopes } = opened.value;
            const grant = new provider.Grant({
              jti: id,
              accountId: userId,
              clientId: app.clientId,
            } as ConstructorParameters<typeof provider.Grant>[0]);
            grant.addResourceScope(this.#resource, scopes.join(' '));
            const refused = String(params.scope)
              .split(' ')
              .filter((scope) => !scopes.includes(scope));
            if (refused.length > 0) {
              grant.rejectResourceScope(this.#resource, refused.join(' '));
            }
            await grant.save();
            result = {
              login: { accountId: userId, remember: false },
              consent: { grantId: id },
            };
          } else if (opened.code === 'declined') {
            result = {
              error: 'access_denied',
              error_description: 'The person said no',
            };
          } else {
            return this.#errorPage(400);
          }
          await provider.interactionFinished(
            nodeRequest,
            nodeResponse,
            result,
            {
              mergeWithLastSubmission: false,
            },
          );
        } catch (error) {
          // Else the app would be listed as connected and never work.
          if (opened.ok)
            await this.#connections.close(opened.value.id).catch(() => {});
          throw error;
        }
        return undefined;
      },
    );
  }

  async #register(
    request: Request,
    pathname: string,
    clientIp: string | undefined,
  ): Promise<Response> {
    const refused = await this.#limit(
      'oauth:register-day',
      networkOf(clientIp, 48),
      REGISTRATIONS,
    );
    if (refused !== null) return refused;
    const body = await bodyWithin(request, MAX_DETAILS_BYTES);
    if (body === null) return tooLarge();
    const details = jsonObject(body.toString());
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    return this.#toProvider(
      new Request(request.url, {
        method: request.method,
        headers,
        ...(details === null
          ? {}
          : { body: JSON.stringify(acceptAppDetails(details)) }),
      }),
      pathname,
    );
  }

  /** The library knows only OpenID's own scopes, so ours are put in here. */
  async #metadata(request: Request): Promise<Response> {
    const response = await this.#toProvider(request, METADATA_PATH);
    if (!response.ok || request.method !== 'GET') return response;
    return Response.json(
      {
        ...((await response.json()) as object),
        scopes_supported: this.#connections.scopes,
      },
      { headers: { 'access-control-allow-origin': '*' } },
    );
  }

  /** Everything we offer when an app asks for nothing we know. */
  #scopesToAsk(asked: string | null): string {
    const offered = this.#connections.scopes;
    const wanted = new Set(asked?.split(' '));
    const known = offered.filter((scope) => wanted.has(scope));
    return (known.length === 0 ? offered : known).join(' ');
  }

  #toProvider(request: Request, path: string): Promise<Response> {
    const callback = this.#provider.callback();
    return this.#run(request, path, async (nodeRequest, nodeResponse) => {
      await callback(nodeRequest, nodeResponse);
      return undefined;
    });
  }

  /** Runs a Node handler, which `oidc-provider` is, on a Fetch request. */
  async #run(
    request: Request,
    path: string,
    handle: (
      request: IncomingMessage,
      response: ServerResponse,
    ) => Promise<Response | undefined>,
  ): Promise<Response> {
    const body = await bodyWithin(request, MAX_BODY_BYTES);
    if (body === null) return tooLarge();
    const url = new URL(path, this.#url);
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) {
      if (/^(x-)?forwarded/.test(name)) headers.delete(name);
    }
    headers.set('host', url.host);
    headers.set('x-forwarded-proto', url.protocol.slice(0, -1));
    // Never an earlier sign-in: who the person is comes from the consent page.
    const cookies = withoutSession(headers.get('cookie'));
    if (cookies === '') headers.delete('cookie');
    else headers.set('cookie', cookies);

    let own: Response | undefined;
    let failed = false;
    const response = await fetchNodeHandler(
      async (nodeRequest: IncomingMessage, nodeResponse: ServerResponse) => {
        try {
          own = await handle(nodeRequest, nodeResponse);
        } catch (error) {
          failed = true;
          if (!isExpected(error)) {
            // The message can hold what was sent, so only the name is logged.
            this.#logger.error('the OAuth server failed', {
              name: error instanceof Error ? error.name : 'unknown',
            });
          }
        }
        if ((own !== undefined || failed) && !nodeResponse.writableEnded) {
          nodeResponse.end();
        }
      },
      new Request(url, {
        method: request.method,
        headers,
        ...(body.length === 0 ? {} : { body }),
      }),
    );
    if (failed) return this.#errorPage(400);
    if (own !== undefined) return own;
    // The library's own error page shows what was sent.
    if (
      response.status >= 400 &&
      response.headers.get('content-type')?.startsWith('text/html')
    ) {
      return this.#errorPage(response.status);
    }
    return response;
  }
}

function tooMany(retryAfterMs: number): Response {
  return new Response('Too many requests', {
    status: 429,
    headers: { 'retry-after': String(Math.ceil(retryAfterMs / 1000)) },
  });
}

function tooLarge(): Response {
  return new Response('Too large', { status: 413 });
}

/** An expired request or a missing cookie, not a fault of ours. */
function isExpected(error: unknown): boolean {
  return error instanceof Error && error.name === 'SessionNotFound';
}

/** A code may not travel unencrypted, except to the person's own computer. */
function safeRedirect(value: string | null): boolean {
  const url = value === null ? null : URL.parse(value);
  return url !== null && (url.protocol !== 'http:' || isLoopback(url));
}

function withoutSession(cookies: string | null): string {
  return (cookies ?? '')
    .split(';')
    .map((each) => each.trim())
    .filter((each) => each !== '' && !/^_session(\.sig)?=/.test(each))
    .join('; ');
}

/** A key of its own from each secret, so the secret can sign other things too. */
function cookieKey(secret: string): string {
  return Buffer.from(
    hkdfSync('sha256', secret, '', 'hexok:oauth-server-cookies', 32),
  ).toString('base64url');
}

/** Throws a `RangeError` that names every bad setting. */
function assertConfig(config: OidcOAuthServerConfig): void {
  const problems: string[] = [];
  const url = URL.parse(config.url);
  if (url === null || url.href !== `${url.origin}/`) {
    problems.push('url must be an origin, with no path');
  }
  const resource = URL.parse(config.resource);
  if (resource?.href !== config.resource || resource.hash !== '') {
    problems.push(
      'resource must be a URL with no fragment, written as `new URL(resource).href` gives it',
    );
  }
  const consent = URL.parse(config.consentUrl);
  if (consent === null || consent.search !== '' || consent.hash !== '') {
    problems.push('consentUrl must be a URL with no query or fragment');
  } else if (
    consent.origin === url?.origin &&
    /^\/(connect|oauth)(\/|$)/.test(consent.pathname)
  ) {
    problems.push(
      'consentUrl must not be under /connect or /oauth of url, which this server answers',
    );
  }
  if (
    config.cookieSecrets.length === 0 ||
    config.cookieSecrets.some((each) => each.length < MIN_SECRET_LENGTH)
  ) {
    problems.push(
      `cookieSecrets must hold at least one secret, each of at least ${MIN_SECRET_LENGTH} characters`,
    );
  }
  if (problems.length > 0) {
    throw new RangeError(`oauth-server: ${problems.join('; ')}`);
  }
}
