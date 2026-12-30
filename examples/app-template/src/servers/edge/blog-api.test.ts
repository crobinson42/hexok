import { MemorySessionStore, sessionConfig } from '@hexok/auth';
import { generateSecret, JoseSessionToken, joseConfig } from '@hexok/auth-jose';
import { sessionKey } from '@hexok/auth-redis';
import { EmailError, type EmailSender } from '@hexok/email';
import { type Logger, MemoryLogger, NoopLogger } from '@hexok/logger';
import { SmsError, type SmsSender } from '@hexok/sms';
import { WebhookError } from '@hexok/webhooks';
import { asResult, createClient } from '@ts-pf/client';
import { FetchLink } from '@ts-pf/client-http';
import { CodedError, type EventInstance, type UseCase } from 'hexok';
import { describe, expect, it } from 'vitest';
import { demoOrganization } from '#adapters/auth/demo-organization.js';
import { demoTenancyUsers } from '#adapters/auth/demo-tenancy-users.js';
import { demoUsers } from '#adapters/auth/demo-users.js';
import { JwtSessions } from '#adapters/auth/jwt-sessions.js';
import { StaticCredentials } from '#adapters/auth/static-credentials.js';
import { connectRedis } from '#adapters/redis/redis-client.js';
import { createSessions } from '#composition/sessions.js';
import { OrganizationEntity } from '#data/entities/organization.js';
import { SubscriberEntity } from '#data/entities/subscriber.js';
import { DomainError } from '#data/errors/domain.js';
import type { DomainEvents } from '#data/events/domain-events.js';
import { PostPublishedEvent } from '#data/events/post-published.js';
import { PostUnpublishedEvent } from '#data/events/post-unpublished.js';
import { SubscriberJoinedEvent } from '#data/events/subscriber-joined.js';
import { callerSchema } from '#data/schemas/caller.js';
import { composeAuth } from '#features/auth/compose.js';
import type { SessionJwt } from '#features/auth/ports/session-jwt.js';
import { composeOrganizations } from '#features/organizations/compose.js';
import { composePosts } from '#features/posts/compose.js';
import { composeSubscribers } from '#features/subscribers/compose.js';
import type { CheckWebhookUrl } from '#features/subscribers/ports/check-webhook-url.js';
import { composeUsers } from '#features/users/compose.js';
import type { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
import { InternalUseCase } from '#shared/internal-use-case.js';
import type { WebhookPublisher } from '#shared/ports/webhook-publisher.js';
import { Membership } from '#shared/services/membership.js';
import { InMemoryOrganizations } from '#testing/in-memory-organizations.js';
import { InMemoryPosts } from '#testing/in-memory-posts.js';
import { InMemorySubscribers } from '#testing/in-memory-subscribers.js';
import { InMemoryUsers } from '#testing/in-memory-users.js';
import { RecordingDomainEvents } from '#testing/recording-domain-events.js';
import { RecordingEmail } from '#testing/recording-email.js';
import { RecordingSms } from '#testing/recording-sms.js';
import { RecordingWebhooks } from '#testing/recording-webhooks.js';
import { type Api, createApiApp } from './api-app.js';
import type { apiContract } from './contract.js';
import { createHttpHandler } from './http-handler.js';

const from = { email: 'blog@localhost', name: 'Blog' };

const ctx = { caller: { userId: 'ada' } };
const unsigned = {} as UseCase.Ctx<typeof AuthenticatedUseCase>;

function demoIdentity() {
  const users = new InMemoryUsers(demoTenancyUsers);
  return {
    users,
    organizations: new InMemoryOrganizations([demoOrganization]),
    membership: new Membership({ users }),
  };
}

function recordingPublishers(): { domainEvents: RecordingDomainEvents } {
  return { domainEvents: new RecordingDomainEvents() };
}

function postsApp(input: {
  posts: InMemoryPosts;
  domainEvents?: RecordingDomainEvents;
  users?: InMemoryUsers;
  organizations?: InMemoryOrganizations;
  logger?: Logger;
}) {
  const identity = demoIdentity();
  return composePosts({
    posts: input.posts,
    membership: new Membership({ users: input.users ?? identity.users }),
    organizations: input.organizations ?? identity.organizations,
    domainEvents: input.domainEvents ?? new RecordingDomainEvents(),
    logger: input.logger ?? new NoopLogger(),
  });
}

function savePost(
  posts: InMemoryPosts,
  identity: Pick<
    ReturnType<typeof demoIdentity>,
    'users' | 'organizations'
  > = demoIdentity(),
) {
  return postsApp({
    posts,
    users: identity.users,
    organizations: identity.organizations,
  }).savePost;
}

function senders(
  email: EmailSender,
  sms: SmsSender = new RecordingSms(),
  logger: Logger = new NoopLogger(),
) {
  return { email, sms, from, logger };
}

const acceptWebhookUrl: CheckWebhookUrl = async () => {};

const silentWebhooks: WebhookPublisher = {
  publish: async () => 'msg_test',
};

function subscribeTo(input: {
  subscribers: InMemorySubscribers;
  organizations?: InMemoryOrganizations;
  domainEvents?: RecordingDomainEvents;
  checkWebhookUrl?: CheckWebhookUrl;
}) {
  return composeSubscribers({
    subscribers: input.subscribers,
    organizations: input.organizations ?? demoIdentity().organizations,
    domainEvents: input.domainEvents ?? new RecordingDomainEvents(),
    checkWebhookUrl: input.checkWebhookUrl ?? acceptWebhookUrl,
  }).subscribeToPosts;
}

function withDelivery(input: {
  subscribers?: InMemorySubscribers;
  email: EmailSender;
  sms?: SmsSender;
  logger?: Logger;
  webhooks?: WebhookPublisher;
}) {
  const sent = senders(input.email, input.sms, input.logger);
  return composePosts({
    posts: new InMemoryPosts(),
    membership: demoIdentity().membership,
    organizations: demoIdentity().organizations,
    domainEvents: new RecordingDomainEvents(),
    logger: sent.logger,
    delivery: {
      subscribers: input.subscribers ?? new InMemorySubscribers(),
      email: sent.email,
      sms: sent.sms,
      from: sent.from,
      webhooks: input.webhooks ?? silentWebhooks,
    },
  });
}

function withSubscriberDelivery(input: {
  subscribers?: InMemorySubscribers;
  email: EmailSender;
  sms?: SmsSender;
  logger?: Logger;
  webhooks?: WebhookPublisher;
}) {
  const sent = senders(input.email, input.sms, input.logger);
  return composeSubscribers({
    subscribers: input.subscribers ?? new InMemorySubscribers(),
    organizations: demoIdentity().organizations,
    domainEvents: new RecordingDomainEvents(),
    checkWebhookUrl: acceptWebhookUrl,
    delivery: {
      email: sent.email,
      sms: sent.sms,
      from: sent.from,
      logger: sent.logger,
      webhooks: input.webhooks ?? silentWebhooks,
    },
  });
}

function appApi(input: {
  users: InMemoryUsers;
  organizations: InMemoryOrganizations;
  domainEvents: RecordingDomainEvents;
  logger: Logger;
}): Api {
  const auth = composeAuth({
    credentials: new StaticCredentials(demoUsers),
    users: input.users,
  });
  const accounts = composeUsers({ users: input.users });
  const membership = new Membership({ users: input.users });
  const orgs = composeOrganizations({
    organizations: input.organizations,
    users: input.users,
    membership,
  });
  const posts = composePosts({
    posts: new InMemoryPosts(),
    membership,
    organizations: input.organizations,
    domainEvents: input.domainEvents,
    logger: input.logger,
  });
  const subscribers = composeSubscribers({
    subscribers: new InMemorySubscribers(),
    organizations: input.organizations,
    domainEvents: input.domainEvents,
    checkWebhookUrl: acceptWebhookUrl,
  });
  return {
    login: auth.login,
    logout: auth.logout,
    whoAmI: auth.whoAmI,
    createUser: accounts.createUser,
    getUser: accounts.getUser,
    createOrganization: orgs.createOrganization,
    addMember: orgs.addMember,
    listMine: orgs.listMine,
    savePost: posts.savePost,
    publishPost: posts.publishPost,
    unpublishPost: posts.unpublishPost,
    subscribeToPosts: subscribers.subscribeToPosts,
  };
}

function publishedEvent(
  event: EventInstance<typeof DomainEvents> | undefined,
): PostPublishedEvent {
  expect(event).toBeInstanceOf(PostPublishedEvent);
  if (!(event instanceof PostPublishedEvent)) {
    throw new Error('expected PostPublishedEvent');
  }
  return event;
}

async function expectDomainCode(
  code:
    | 'InternalCallerRequired'
    | 'PostNotFound'
    | 'InvalidCredentials'
    | 'SignInRequired'
    | 'SmsRequiresPhone'
    | 'ChannelsRequired'
    | 'ChannelsInvalid'
    | 'WebhookRequiresUrl'
    | 'WebhookUrlRejected'
    | 'UserNotFound'
    | 'UserAlreadyExists'
    | 'OrganizationNotFound'
    | 'AlreadyMember'
    | 'NotAMember',
  run: () => Promise<unknown>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(DomainError.is(error) && error.code === code).toBe(true);
    return;
  }
  expect.fail(`expected ${code}`);
}

