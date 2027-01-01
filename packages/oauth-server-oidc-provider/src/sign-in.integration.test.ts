import { createHash, randomUUID } from 'node:crypto';
import {
  type ConnectionStore,
  Connections,
  MemoryConnectionStore,
  MemoryOAuthRecordStore,
  type OAuthRecordStore,
} from '@hexok/oauth-server';
import {
  MongoConnectionStore,
  MongoOAuthRecordStore,
} from '@hexok/oauth-server-mongo';
import { MemoryRateLimiter } from '@hexok/rate-limit';
import { type Db, MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  OidcOAuthServer,
  type OidcOAuthServerConfig,
} from './oidc-oauth-server.js';

// The whole sign-in of an outside app, as Claude (details published at an
// address), ChatGPT (registers itself), and Claude Code (listens on the
// person's own computer) do it. In memory, and on a real MongoDB.

const mongoUrl = process.env.MONGO_URL;
if (process.env.CI && mongoUrl === undefined) {
  throw new Error('MONGO_URL is required when CI is set');
}

const origin = 'https://connect.test';
const consentUrl = 'https://app.test/connect';
const resource = `${origin}/mcp`;
const scopes = ['notes:read', 'notes:write', 'people:read', 'search:read'];
const claude = 'https://claude.test/oauth/client.json';
const claudeBack = 'https://claude.test/api/mcp/auth_callback';
const verifier = 'v'.repeat(64);
const challenge = createHash('sha256').update(verifier).digest('base64url');

const published: Record<string, object> = {
  [claude]: {
    client_id: claude,
    client_name: 'Claude',
    redirect_uris: [claudeBack],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  },
  'https://code.test/client.json': {
    client_id: 'https://code.test/client.json',
    client_name: 'Claude Code',
    scope: 'notes:read',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  },
};

interface Stores {
  readonly connections: ConnectionStore;
  readonly records: OAuthRecordStore;
}

type Over = Record<string, string | undefined>;

/** The address the browser was sent to, outside the server. */
function left(at: URL | Response): URL {
  if (!(at instanceof URL)) throw new Error(`a page, ${at.status}`);
  return at;
}

/** The page the browser stopped at. */
function page(at: URL | Response): Response {
  if (at instanceof URL) throw new Error(`sent to ${at.href}`);
  return at;
}

