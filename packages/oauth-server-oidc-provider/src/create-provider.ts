import { generateKeyPairSync } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import {
  CONNECTION_IDLE_DAYS,
  type Connections,
  type OAuthRecordStore,
} from '@hexok/oauth-server';
import Provider, { errors, type JWK } from 'oidc-provider';
import { fetchAppDetails } from './fetch-app-details.js';
import { isLoopback } from './is-loopback.js';
import type { LogSink } from './log-sink.js';
import { ProviderRecords } from './provider-records.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SIGN_IN_SECONDS = 30 * MINUTE;
/** A little less, so an answer given at the last moment still gets back in time. */
const REQUEST_SECONDS = SIGN_IN_SECONDS - 2 * MINUTE;

export interface ProviderOptions {
  /** The origin the server is at. It is also the issuer. */
  readonly url: string;
  /** What its tokens are for. */
  readonly resource: string;
  /** Signs the cookies of a sign-in under way, newest first. */
  readonly cookieKeys: readonly string[];
  /** Reads an app's published details. Tests replace it. */
  readonly fetch: typeof fetch | undefined;
}

/**
 * `oidc-provider`, set up as a plain OAuth 2.1 server for one API:
 * code flow with PKCE, no shared secrets, opaque tokens for one resource.
 * It never signs anyone in. The consent page does, and the answer comes
 * back through `Connections`.
 */
export function createProvider(
  deps: {
    readonly records: OAuthRecordStore;
    readonly connections: Connections;
    readonly logger: LogSink;
  },
  options: ProviderOptions,
): Provider {
  const { records, connections, logger } = deps;
  const { url, resource } = options;
  const offered = connections.scopes;
  const provider = new Provider(url, {
    adapter: (kind: string) => new ProviderRecords(records, connections, kind),
    // Nothing is ever signed: there are no ID tokens. The library wants a key.
    jwks: { keys: [unusedSigningKey()] },
    clientDefaults: {
      id_token_signed_response_alg: 'ES256',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
    },
    clientAuthMethods: ['none', 'private_key_jwt'],
    responseTypes: ['code'],
    pkce: { required: () => true },
    scopes: [],
    claims: {},
    allowOmittingSingleRegisteredRedirectUri: false,
    clientBasedCORS: () => false,
    routes: {
      authorization: '/oauth/authorize',
      token: '/oauth/token',
      registration: '/oauth/register',
      revocation: '/oauth/revoke',
      jwks: '/oauth/jwks',
    },
    cookies: {
      keys: [...options.cookieKeys],
      names: {
        session: '_session',
        interaction: '_connect',
        resume: '_connect_resume',
      },
    },
    features: {
      devInteractions: { enabled: false },
      dPoP: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      userinfo: { enabled: false },
      revocation: {
        enabled: true,
        allowedPolicy: (_ctx, client, token) =>
          token.clientId === client.clientId,
      },
      registration: { enabled: true, issueRegistrationAccessToken: false },
      clientIdMetadataDocument: { enabled: true, ack: 'draft-03' },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resource,
        useGrantedResource: () => true,
        getResourceServerInfo(_ctx, asked) {
          if (asked !== resource) throw new errors.InvalidTarget();
          return {
            scope: offered.join(' '),
            audience: resource,
            accessTokenFormat: 'opaque',
            accessTokenTTL: HOUR,
          };
        },
      },
    },
    fetch: fetchAppDetails(options.fetch),
    ttl: {
      AuthorizationCode: MINUTE,
      AccessToken: HOUR,
      RefreshToken: CONNECTION_IDLE_DAYS * DAY,
      Interaction: SIGN_IN_SECONDS,
      Session: SIGN_IN_SECONDS,
      // An app in steady use is asked for again once a year.
      Grant: 365 * DAY,
    },
    // `OidcOAuthServer` puts its own page in place of every HTML error.
    renderError(ctx) {
      ctx.type = 'html';
      ctx.body = '';
    },
    // An app that gives up any of its tokens gives up the connection.
    revokeGrantPolicy: () => true,
    expiresWithSession: () => false,
    issueRefreshToken: (_ctx, client) =>
      client.grantTypeAllowed('refresh_token'),
    rotateRefreshToken: true,
    // Only what was just approved: everyone is asked, every time.
    async loadExistingGrant(ctx) {
      const grantId = ctx.oidc.result?.consent?.grantId;
      return grantId === undefined
        ? undefined
        : ctx.oidc.provider.Grant.find(grantId);
    },
    // Asked for every code and refresh token used. Undefined refuses it.
    async findAccount(_ctx, sub, token) {
      if (token !== undefined) {
        const connection =
          'grantId' in token && token.grantId !== undefined
            ? await connections.resolve(token.grantId)
            : null;
        if (connection?.userId !== sub) return undefined;
      }
      return { accountId: sub, claims: () => ({ sub }) };
    },
    interactions: {
      async url(ctx, interaction) {
        const client = ctx.oidc.client;
        if (client === undefined)
          throw new Error('An app must be known before it is asked about');
        const redirect = new URL(String(interaction.params.redirect_uri));
        // The library ties its cookie to the path it sends the browser to. The
        // answer comes back here, so `OidcOAuthServer` puts the consent page's
        // address in place of this one.
        const finishUrl = `${url}/connect/${interaction.uid}`;
        await connections.request({
          requestId: interaction.uid,
          clientId: client.clientId,
          name: client.clientName,
          host:
            'clientIdMetadataDocument' in client
              ? new URL(client.clientId).host
              : undefined,
          returnsTo:
            /^https?:$/.test(redirect.protocol) && !isLoopback(redirect)
              ? redirect.host
              : null,
          scopes: String(interaction.params.scope ?? '').split(' '),
          finishUrl,
          ttlMs: REQUEST_SECONDS * 1000,
        });
        return finishUrl;
      },
    },
  });
  // Behind the edge, which sets the forwarded headers itself.
  provider.proxy = true;
  // The library answers these itself, so nothing else sees them. The message
  // can hold what was sent, so only the name is logged.
  const log = (error: Error) => {
    logger.error('the OAuth server failed', { name: error.name });
  };
  provider.on('server_error', (_ctx, error) => log(error));
  // Without a listener Koa prints the whole error to the console.
  (provider as EventEmitter).on('error', log);
  return provider;
}

function unusedSigningKey(): JWK {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    ...privateKey.export({ format: 'jwk' }),
    use: 'sig',
    alg: 'ES256',
  } as JWK;
}