/**
 * Signed tokens, the same `JoseSessionToken` HTTP uses. The store is in
 * memory so these tests do not need Redis. The integration test below uses
 * `RedisSessionStore`.
 */
function signedSessions(): SessionJwt {
  return new JwtSessions({
    store: new MemorySessionStore({
      identity: callerSchema,
      idleSeconds: 60,
      absoluteSeconds: 600,
    }),
    token: new JoseSessionToken({
      secrets: [generateSecret()],
      issuer: 'app-template',
      audience: 'app-template-api',
    }),
  });
}

/**
 * The HTTP handler over in-memory ports. The typed client calls it without a
 * socket. `signIn()` opens a session for `ada` and returns its token.
 * `apiAs(token)` sends `Authorization: Bearer <token>`. `post` sends a raw
 * body to check the wire.
 */
function http(
  logger: Logger = new NoopLogger(),
  sessions: SessionJwt = signedSessions(),
) {
  const publishers = recordingPublishers();
  const identity = demoIdentity();
  const api = appApi({
    users: identity.users,
    organizations: identity.organizations,
    domainEvents: publishers.domainEvents,
    logger,
  });
  const handle = createHttpHandler(createApiApp(api, sessions), {
    sessions,
    logger,
  });
  const fetch: typeof globalThis.fetch = (input, init) =>
    handle(new Request(input, init));
  const headers = (token: string | undefined): HeadersInit =>
    token === undefined ? {} : { authorization: `Bearer ${token}` };
  const rpc = (token?: string) =>
    createClient<typeof apiContract>(
      new FetchLink({ url: 'http://test/rpc', fetch, headers: headers(token) }),
    );
  return {
    publishers,
    signIn: () => sessions.toJwt(ctx.caller),
    api: rpc(),
    apiAs: rpc,
    post: (path: string, body: string, init: { token?: string } = {}) =>
      handle(
        new Request(`http://test${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...headers(init.token),
          },
          body,
        }),
      ),
  };
}

/** A signed-in client for post writes. Subscribe stays on `http().api`. */
async function signedHttp(logger?: Logger) {
  const opened = http(logger);
  const token = await opened.signIn();
  return { ...opened, token, api: opened.apiAs(token) };
}

describe('AuthenticatedUseCase', () => {
  it('rejects input the schema does not accept before execute runs', async () => {
    const save = savePost(new InMemoryPosts());
    const error = await save
      .execute(ctx, { title: 1, body: 'Text' } as never)
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );

    expect(error).toBeInstanceOf(CodedError);
    expect((error as CodedError).code).toBe('VALIDATION');
    // The guard's message. `PostEntity.create` would fail with its own.
    expect((error as CodedError).message).toBe('posts.save input is invalid');
  });
});

describe('auth', () => {
  const credentials = new StaticCredentials(demoUsers);
  const users = new InMemoryUsers(demoTenancyUsers);
  const login = composeAuth({ credentials, users }).login;
  const whoAmI = composeAuth({ credentials, users }).whoAmI;

  it('returns the caller when the password matches', async () => {
    expect(
      await login.execute({}, { userId: 'ada', password: 'password' }),
    ).toEqual({ userId: 'ada' });
  });

  it('refuses an unknown user and a wrong password the same way', async () => {
    await expectDomainCode('InvalidCredentials', () =>
      login.execute({}, { userId: 'no-such', password: 'password' }),
    );
    await expectDomainCode('InvalidCredentials', () =>
      login.execute({}, { userId: 'ada', password: 'nope' }),
    );
  });

  it('refuses a matching password when the user record is missing', async () => {
    await expectDomainCode('InvalidCredentials', () =>
      composeAuth({ credentials, users: new InMemoryUsers() }).login.execute(
        {},
        { userId: 'ada', password: 'password' },
      ),
    );
  });

  it('refuses logout and who-am-i with no caller', async () => {
    await expectDomainCode('SignInRequired', () =>
      composeAuth({ credentials, users }).logout.execute(unsigned, {}),
    );
    await expectDomainCode('SignInRequired', () =>
      whoAmI.execute(unsigned, {}),
    );
  });

  it('who-am-i returns the user the session names', async () => {
    expect((await whoAmI.execute(ctx, {})).toJSON()).toEqual({
      id: 'ada',
      name: 'Ada',
      organizationIds: ['hexok'],
    });
  });
});

describe('users', () => {
  it('creates a user with no memberships', async () => {
    const users = new InMemoryUsers();
    const created = await composeUsers({ users }).createUser.execute(
      {},
      { id: 'cam', name: 'Cam' },
    );

    expect(created.toJSON()).toEqual({
      id: 'cam',
      name: 'Cam',
      organizationIds: [],
    });
    expect((await users.get('cam'))?.toJSON()).toEqual(created.toJSON());
  });

  it('refuses a taken id', async () => {
    const users = new InMemoryUsers(demoTenancyUsers);
    await expectDomainCode('UserAlreadyExists', () =>
      composeUsers({ users }).createUser.execute(
        {},
        { id: 'ada', name: 'Ada' },
      ),
    );
  });

  it('gets a user by id', async () => {
    const users = new InMemoryUsers(demoTenancyUsers);
    expect(
      (
        await composeUsers({ users }).getUser.execute(ctx, { id: 'bea' })
      ).toJSON(),
    ).toEqual({
      id: 'bea',
      name: 'Bea',
      organizationIds: ['hexok'],
    });
  });

  it('refuses get with no caller', async () => {
    await expectDomainCode('SignInRequired', () =>
      composeUsers({ users: new InMemoryUsers() }).getUser.execute(unsigned, {
        id: 'ada',
      }),
    );
  });

  it('refuses a missing user', async () => {
    await expectDomainCode('UserNotFound', () =>
      composeUsers({ users: new InMemoryUsers() }).getUser.execute(ctx, {
        id: 'cam',
      }),
    );
  });
});

describe('organizations', () => {
  it('creates an organization and adds the caller as a member', async () => {
    const identity = demoIdentity();
    const created = await composeOrganizations(
      identity,
    ).createOrganization.execute(ctx, {
      name: 'New Co',
    });

    expect(created.props.name).toBe('New Co');
    expect(created.props.id.length).toBeGreaterThan(0);
    expect((await identity.users.get('ada'))?.props.organizationIds).toEqual([
      'hexok',
      created.props.id,
    ]);
  });

  it('lists the caller organizations', async () => {
    const identity = demoIdentity();
    const listed = await composeOrganizations(identity).listMine.execute(
      ctx,
      {},
    );

    expect(listed.map((organization) => organization.toJSON())).toEqual([
      demoOrganization,
    ]);
  });

  it('adds a member when the caller belongs to the organization', async () => {
    const users = new InMemoryUsers([
      ...demoTenancyUsers,
      { id: 'cam', name: 'Cam', organizationIds: [] },
    ]);
    const organizations = new InMemoryOrganizations([demoOrganization]);
    const member = await composeOrganizations({
      organizations,
      users,
      membership: new Membership({ users }),
    }).addMember.execute(ctx, {
      organizationId: 'hexok',
      userId: 'cam',
    });

    expect(member.props.organizationIds).toEqual(['hexok']);
  });

  it('refuses to add a member when the caller does not belong', async () => {
    const users = new InMemoryUsers([
      { id: 'ada', name: 'Ada', organizationIds: [] },
    ]);
    await expectDomainCode('NotAMember', () =>
      composeOrganizations({
        organizations: new InMemoryOrganizations([demoOrganization]),
        users,
        membership: new Membership({ users }),
      }).addMember.execute(ctx, {
        organizationId: 'hexok',
        userId: 'ada',
      }),
    );
    const stored = await users.get('ada');
    expect(stored?.props.organizationIds).toEqual([]);
  });

  it('asks for sign-in before it checks the input', async () => {
    await expectDomainCode('SignInRequired', () =>
      composeOrganizations(demoIdentity()).addMember.execute(unsigned, {
        organizationId: '',
        userId: '',
      }),
    );
  });

  it('refuses a second membership of the same organization', async () => {
    const identity = demoIdentity();
    await expectDomainCode('AlreadyMember', () =>
      composeOrganizations(identity).addMember.execute(ctx, {
        organizationId: 'hexok',
        userId: 'ada',
      }),
    );
  });

  it('refuses create when the caller user is missing', async () => {
    const users = new InMemoryUsers();
    await expectDomainCode('UserNotFound', () =>
      composeOrganizations({
        users,
        organizations: new InMemoryOrganizations(),
        membership: new Membership({ users }),
      }).createOrganization.execute(ctx, { name: 'New Co' }),
    );
  });

  it('refuses create, add-member, and list-mine with no caller', async () => {
    const identity = demoIdentity();
    await expectDomainCode('SignInRequired', () =>
      composeOrganizations(identity).createOrganization.execute(unsigned, {
        name: 'New Co',
      }),
    );
    await expectDomainCode('SignInRequired', () =>
      composeOrganizations(identity).addMember.execute(unsigned, {
        organizationId: 'hexok',
        userId: 'ada',
      }),
    );
    await expectDomainCode('SignInRequired', () =>
      composeOrganizations(identity).listMine.execute(unsigned, {}),
    );
  });
});

describe('signed-in post writes', () => {
  it('refuses save, publish, and unpublish with no caller', async () => {
    const posts = new InMemoryPosts();
    const domainEvents = new RecordingDomainEvents();
    await expectDomainCode('SignInRequired', () =>
      savePost(posts).execute(unsigned, {
        organizationId: demoOrganization.id,
        title: 'Hello',
        body: 'Text',
      }),
    );
    await expectDomainCode('SignInRequired', () =>
      postsApp({ posts, domainEvents }).publishPost.execute(unsigned, {
        id: 'post-1',
        emailSubscribers: false,
      }),
    );
    await expectDomainCode('SignInRequired', () =>
      postsApp({ posts, domainEvents }).unpublishPost.execute(unsigned, {
        id: 'post-1',
      }),
    );
  });

  it('refuses save when the caller is not a member', async () => {
    const posts = new InMemoryPosts();
    await expectDomainCode('NotAMember', () =>
      savePost(posts, {
        users: new InMemoryUsers([
          { id: 'ada', name: 'Ada', organizationIds: [] },
        ]),
        organizations: demoIdentity().organizations,
      }).execute(ctx, {
        organizationId: demoOrganization.id,
        title: 'Hello',
        body: 'Text',
      }),
    );
  });
});

describe('SavePost', () => {
  it('assigns an id and stores a draft when id is omitted', async () => {
    const posts = new InMemoryPosts();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });

    expect(saved.props.id.length).toBeGreaterThan(0);
    expect(saved.props.status).toBe('draft');
    expect(saved.isNew).toBe(false);
    const stored = await posts.get(saved.props.id);
    expect(stored?.props.id).toBe(saved.props.id);
    expect(stored?.props.title).toBe('Hello');
    expect(stored?.props.body).toBe('Text');
    expect(stored?.props.status).toBe('draft');
  });

  it('updates the title and keeps status for an existing id', async () => {
    const posts = new InMemoryPosts();
    const save = savePost(posts);
    const saved = await save.execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });
    const updated = await save.execute(ctx, {
      id: saved.props.id,
      organizationId: demoOrganization.id,
      title: 'Next',
      body: 'Text',
    });

    expect(updated.props.id).toBe(saved.props.id);
    expect(updated.props.title).toBe('Next');
    expect(updated.props.status).toBe('draft');
    const stored = await posts.get(saved.props.id);
    expect(stored?.props.title).toBe('Next');
    expect(stored?.props.status).toBe('draft');
  });
});

describe('PublishPost', () => {
  it('publishes a draft and records emailSubscribers true', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });
    const published = await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishPost.execute(ctx, {
      id: saved.props.id,
      emailSubscribers: true,
    });

    expect(published.props.status).toBe('published');
    expect(publishers.domainEvents.events).toHaveLength(1);
    const event = publishedEvent(publishers.domainEvents.events[0]);
    expect(event.payload.postId).toBe(saved.props.id);
    expect(event.payload.emailSubscribers).toBe(true);
    expect((await posts.get(saved.props.id))?.props.status).toBe('published');
  });

  it('records emailSubscribers false', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });
    await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishPost.execute(ctx, {
      id: saved.props.id,
      emailSubscribers: false,
    });

    expect(publishers.domainEvents.events).toHaveLength(1);
    expect(
      publishedEvent(publishers.domainEvents.events[0]).payload
        .emailSubscribers,
    ).toBe(false);
  });

  it('throws PostNotFound for a missing id', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    await expectDomainCode('PostNotFound', () =>
      postsApp({
        posts,
        domainEvents: publishers.domainEvents,
      }).publishPost.execute(ctx, {
        id: 'missing',
        emailSubscribers: true,
      }),
    );
    expect(publishers.domainEvents.events).toHaveLength(0);
  });

  it('stores a future publishAt and emits nothing', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });
    const publishAt = new Date(Date.now() + 60_000).toISOString();
    const scheduled = await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishPost.execute(ctx, {
      id: saved.props.id,
      emailSubscribers: true,
      publishAt,
    });

    expect(scheduled.props.status).toBe('scheduled');
    expect(scheduled.props.publishAt).toBe(publishAt);
    expect(scheduled.props.emailSubscribers).toBe(true);
    expect(publishers.domainEvents.events).toHaveLength(0);
  });

  it('publishes immediately when publishAt is not in the future', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });
    const published = await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishPost.execute(ctx, {
      id: saved.props.id,
      emailSubscribers: false,
      publishAt: new Date(Date.now() - 1000).toISOString(),
    });

    expect(published.props.status).toBe('published');
    expect(published.props.publishAt).toBeNull();
    expect(publishers.domainEvents.events).toHaveLength(1);
  });
});

describe('UnpublishPost', () => {
  it('turns a published post into a draft and records PostUnpublishedEvent', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });
    await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishPost.execute(ctx, {
      id: saved.props.id,
      emailSubscribers: true,
    });
    expect(publishers.domainEvents.events).toHaveLength(1);

    const draft = await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).unpublishPost.execute(ctx, {
      id: saved.props.id,
    });

    expect(draft.props.status).toBe('draft');
    expect(draft.props.publishAt).toBeNull();
    expect((await posts.get(saved.props.id))?.props.status).toBe('draft');
    expect(publishers.domainEvents.events).toHaveLength(2);
    const unpublished = publishers.domainEvents.events[1];
    expect(unpublished).toBeInstanceOf(PostUnpublishedEvent);
    if (!(unpublished instanceof PostUnpublishedEvent)) {
      throw new Error('expected PostUnpublishedEvent');
    }
    expect(unpublished.payload.postId).toBe(saved.props.id);
    expect(unpublished.payload.title).toBe('Hello');
  });

  it('cancels a scheduled post without an unpublished event', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });
    await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishPost.execute(ctx, {
      id: saved.props.id,
      emailSubscribers: true,
      publishAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const draft = await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).unpublishPost.execute(ctx, { id: saved.props.id });

    expect(draft.props.status).toBe('draft');
    expect(draft.props.publishAt).toBeNull();
    expect(publishers.domainEvents.events).toHaveLength(0);
  });
});

describe('PublishDuePosts', () => {
  it('publishes a post whose publishAt has passed', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Due',
      body: 'Text',
    });
    const publishAt = new Date(Date.now() + 60_000).toISOString();
    await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishPost.execute(ctx, {
      id: saved.props.id,
      emailSubscribers: true,
      publishAt,
    });
    const stored = await posts.get(saved.props.id);
    if (stored === null) throw new Error('expected stored post');
    stored.set((draft) => {
      draft.publishAt = new Date(Date.now() - 1000).toISOString();
    });
    await posts.save(stored);

    const count = await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishDuePosts.execute(InternalUseCase.call());

    expect(count).toBe(1);
    expect((await posts.get(saved.props.id))?.props.status).toBe('published');
    expect(publishers.domainEvents.events).toHaveLength(1);
    expect(
      publishedEvent(publishers.domainEvents.events[0]).payload
        .emailSubscribers,
    ).toBe(true);
  });

  it('leaves a future post scheduled', async () => {
    const posts = new InMemoryPosts();
    const publishers = recordingPublishers();
    const saved = await savePost(posts).execute(ctx, {
      id: undefined,
      organizationId: demoOrganization.id,
      title: 'Later',
      body: 'Text',
    });
    await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishPost.execute(ctx, {
      id: saved.props.id,
      emailSubscribers: false,
      publishAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const count = await postsApp({
      posts,
      domainEvents: publishers.domainEvents,
    }).publishDuePosts.execute(InternalUseCase.call());

    expect(count).toBe(0);
    expect((await posts.get(saved.props.id))?.props.status).toBe('scheduled');
    expect(publishers.domainEvents.events).toHaveLength(0);
  });
});

describe('SubscribeToPosts', () => {
  it('returns the same id when the email is already subscribed', async () => {
    const subscribers = new InMemorySubscribers();
    const publishers = recordingPublishers();
    const subscribe = subscribeTo({
      subscribers,
      domainEvents: publishers.domainEvents,
    });
    const first = await subscribe.execute(ctx, {
      organizationId: demoOrganization.id,
      email: 'ada@ex.com',
      channels: ['email'],
    });
    const second = await subscribe.execute(ctx, {
      organizationId: demoOrganization.id,
      email: 'ada@ex.com',
      channels: ['email'],
    });

    expect(second.props.id).toBe(first.props.id);
    const listed = await subscribers.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.props.email).toBe('ada@ex.com');
    expect(listed[0]?.props.id).toBe(first.props.id);
    expect(publishers.domainEvents.events).toHaveLength(1);
    const joined = publishers.domainEvents.events[0];
    expect(joined).toBeInstanceOf(SubscriberJoinedEvent);
    if (!(joined instanceof SubscriberJoinedEvent)) {
      throw new Error('expected SubscriberJoinedEvent');
    }
    expect(joined.payload.subscriberId).toBe(first.props.id);
    expect(joined.payload.email).toBe('ada@ex.com');
    expect(joined.payload.channels).toEqual(['email']);
  });

  it('treats the same email in two organizations as two subscribers', async () => {
    const subscribers = new InMemorySubscribers();
    const identity = demoIdentity();
    await identity.organizations.save(
      OrganizationEntity.create({ id: 'other', name: 'Other' }),
    );
    const subscribe = subscribeTo({
      subscribers,
      organizations: identity.organizations,
    });
    const hexok = await subscribe.execute(ctx, {
      organizationId: demoOrganization.id,
      email: 'ada@ex.com',
      channels: ['email'],
    });
    const other = await subscribe.execute(ctx, {
      organizationId: 'other',
      email: 'ada@ex.com',
      channels: ['email'],
    });
    expect(other.props.id).not.toBe(hexok.props.id);
    expect(await subscribers.list()).toHaveLength(2);
  });

  it('stores email, sms, or both and rejects sms without a phone', async () => {
    const subscribers = new InMemorySubscribers();
    const subscribe = subscribeTo({ subscribers });
    const both = await subscribe.execute(ctx, {
      organizationId: demoOrganization.id,
      email: 'ada@ex.com',
      phone: '+15550001111',
      channels: ['email', 'sms'],
    });
    expect(both.props.channels).toEqual(['email', 'sms']);
    const smsOnly = await subscribe.execute(ctx, {
      organizationId: demoOrganization.id,
      email: 'bea@ex.com',
      phone: '+15550002222',
      channels: ['sms'],
    });
    expect(smsOnly.props.channels).toEqual(['sms']);
    expect(smsOnly.props.phone).toBe('+15550002222');
    await expectDomainCode('SmsRequiresPhone', () =>
      subscribe.execute(ctx, {
        organizationId: demoOrganization.id,
        email: 'cy@ex.com',
        channels: ['sms'],
      }),
    );
    await expectDomainCode('ChannelsRequired', () =>
      subscribe.execute(ctx, {
        organizationId: demoOrganization.id,
        email: 'cy@ex.com',
        channels: [],
      }),
    );
    await expectDomainCode('ChannelsInvalid', () =>
      subscribe.execute(ctx, {
        organizationId: demoOrganization.id,
        email: 'cy@ex.com',
        channels: ['email', 'email'],
      }),
    );
  });

  it('stores a webhook subscriber without email or sms delivery', async () => {
    const subscribers = new InMemorySubscribers();
    const subscribe = subscribeTo({ subscribers });
    const subscriber = await subscribe.execute(ctx, {
      organizationId: demoOrganization.id,
      email: 'ada@ex.com',
      channels: ['webhook'],
      url: ' https://ada.example/hooks ',
    });
    expect(subscriber.props.channels).toEqual(['webhook']);
    expect(subscriber.props.phone).toBeUndefined();
    expect(subscriber.props.webhookUrl).toBe('https://ada.example/hooks');
    expect(subscriber.props.webhookSecret?.startsWith('whsec_')).toBe(true);
    const again = await subscribe.execute(ctx, {
      organizationId: demoOrganization.id,
      email: 'ada@ex.com',
      channels: ['email'],
      url: 'https://other.example/hooks',
    });
    expect(again.props.id).toBe(subscriber.props.id);
    expect(again.props.channels).toEqual(['webhook']);
    expect(again.props.webhookUrl).toBe('https://ada.example/hooks');
    expect(again.props.webhookSecret).toBe(subscriber.props.webhookSecret);
  });

  it('rejects a webhook without a url, and an unsafe url', async () => {
    const subscribers = new InMemorySubscribers();
    const subscribe = subscribeTo({
      subscribers,
      checkWebhookUrl: async () => {
        throw WebhookError.UnsafeUrl({ reason: 'blocked' });
      },
    });
    await expectDomainCode('WebhookRequiresUrl', () =>
      subscribe.execute(ctx, {
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['webhook'],
      }),
    );
    try {
      await subscribe.execute(ctx, {
        organizationId: demoOrganization.id,
        email: 'bea@ex.com',
        channels: ['webhook'],
        url: 'http://127.0.0.1/hooks',
      });
      expect.fail('expected WebhookUrlRejected');
    } catch (error) {
      expect(DomainError.is(error) && error.code === 'WebhookUrlRejected').toBe(
        true,
      );
      if (!DomainError.is(error) || error.code !== 'WebhookUrlRejected') {
        throw error;
      }
      expect(error.data.reason).toBe('blocked');
    }
  });
});

function published(emailSubscribers: boolean): PostPublishedEvent {
  return new PostPublishedEvent({
    postId: 'post-1',
    organizationId: demoOrganization.id,
    title: 'Hello',
    emailSubscribers,
  });
}

describe('PostPublishedWebhookHandler', () => {
  it('publishes the public event, without internal fields, under a stable eventId', async () => {
    const published: unknown[] = [];
    const handler = withDelivery({
      email: new RecordingEmail(),
      webhooks: {
        publish: async (input) => {
          published.push({
            organizationId: input.organizationId,
            eventId: input.eventId,
            token: input.event.token,
            payload: input.event.payload,
          });
          return 'msg_test';
        },
      },
    }).postPublishedWebhook;
    await handler.handle(
      new PostPublishedEvent({
        postId: 'post-1',
        organizationId: demoOrganization.id,
        title: 'Hello',
        emailSubscribers: true,
      }),
    );
    expect(published).toEqual([
      {
        organizationId: demoOrganization.id,
        eventId: 'post.published:post-1',
        token: 'post.published',
        payload: { postId: 'post-1', title: 'Hello' },
      },
    ]);
  });
});

describe('SubscriberPostPublishedWebhookHandler', () => {
  it('publishes once when emailSubscribers is true, and nothing when it is false', async () => {
    const recorded = new RecordingWebhooks();
    const handler = withDelivery({
      email: new RecordingEmail(),
      webhooks: recorded.webhooks,
    }).subscriberPostPublishedWebhook;
    await handler.handle(published(false));
    expect(recorded.published).toEqual([]);
    await handler.handle(published(true));
    expect(recorded.published).toEqual([
      {
        organizationId: demoOrganization.id,
        eventId: 'subscriber.post.published:post-1',
        token: 'subscriber.post.published',
        payload: { postId: 'post-1', title: 'Hello' },
      },
    ]);
  });
});

describe('SubscriberPostUnpublishedWebhookHandler', () => {
  it('publishes one public event for the removed post', async () => {
    const recorded = new RecordingWebhooks();
    await withDelivery({
      email: new RecordingEmail(),
      webhooks: recorded.webhooks,
    }).subscriberPostUnpublishedWebhook.handle(
      new PostUnpublishedEvent({
        postId: 'post-1',
        organizationId: demoOrganization.id,
        title: 'Hello',
      }),
    );
    expect(recorded.published).toEqual([
      {
        organizationId: demoOrganization.id,
        eventId: 'subscriber.post.unpublished:post-1',
        token: 'subscriber.post.unpublished',
        payload: { postId: 'post-1', title: 'Hello' },
      },
    ]);
  });
});

describe('EmailSubscribersHandler', () => {
  async function handlerWithOneSubscriber() {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    return {
      handler: withDelivery({ subscribers, email }).emailSubscribers,
      email,
    };
  }

  it('sends nothing when emailSubscribers is false', async () => {
    const { handler, email } = await handlerWithOneSubscriber();
    await handler.handle(published(false));
    expect(email.sent).toEqual([]);
  });

  it('sends one email with the post title when emailSubscribers is true', async () => {
    const { handler, email } = await handlerWithOneSubscriber();
    await handler.handle(published(true));
    expect(email.sent).toEqual([
      {
        to: ['ada@ex.com'],
        from,
        subject: 'New post',
        text: 'Hello',
        idempotencyKey: 'posts.published:post-1:sub-1',
      },
    ]);
  });

  it('does not email a subscriber of another organization', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: 'other',
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    await withDelivery({ subscribers, email }).emailSubscribers.handle(
      published(true),
    );
    expect(email.sent).toEqual([]);
  });

  it('sends one email per subscriber', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-2',
        organizationId: demoOrganization.id,
        email: 'bea@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    await withDelivery({ subscribers, email }).emailSubscribers.handle(
      published(true),
    );
    expect(email.sent).toEqual([
      {
        to: ['ada@ex.com'],
        from,
        subject: 'New post',
        text: 'Hello',
        idempotencyKey: 'posts.published:post-1:sub-1',
      },
      {
        to: ['bea@ex.com'],
        from,
        subject: 'New post',
        text: 'Hello',
        idempotencyKey: 'posts.published:post-1:sub-2',
      },
    ]);
  });

  it('texts only when sms is chosen', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        phone: '+15550001111',
        channels: ['email', 'sms'],
      }),
    );
    const email = new RecordingEmail();
    const sms = new RecordingSms();
    await withDelivery({ subscribers, email, sms }).emailSubscribers.handle(
      published(true),
    );
    expect(sms.sent).toEqual([{ to: '+15550001111', body: 'Hello' }]);
    expect(email.sent).toHaveLength(1);
  });

  it('does not text an email-only subscriber who stored a phone', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        phone: '+15550001111',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    const sms = new RecordingSms();
    await withDelivery({ subscribers, email, sms }).emailSubscribers.handle(
      published(true),
    );
    expect(email.sent).toHaveLength(1);
    expect(sms.sent).toEqual([]);
  });

  it('does not email an sms-only subscriber', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        phone: '+15550001111',
        channels: ['sms'],
      }),
    );
    const email = new RecordingEmail();
    const sms = new RecordingSms();
    await withDelivery({ subscribers, email, sms }).emailSubscribers.handle(
      published(true),
    );
    expect(email.sent).toEqual([]);
    expect(sms.sent).toEqual([{ to: '+15550001111', body: 'Hello' }]);
  });

  it('logs a failed sms and still emails the next subscriber', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        phone: '+15550001111',
        channels: ['email', 'sms'],
      }),
    );
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-2',
        organizationId: demoOrganization.id,
        email: 'bea@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    const sms = new RecordingSms();
    const logger = new MemoryLogger();
    sms.fail = SmsError.Unsubscribed();
    await withDelivery({
      subscribers,
      email,
      sms,
      logger,
    }).emailSubscribers.handle(published(true));
    expect(email.sent).toHaveLength(2);
    expect(logger.records).toHaveLength(1);
    expect(logger.records[0]?.fields).toEqual({ subscriberId: 'sub-1' });
  });

  it('logs a rejected email and still sends to the next subscriber', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-2',
        organizationId: demoOrganization.id,
        email: 'bea@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    const logger = new MemoryLogger();
    email.fail = EmailError.Rejected();
    await withDelivery({
      subscribers,
      email,
      sms: new RecordingSms(),
      logger,
    }).emailSubscribers.handle(published(true));
    expect(email.sent).toEqual([
      {
        to: ['bea@ex.com'],
        from,
        subject: 'New post',
        text: 'Hello',
        idempotencyKey: 'posts.published:post-1:sub-2',
      },
    ]);
    expect(logger.records).toHaveLength(1);
    expect(logger.records[0]?.fields).toEqual({ subscriberId: 'sub-1' });
  });

  it('logs a KeyConflict and moves on, so the queue does not retry it', async () => {
    const subscribers = new InMemorySubscribers();
    for (const id of ['sub-1', 'sub-2']) {
      await subscribers.save(
        SubscriberEntity.create({
          id,
          organizationId: demoOrganization.id,
          email: `${id}@ex.com`,
          channels: ['email'],
        }),
      );
    }
    const email = new RecordingEmail();
    const logger = new MemoryLogger();
    email.fail = EmailError.KeyConflict();
    await expect(
      withDelivery({
        subscribers,
        email,
        sms: new RecordingSms(),
        logger,
      }).emailSubscribers.handle(published(true)),
    ).resolves.toBeUndefined();
    expect(email.sent.map((sent) => sent.to)).toEqual([['sub-2@ex.com']]);
    expect(logger.records).toHaveLength(1);
    expect(logger.records[0]?.error).toMatchObject({
      name: 'email.KeyConflict',
    });
  });

  it('rethrows a transient mail failure and skips SMS', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        phone: '+15550001111',
        channels: ['email', 'sms'],
      }),
    );
    const email = new RecordingEmail();
    const sms = new RecordingSms();
    const handler = withDelivery({ subscribers, email, sms }).emailSubscribers;
    email.fail = EmailError.RateLimited();
    await expect(handler.handle(published(true))).rejects.toSatisfy(
      (error: unknown) => EmailError.is(error) && error.code === 'RateLimited',
    );
    expect(sms.sent).toEqual([]);

    email.fail = EmailError.Unavailable();
    await expect(handler.handle(published(true))).rejects.toSatisfy(
      (error: unknown) => EmailError.is(error) && error.code === 'Unavailable',
    );
  });

  it('rethrows an error that is not a mail or SMS catalog member', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    email.fail = new Error('down');
    await expect(
      withDelivery({ subscribers, email }).emailSubscribers.handle(
        published(true),
      ),
    ).rejects.toThrow('down');
  });
});

describe('SubscriberReminder', () => {
  it('sends the standing reminder to each subscriber', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    const recorded = new RecordingWebhooks();

    const sent = await withSubscriberDelivery({
      subscribers,
      email,
      webhooks: recorded.webhooks,
    }).reminder.execute(InternalUseCase.call());

    expect(sent).toBe(1);
    const day = new Date().toISOString().slice(0, 10);
    expect(recorded.published).toEqual([
      {
        organizationId: demoOrganization.id,
        eventId: `subscriber.reminder:${day}:${demoOrganization.id}`,
        token: 'subscriber.reminder',
        payload: { day },
      },
    ]);
    expect(email.sent).toEqual([
      {
        to: ['ada@ex.com'],
        from,
        subject: 'Posts you follow',
        text: 'A published post is waiting.',
        idempotencyKey: `subscribers.remind:${day}:sub-1`,
      },
    ]);
  });

  it('sends nothing when the schedule signal is already aborted', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    const recorded = new RecordingWebhooks();
    const controller = new AbortController();
    controller.abort();
    const sent = await withSubscriberDelivery({
      subscribers,
      email,
      webhooks: recorded.webhooks,
    }).reminder.execute(InternalUseCase.call(controller.signal));
    expect(sent).toBe(0);
    expect(email.sent).toEqual([]);
    expect(recorded.published).toEqual([]);
  });

  it('registers a daily UTC job that runs the reminder', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    const reminder = withSubscriberDelivery({
      subscribers,
      email,
      webhooks: silentWebhooks,
    }).reminder;
    const job = reminder.registration();

    expect(job.name).toBe('subscriber-reminder');
    expect(job.cron).toBe('0 0 * * *');
    expect(job.timezone).toBe('UTC');
    await job.onTick({ signal: new AbortController().signal });
    expect(email.sent).toHaveLength(1);
  });
});

describe('EmailUnpublishedHandler', () => {
  it('emails the post title when a post is unpublished', async () => {
    const subscribers = new InMemorySubscribers();
    await subscribers.save(
      SubscriberEntity.create({
        id: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    const email = new RecordingEmail();
    const handler = withDelivery({ subscribers, email }).emailUnpublished;
    await handler.handle(
      new PostUnpublishedEvent({
        postId: 'post-1',
        organizationId: demoOrganization.id,
        title: 'Hello',
      }),
    );
    expect(email.sent).toEqual([
      {
        to: ['ada@ex.com'],
        from,
        subject: 'Post removed',
        text: 'Hello',
        idempotencyKey: 'posts.unpublished:post-1:sub-1',
      },
    ]);
  });
});

describe('WelcomeSubscriberHandler', () => {
  it('sends one welcome email to the new subscriber', async () => {
    const email = new RecordingEmail();
    const sms = new RecordingSms();
    const handler = withSubscriberDelivery({
      email,
      sms,
      webhooks: silentWebhooks,
    }).welcome;
    await handler.handle(
      new SubscriberJoinedEvent({
        subscriberId: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['email'],
      }),
    );
    expect(email.sent).toEqual([
      {
        to: ['ada@ex.com'],
        from,
        subject: 'Welcome',
        text: 'You are subscribed.',
        idempotencyKey: 'subscribers.joined:sub-1',
      },
    ]);
    expect(sms.sent).toEqual([]);
  });

  it('texts a welcome when sms is the only channel', async () => {
    const email = new RecordingEmail();
    const sms = new RecordingSms();
    const handler = withSubscriberDelivery({
      email,
      sms,
      webhooks: silentWebhooks,
    }).welcome;
    await handler.handle(
      new SubscriberJoinedEvent({
        subscriberId: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        phone: '+15550001111',
        channels: ['sms'],
      }),
    );
    expect(email.sent).toEqual([]);
    expect(sms.sent).toEqual([
      { to: '+15550001111', body: 'You are subscribed.' },
    ]);
  });

  it('publishes a welcome to that subscriber when webhook is a channel', async () => {
    const recorded = new RecordingWebhooks();
    await withSubscriberDelivery({
      email: new RecordingEmail(),
      webhooks: recorded.webhooks,
    }).welcome.handle(
      new SubscriberJoinedEvent({
        subscriberId: 'sub-1',
        organizationId: demoOrganization.id,
        email: 'ada@ex.com',
        channels: ['webhook'],
      }),
    );
    expect(recorded.published).toEqual([
      {
        organizationId: demoOrganization.id,
        eventId: 'subscriber.welcome:sub-1',
        endpointIds: ['sub-1'],
        token: 'subscriber.welcome',
        payload: { subscriberId: 'sub-1' },
      },
    ]);
  });
});

describe('HTTP', () => {
  it('posts.save returns a draft with an id', async () => {
    const { api } = await signedHttp();

    const draft = await api.posts.save({
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });

    expect(draft.title).toBe('Hello');
    expect(draft.id.length).toBeGreaterThan(0);
    expect(draft.status).toBe('draft');
  });

  it('posts.publish returns published and records the flag', async () => {
    const { api, publishers } = await signedHttp();
    const draft = await api.posts.save({
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });

    const post = await api.posts.publish({
      id: draft.id,
      emailSubscribers: true,
    });

    expect(post.status).toBe('published');
    expect(publishers.domainEvents.events).toHaveLength(1);
    expect(
      publishedEvent(publishers.domainEvents.events[0]).payload
        .emailSubscribers,
    ).toBe(true);
  });

  it('subscribers.subscribe returns the email', async () => {
    const { api } = http();

    const subscriber = await api.subscribers.subscribe({
      organizationId: demoOrganization.id,
      email: 'ada@ex.com',
      channels: ['email'],
    });

    expect(subscriber.email).toBe('ada@ex.com');
  });

  it('sends a declared domain error with its data', async () => {
    const { api } = await signedHttp();

    const result = await asResult(
      api.posts.publish({ id: 'missing', emailSubscribers: false }),
    );

    if (result.ok) throw new Error('expected an error');
    expect(result.error.status).toBe(404);
    if (result.error.code !== 'PostNotFound') throw result.error;
    expect(result.error.data.id).toBe('missing');
  });

  it('answers a published post with 409 and the error envelope', async () => {
    const { api, post, token } = await signedHttp();
    const draft = await api.posts.save({
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });
    await api.posts.publish({ id: draft.id, emailSubscribers: false });

    const response = await post(
      '/rpc/posts/publish',
      JSON.stringify({ input: { id: draft.id } }),
      { token },
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'AlreadyPublished', message: 'Post is already published' },
    });
  });

  it('answers invalid input with 422 and the issues', async () => {
    const { post } = http();

    const response = await post(
      '/rpc/subscribers/subscribe',
      JSON.stringify({
        input: {
          organizationId: demoOrganization.id,
          email: 'ada@ex.com',
          channels: ['fax'],
        },
      }),
    );

    expect(response.status).toBe(422);
    const body = (await response.json()) as {
      error: { code: string; data: { issues: Array<{ path: unknown[] }> } };
    };
    expect(body.error.code).toBe('VALIDATION');
    expect(body.error.data.issues[0]?.path).toEqual(['channels', 0]);
  });

  it('answers malformed JSON with 400', async () => {
    const { post } = http();

    const response = await post('/rpc/posts/save', '{"input":');

    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('BAD_REQUEST');
  });

  it('answers a path outside both prefixes with 404', async () => {
    const { post } = http();

    const response = await post('/posts', '{}');

    expect(response.status).toBe(404);
  });

  it('refuses a post write with no caller', async () => {
    const { api } = http();

    const result = await asResult(
      api.posts.save({
        organizationId: demoOrganization.id,
        title: 'Hello',
        body: 'Text',
      }),
    );

    if (result.ok) throw new Error('expected an error');
    expect(result.error.status).toBe(401);
    expect(result.error.code).toBe('SignInRequired');
  });

  it('reads the caller from a session token', async () => {
    const { apiAs, signIn } = http();
    const token = await signIn();

    const draft = await apiAs(token).posts.save({
      organizationId: demoOrganization.id,
      title: 'Hello',
      body: 'Text',
    });

    expect(draft.title).toBe('Hello');
  });

  it('auth.login returns a token for a known password', async () => {
    const { api, apiAs } = http();

    const { token } = await api.auth.login({
      userId: 'ada',
      password: 'password',
    });

    expect(await apiAs(token).auth.whoAmI({})).toEqual({
      id: 'ada',
      name: 'Ada',
      organizationIds: ['hexok'],
    });
  });

  it('auth.login refuses a wrong password without echoing it', async () => {
    const { api } = http();

    const result = await asResult(
      api.auth.login({ userId: 'ada', password: 'nope' }),
    );

    if (result.ok) throw new Error('expected an error');
    expect(result.error.status).toBe(401);
    expect(result.error.code).toBe('InvalidCredentials');
    expect(JSON.stringify(result.error)).not.toContain('nope');
  });

  it('auth.whoAmI returns the caller the token proves', async () => {
    const { apiAs, signIn } = http();
    const token = await signIn();

    expect(await apiAs(token).auth.whoAmI({})).toEqual({
      id: 'ada',
      name: 'Ada',
      organizationIds: ['hexok'],
    });
  });

  it('auth.whoAmI without a token is 401', async () => {
    const { api } = http();

    const result = await asResult(api.auth.whoAmI({}));

    if (result.ok) throw new Error('expected an error');
    expect(result.error.status).toBe(401);
    expect(result.error.code).toBe('SignInRequired');
  });

  it('auth.logout ends the session the token names', async () => {
    const { apiAs, signIn } = http();
    const token = await signIn();
    const other = await signIn();

    expect(await apiAs(token).auth.logout({})).toBeNull();

    const again = await asResult(
      apiAs(token).posts.save({
        organizationId: demoOrganization.id,
        title: 'Hello',
        body: 'Text',
      }),
    );
    if (again.ok) throw new Error('expected an error');
    expect(again.error.status).toBe(401);
    expect(again.error.code).toBe('Unauthenticated');
    // Another sign-in of the same user keeps its own session.
    const kept = await apiAs(other).posts.save({
      organizationId: demoOrganization.id,
      title: 'Hi',
      body: 'Text',
    });
    expect(kept.title).toBe('Hi');
  });

  it('answers auth.logout without a token with 401', async () => {
    const { api } = http();

    const result = await asResult(api.auth.logout({}));

    if (result.ok) throw new Error('expected an error');
    expect(result.error.status).toBe(401);
    expect(result.error.code).toBe('SignInRequired');
  });

  it('users.create is public and organizations.listMine returns the seeded org', async () => {
    const opened = http();
    const created = await opened.api.users.create({
      id: 'cam',
      name: 'Cam',
    });
    expect(created).toEqual({ id: 'cam', name: 'Cam', organizationIds: [] });

    const api = opened.apiAs(await opened.signIn());
    expect(await api.users.get({ id: 'cam' })).toEqual(created);
    expect(await api.organizations.listMine({})).toEqual([demoOrganization]);
  });

  it('organizations.create adds the caller and addMember joins another user', async () => {
    const opened = http();
    await opened.api.users.create({ id: 'cam', name: 'Cam' });
    const api = opened.apiAs(await opened.signIn());

    const organization = await api.organizations.create({ name: 'New Co' });
    expect(organization.name).toBe('New Co');
    expect((await api.auth.whoAmI({})).organizationIds).toEqual([
      'hexok',
      organization.id,
    ]);

    const member = await api.organizations.addMember({
      organizationId: organization.id,
      userId: 'cam',
    });
    expect(member.organizationIds).toEqual([organization.id]);
  });

  it('answers a token the authenticator rejects with 401', async () => {
    const logger = new MemoryLogger();
    const { post } = http(logger);

    const response = await post(
      '/rpc/posts/save',
      JSON.stringify({ input: { title: 'Hello', body: 'Text' } }),
      { token: 'wrong' },
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'Unauthenticated', message: 'The token is not valid' },
    });
    // Not a signed token. The client does not see `invalid`.
    expect(logger.records).toEqual([
      expect.objectContaining({
        level: 'warn',
        message: 'authentication refused',
        fields: { code: 'invalid' },
      }),
    ]);
  });
});

if (process.env.CI && !process.env.REDIS_URL) {
  throw new Error('REDIS_URL is required when CI is set');
}

describe.skipIf(!process.env.REDIS_URL)(
  'auth on Redis behind signed tokens',
  () => {
    it('login stores the caller in Redis and returns a token that does not name them', async () => {
      const url = process.env.REDIS_URL ?? '';
      const { sessions, store } = createSessions({
        session: sessionConfig({}),
        token: joseConfig({
          AUTH_TOKEN_SECRETS: generateSecret(),
          AUTH_TOKEN_ISSUER: 'app-template',
          AUTH_TOKEN_AUDIENCE: 'app-template-api',
        }),
        redisUrl: url,
        logger: new NoopLogger(),
      });
      await store.start();
      const redis = await connectRedis(url);
      try {
        const { api, apiAs } = http(new NoopLogger(), sessions);
        const { token } = await api.auth.login({
          userId: 'ada',
          password: 'password',
        });
        const [encodedHeader, encodedPayload] = token.split('.');
        expect(token.split('.')).toHaveLength(3);
        expect(json(encodedHeader)).toMatchObject({
          alg: 'HS256',
          typ: 'session+jwt',
        });
        const payload = json(encodedPayload);
        expect(payload).not.toHaveProperty('userId');
        const id = payload.jti;
        expect(typeof id).toBe('string');

        const key = sessionKey(String(id), 'app-template:session:');
        expect(JSON.parse((await redis.hGetAll(key)).i ?? '')).toEqual({
          userId: 'ada',
        });
        expect(await apiAs(token).auth.whoAmI({})).toEqual({
          id: 'ada',
          name: 'Ada',
          organizationIds: ['hexok'],
        });
        expect(await apiAs(token).auth.logout({})).toBeNull();
        expect(await redis.hGetAll(key)).toEqual({});
      } finally {
        await redis.close();
        await store.stop();
      }
    });
  },
);

function json(part: string | undefined): Record<string, unknown> {
  return JSON.parse(Buffer.from(part ?? '', 'base64url').toString()) as Record<
    string,
    unknown
  >;
}