/** A fresh server, and a way to be an app and a browser. */
function given(stores: Stores, over: Partial<OidcOAuthServerConfig> = {}) {
  const inactive = new Set<string>();
  const logged: string[] = [];
  const log = (message: string | Error) => {
    logged.push(String(message));
  };
  const rateLimiter = new MemoryRateLimiter();
  const connections = new Connections(stores, {
    scopes,
    isActive: async ({ userId, accountId }) =>
      !inactive.has(userId) && !inactive.has(`${userId}@${accountId}`),
  });
  const server = new OidcOAuthServer(
    {
      connections,
      records: stores.records,
      rateLimiter,
      logger: { info: log, warn: log, error: log },
    },
    {
      url: origin,
      resource,
      consentUrl,
      cookieSecrets: ['s'.repeat(43)],
      fetch: async (input) => {
        const document = published[String(input)];
        return document === undefined
          ? new Response('no', { status: 404 })
          : Response.json(document);
      },
      ...over,
    },
  );
  const send = async (request: Request, clientIp = '203.0.113.9') => {
    const response = await server.fetch(request, { clientIp });
    if (response === null) throw new Error(`no answer: ${request.url}`);
    return response;
  };
  const post = async (path: string, form: Record<string, string>) => {
    const response = await send(
      new Request(`${origin}${path}`, {
        method: 'POST',
        body: new URLSearchParams(form),
      }),
    );
    const text = await response.text();
    return {
      status: response.status,
      body: text === '' ? null : JSON.parse(text),
    };
  };
  const register = async (details: object, clientIp?: string) => {
    const response = await send(
      new Request(`${origin}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(details),
      }),
      clientIp,
    );
    const text = await response.text();
    return {
      status: response.status,
      body: text.startsWith('{') ? JSON.parse(text) : text,
    };
  };
  /** A browser: it keeps cookies by path and stops at another site. */
  const browser = () => {
    const jar = new Map<string, { value: string; path: string }>();
    return async (address: string): Promise<URL | Response> => {
      let at = new URL(address);
      for (let hops = 0; hops < 5; hops++) {
        const cookie = [...jar]
          .filter(([, each]) => at.pathname.startsWith(each.path))
          .map(([name, each]) => `${name}=${each.value}`)
          .join('; ');
        const response = await send(
          new Request(at, { headers: cookie === '' ? {} : { cookie } }),
        );
        for (const set of response.headers.getSetCookie()) {
          expect(set).toMatch(/httponly/i);
          expect(set).toMatch(/secure/i);
          const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(set) ?? [];
          const path = /path=([^;]*)/i.exec(set)?.[1] ?? '/';
          if (value === '') jar.delete(name);
          else jar.set(name, { value, path });
        }
        const location = response.headers.get('location');
        if (location === null) return response;
        at = new URL(location, at);
        if (at.origin !== origin) return at;
      }
      throw new Error('too many redirects');
    };
  };
  const authorizeUrl = (params: Over = {}) => {
    const at = new URL('/oauth/authorize', origin);
    const all = {
      client_id: claude,
      redirect_uri: claudeBack,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
      resource,
      ...params,
    };
    for (const [name, value] of Object.entries(all)) {
      if (value !== undefined) at.searchParams.set(name, value);
    }
    return at.href;
  };
  type Browser = ReturnType<typeof browser>;
  /** Opens the consent page and gives the request's id. */
  const ask = async (person: Browser, params: Over = {}) => {
    const at = left(await person(authorizeUrl(params)));
    expect(at.href.startsWith(`${consentUrl}/`), at.href).toBe(true);
    return at.pathname.replace('/connect/', '');
  };
  const approve = async (
    userId: string,
    requestId: string,
    ticked: readonly string[] = scopes,
    accountId?: string,
  ) => {
    const answer = await connections.approve({
      requestId,
      userId,
      scopes: ticked,
      ...(accountId === undefined ? {} : { accountId }),
    });
    if (!answer.ok) throw new Error(answer.code);
    return answer.value.returnUrl;
  };
  const redeem = (back: URL, params: Record<string, string> = {}) =>
    post('/oauth/token', {
      grant_type: 'authorization_code',
      client_id: claude,
      redirect_uri: claudeBack,
      code: back.searchParams.get('code') ?? '',
      code_verifier: verifier,
      resource,
      ...params,
    });
  const refresh = (token: string, clientId = claude) =>
    post('/oauth/token', {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: token,
    });
  /** All of it, as Claude. */
  const connect = async (
    userId: string,
    ticked: readonly string[] = scopes,
    accountId?: string,
  ) => {
    const person = browser();
    const requestId = await ask(person);
    const back = left(
      await person(await approve(userId, requestId, ticked, accountId)),
    );
    const tokens = await redeem(back);
    expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
    return tokens.body as { access_token: string; refresh_token: string };
  };
  return {
    ...stores,
    connections,
    store: stores.connections,
    rateLimiter,
    server,
    inactive,
    logged,
    send,
    post,
    register,
    browser,
    authorizeUrl,
    ask,
    approve,
    redeem,
    refresh,
    connect,
  };
}

function signIn(make: () => Promise<Stores> | Stores) {
  const start = async (over?: Partial<OidcOAuthServerConfig>) => ({
    ...given(await make(), over),
    ada: `ada-${randomUUID()}`,
    bea: `bea-${randomUUID()}`,
  });

  it('Claude signs in with its published details', async () => {
    const g = await start();
    const person = g.browser();
    const requestId = await g.ask(person);
    expect(await g.connections.getRequest(requestId)).toStrictEqual({
      id: requestId,
      app: { clientId: claude, name: 'Claude', host: 'claude.test' },
      returnsTo: 'claude.test',
      // It asked for nothing we know.
      scopes,
      finishUrl: `${origin}/connect/${requestId}`,
    });

    const back = left(
      await person(
        await g.approve(g.ada, requestId, ['notes:read', 'people:read']),
      ),
    );
    expect(back.origin + back.pathname).toBe(claudeBack);
    expect(back.searchParams.get('state')).toBe('xyz');
    expect(back.searchParams.get('iss')).toBe(origin);

    const { status, body } = await g.redeem(back);
    expect(status).toBe(200);
    expect(body.scope).toBe('notes:read people:read');
    expect(body.expires_in).toBe(3600);
    expect(body).not.toHaveProperty('id_token');
    const token = await g.server.verify(body.access_token);
    expect(token).toStrictEqual({
      userId: g.ada,
      scopes: ['notes:read', 'people:read'],
      clientId: claude,
      connectionId: expect.any(String),
      expiresAt: expect.any(Date),
    });
  });

  it('a connection in an account lasts while the person is in it', async () => {
    const g = await start();
    const tokens = await g.connect(g.ada, scopes, 'acme');
    expect(await g.server.verify(tokens.access_token)).toMatchObject({
      userId: g.ada,
      accountId: 'acme',
      scopes,
    });
    g.inactive.add(`${g.ada}@acme`);
    expect(await g.server.verify(tokens.access_token)).toBeNull();
    expect((await g.refresh(tokens.refresh_token)).status).toBe(400);
  });

  it('ChatGPT registers itself first', async () => {
    const g = await start();
    const redirect = 'https://chatgpt.test/connector/oauth/abc';
    const { status, body } = await g.register({
      client_name: 'ChatGPT',
      // A server may settle these itself, and says what it made of them.
      scope: 'notes:read openid',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'client_secret_post',
    });
    expect(status, JSON.stringify(body)).toBe(201);
    expect(body.token_endpoint_auth_method).toBe('none');
    expect(body).not.toHaveProperty('client_secret');
    const app = { client_id: body.client_id, redirect_uri: redirect };
    const person = g.browser();
    const requestId = await g.ask(person, {
      ...app,
      scope: 'openid notes:read',
      resource: undefined,
    });
    const request = await g.connections.getRequest(requestId);
    // Nobody vouches for its name.
    expect(request?.app).not.toHaveProperty('host');
    expect(request?.scopes).toEqual(['notes:read']);
    const back = left(await person(await g.approve(g.ada, requestId)));
    const tokens = await g.redeem(back, app);
    expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
    const again = await g.refresh(tokens.body.refresh_token, body.client_id);
    expect(again.status).toBe(200);
    expect(await g.server.verify(again.body.access_token)).toMatchObject({
      scopes: ['notes:read'],
    });
  });

  it("Claude Code listens on the person's computer", async () => {
    const g = await start();
    const app = {
      client_id: 'https://code.test/client.json',
      redirect_uri: 'http://localhost:51234/callback',
    };
    const person = g.browser();
    const requestId = await g.ask(person, app);
    expect((await g.connections.getRequest(requestId))?.returnsTo).toBeNull();
    const back = left(await person(await g.approve(g.ada, requestId)));
    expect(back.host).toBe('localhost:51234');
    expect((await g.redeem(back, app)).status).toBe(200);
  });

  it('an answer works only in the browser that asked', async () => {
    const g = await start();
    const attacker = g.browser();
    const requestId = await g.ask(attacker);
    // Ada is sent the attacker's consent page, and says yes.
    const returnUrl = await g.approve(g.ada, requestId);
    const ada = g.browser();
    const refused = page(await ada(returnUrl));
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain('couldn’t be connected');
    expect(await g.store.listByUser(g.ada)).toEqual([]);

    // With a request of Ada's own under way, the cookie names another one.
    await g.ask(ada);
    page(await ada(returnUrl));
    expect(await g.store.listByUser(g.ada)).toEqual([]);
  });

  it('a used, wrong, or missing ticket goes nowhere', async () => {
    const g = await start();
    const person = g.browser();
    const requestId = await g.ask(person);
    for (const ticket of ['', '?ticket=', '?ticket=nope']) {
      const at = await person(`${origin}/connect/${requestId}${ticket}`);
      expect(page(at).status).toBe(400);
    }
    const returnUrl = await g.approve(g.ada, requestId);
    left(await person(returnUrl));
    expect(page(await person(returnUrl)).status).toBe(400);
  });

  it('saying no tells the app so', async () => {
    const g = await start();
    const person = g.browser();
    const requestId = await g.ask(person);
    const answer = await g.connections.decline({ requestId, userId: g.ada });
    const back = left(await person(answer.ok ? answer.value.returnUrl : ''));
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();
  });

  it('the same browser is asked again every time', async () => {
    const g = await start();
    const person = g.browser();
    for (const userId of [g.ada, g.bea]) {
      const requestId = await g.ask(person);
      const back = left(await person(await g.approve(userId, requestId)));
      const { body } = await g.redeem(back);
      expect((await g.server.verify(body.access_token))?.userId).toBe(userId);
    }
    const silent = await person(g.authorizeUrl({ prompt: 'none' }));
    expect(page(silent).status).toBe(400);
  });

  it('codes and refresh tokens work once', async () => {
    const g = await start();
    const person = g.browser();
    const back = left(
      await person(await g.approve(g.ada, await g.ask(person))),
    );
    const wrong = await g.redeem(back, { code_verifier: 'w'.repeat(64) });
    expect(wrong.status).toBe(400);

    const code = left(
      await person(await g.approve(g.ada, await g.ask(person))),
    );
    const used = await g.redeem(code);
    expect(used.status).toBe(200);
    expect((await g.redeem(code)).status).toBe(400);
    // Someone else may hold it, so what it gave ends too.
    expect(await g.server.verify(used.body.access_token)).toBeNull();

    const first = await g.connect(g.ada);
    // Both at once: at most one wins.
    const both = await Promise.all([
      g.refresh(first.refresh_token),
      g.refresh(first.refresh_token),
    ]);
    expect(
      both.filter((each) => each.status === 200).length,
    ).toBeLessThanOrEqual(1);

    const second = await g.connect(g.bea);
    const next = await g.refresh(second.refresh_token);
    expect(next.status).toBe(200);
    expect(await g.server.verify(next.body.access_token)).not.toBeNull();
    // Someone uses the old one: everything it led to ends.
    expect((await g.refresh(second.refresh_token)).status).toBe(400);
    expect(await g.server.verify(next.body.access_token)).toBeNull();
    expect((await g.refresh(next.body.refresh_token)).status).toBe(400);
    expect(await g.connections.listApps(g.bea)).toEqual([]);
  });

  it('disconnecting stops every token at once', async () => {
    const g = await start();
    const ada = await g.connect(g.ada);
    const bea = await g.connect(g.bea);
    await g.connections.disconnect({ userId: g.ada, clientId: claude });
    expect(await g.server.verify(ada.access_token)).toBeNull();
    expect((await g.refresh(ada.refresh_token)).status).toBe(400);
    expect(await g.server.verify(bea.access_token)).not.toBeNull();
  });

  it('an app can give up its own tokens', async () => {
    const g = await start();
    for (const kind of ['refresh_token', 'access_token'] as const) {
      const tokens = await g.connect(g.ada);
      const revoked = await g.post('/oauth/revoke', {
        client_id: claude,
        token: tokens[kind],
      });
      expect(revoked.status).toBe(200);
      expect(await g.server.verify(tokens.access_token)).toBeNull();
      expect((await g.refresh(tokens.refresh_token)).status).toBe(400);
      expect(await g.connections.listApps(g.ada), kind).toEqual([]);
    }
  });

  it('bad requests are refused', async () => {
    const g = await start();
    const person = g.browser();
    // Never sent on to an address that isn't the app's.
    for (const over of [
      { redirect_uri: 'https://evil.test/' },
      { redirect_uri: undefined },
      { client_id: 'nobody' },
      { client_id: 'https://missing.test/client.json' },
    ]) {
      const refused = page(await person(g.authorizeUrl(over)));
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(refused.status).toBeLessThan(500);
      expect(await refused.text()).not.toContain('evil');
    }
    // Nor to the app's own address, before the person has answered.
    for (const over of [
      { code_challenge: undefined },
      { code_challenge_method: 'plain' },
      { response_type: 'token' },
      { response_type: 'token', response_mode: 'form_post' },
      { response_mode: 'form_post' },
      { prompt: 'none' },
      { resource: 'https://other.test/mcp' },
    ]) {
      const refused = page(await person(g.authorizeUrl(over)));
      expect(refused.status).toBe(400);
      expect(await refused.text()).not.toContain('claude.test');
    }
    for (const redirect of [
      'javascript:alert(1)',
      'data:text/html,x',
      'http://shop.test/back',
    ]) {
      const { status } = await g.register({ redirect_uris: [redirect] });
      expect(status, redirect).toBe(400);
    }
    const plain = await g.register({
      client_name: 'Plain',
      application_type: 'web',
      redirect_uris: ['http://shop.test/back'],
    });
    expect(plain.status).toBe(201);
    const unencrypted = await person(
      g.authorizeUrl({
        client_id: plain.body.client_id,
        redirect_uri: 'http://shop.test/back',
      }),
    );
    expect(page(unencrypted).status).toBe(400);
    const big = await g.register({ client_name: 'x'.repeat(9_000) });
    expect(big.status).toBe(413);
    expect(await g.server.verify('nope')).toBeNull();
  });

  it('an app nobody connects is soon forgotten', async () => {
    const g = await start();
    const redirect = 'https://desk.test/back';
    const { body } = await g.register({ redirect_uris: [redirect] });
    const daysLeft = async () => {
      const app = await g.records.get('Client', body.client_id);
      return ((app?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
    };
    expect(await daysLeft()).toBeGreaterThan(6);
    expect(await daysLeft()).toBeLessThanOrEqual(7);
    const person = g.browser();
    const app = { client_id: body.client_id, redirect_uri: redirect };
    await person(await g.approve(g.ada, await g.ask(person, app)));
    expect(await daysLeft()).toBeGreaterThan(365);
  });
}

describe('sign-in, in memory', () => {
  const stores = () => ({
    connections: new MemoryConnectionStore(),
    records: new MemoryOAuthRecordStore(),
  });
  signIn(stores);

  it('its metadata says what it does, and it answers nothing else', async () => {
    const g = given(stores());
    const response = await g.send(
      new Request(`${origin}/.well-known/oauth-authorization-server`),
    );
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ['S256'],
      scopes_supported: scopes,
    });
    expect(metadata.token_endpoint_auth_methods_supported).toContain('none');
    for (const path of ['/oauth/me', '/', '/session/end', '/oauth', '/mcp']) {
      const request = new Request(`${origin}${path}`);
      expect(
        await g.server.fetch(request, { clientIp: undefined }),
        path,
      ).toBeNull();
    }
  });

  it("one network can't ask or register without end", async () => {
    const g = given(stores());
    const statuses: number[] = [];
    for (let each = 0; each < 61; each++) {
      const request = new Request(`${origin}/oauth/authorize`);
      statuses.push((await g.send(request)).status);
    }
    expect(statuses.indexOf(429)).toBe(60);

    // Its day so far. The key holds a hash, so that no store sees an address.
    const site = createHash('sha256').update('2001:db8:0::/48').digest('hex');
    for (let each = 0; each < 1000; each++) {
      await g.rateLimiter.take(`oauth:register-day:${site}`, {
        rate: 1000,
        perMs: 86_400_000,
        burst: 1000,
      });
    }
    const details = { redirect_uris: ['https://desk.test/back'] };
    expect((await g.register(details, '2001:db8::7')).status).toBe(429);
    expect((await g.register(details, '2001:db8:0:1::7')).status).toBe(429);
    expect((await g.register(details, '2001:db8:1::7')).status).toBe(201);
  });

  it('answers 503 while a limit cannot be checked, and never rejects', async () => {
    const g = given(stores());
    g.rateLimiter.take = async () => {
      throw new Error('secret detail');
    };
    for (const path of ['/oauth/authorize', '/connect/x', '/oauth/register']) {
      const response = await g.send(new Request(`${origin}${path}`));
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('5');
    }
    expect(g.logged).toContain('the OAuth server could not check a limit');
    expect(JSON.stringify(g.logged)).not.toContain('secret');
  });

  it('shows the error page the app gives it, and logs why', async () => {
    const g = given(stores(), {
      errorPage: (status) => new Response('ours', { status }),
    });
    const at = await g.browser()(g.authorizeUrl({ prompt: 'none' }));
    expect(await page(at).text()).toBe('ours');
    expect(g.logged).toEqual(["an app's request to connect was refused"]);
  });

  it('a failure of the store is logged, and shows nothing', async () => {
    const { connections, records } = stores();
    const g = given({ connections, records });
    const person = g.browser();
    const requestId = await g.ask(person);
    const returnUrl = await g.approve('ada', requestId);
    connections.add = async () => {
      throw new Error('the database said: secret');
    };
    expect(await page(await person(returnUrl)).text()).not.toContain('secret');
    expect(g.logged).toEqual(['the OAuth server failed']);
  });

  it('a failure inside the library is logged too, and ends nothing by half', async () => {
    const { connections, records } = stores();
    const g = given({ connections, records });
    const tokens = await g.connect('ada');
    const put = records.put.bind(records);
    records.put = async () => {
      throw new Error('the database said: secret');
    };
    const failed = await g.refresh(tokens.refresh_token);
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('secret');
    expect(g.logged).toEqual(['the OAuth server failed']);

    // The grant can't be saved, so the app isn't listed as connected.
    records.put = put;
    const person = g.browser();
    const returnUrl = await g.approve('bea', await g.ask(person));
    records.put = async () => {
      throw new Error('the database said: secret');
    };
    expect(page(await person(returnUrl)).status).toBe(400);
    expect(await g.connections.listApps('bea')).toEqual([]);

    // Nor when the library can't note the answer.
    records.put = put;
    const again = await g.approve('bea', await g.ask(person));
    records.put = async (kind, id, record) => {
      if (kind === 'Interaction') throw new Error('the database said: secret');
      await put(kind, id, record);
    };
    expect(page(await person(again)).status).toBe(400);
    expect(await g.connections.listApps('bea')).toEqual([]);
  });

  it('a replay that could not end the connection says so', async () => {
    const { connections, records } = stores();
    const g = given({ connections, records });
    const tokens = await g.connect('ada');
    await g.refresh(tokens.refresh_token);
    connections.delete = async () => {
      throw new Error('down');
    };
    expect((await g.refresh(tokens.refresh_token)).status).toBe(500);
    expect(g.logged).toEqual(['the OAuth server failed']);
  });

  it('the consent page can be at any address', async () => {
    for (const [configured, opened] of [
      [
        'https://App.test:443/apps/authorize/',
        'https://app.test/apps/authorize/',
      ],
      ['https://app.test', 'https://app.test/'],
    ] as const) {
      const g = given(stores(), { consentUrl: configured });
      const person = g.browser();
      const at = left(await person(g.authorizeUrl()));
      expect(at.href.startsWith(opened), at.href).toBe(true);
      const requestId = at.href.slice(opened.length);
      // Opened early: the person is asked again, not sent to the app.
      const early = left(
        await person(`${origin}/oauth/authorize/${requestId}`),
      );
      expect(early.href.startsWith(opened), early.href).toBe(true);
      const again = early.href.slice(opened.length);
      const back = left(await person(await g.approve('ada', again)));
      expect((await g.redeem(back)).status).toBe(200);
    }
  });

  it('names every bad setting at once', () => {
    expect(() =>
      given(stores(), {
        url: `${origin}/auth`,
        resource: 'mcp',
        consentUrl: `${origin}/connect`,
        cookieSecrets: ['short'],
      }),
    ).toThrow(/url .*; resource .*; consentUrl .*; cookieSecrets /);
  });
});

describe.skipIf(mongoUrl === undefined)('sign-in, on MongoDB', () => {
  let client: MongoClient;
  let db: Db;

  beforeAll(async () => {
    client = await MongoClient.connect(mongoUrl as string);
    db = client.db(`hexok_test_${randomUUID().slice(0, 8)}`);
  });
  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });

  const stores = async () => {
    const connections = new MongoConnectionStore({ db });
    const records = new MongoOAuthRecordStore({ db });
    await connections.start();
    await records.start();
    return { connections, records };
  };
  signIn(stores);

  it('the database holds nothing that works as a token', async () => {
    const g = given(await stores());
    const person = g.browser();
    const requestId = await g.ask(person);
    const returnUrl = await g.approve('ada', requestId);
    const ticket = new URL(returnUrl).searchParams.get('ticket') ?? '';
    const before = JSON.stringify(
      await db.collection('oauth_records').find().toArray(),
    );
    const back = left(await person(returnUrl));
    const { body } = await g.redeem(back);
    const after = JSON.stringify(
      await db.collection('oauth_records').find().toArray(),
    );
    expect(before).toContain('ConnectionAnswer');
    expect(before).not.toContain(ticket);
    for (const secret of [
      back.searchParams.get('code'),
      body.access_token,
      body.refresh_token,
    ]) {
      expect(after).not.toContain(secret);
    }
  });
});
