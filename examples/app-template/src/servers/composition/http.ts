import { pathToFileURL } from 'node:url';
import { sessionConfig } from '@hexok/auth';
import { joseConfig } from '@hexok/auth-jose';
import { preflight } from '@hexok/preflight';
import { serve } from 'srvx';
import { demoUsers } from '#adapters/auth/demo-users.js';
import { seedDemoTenancy } from '#adapters/auth/seed-demo-tenancy.js';
import { StaticCredentials } from '#adapters/auth/static-credentials.js';
import { pingRedis } from '#adapters/redis/ping-redis.js';
import type { Env } from '#config/env.js';
import { httpConfig } from '#config/http-config.js';
import { loggerConfig } from '#config/logger-config.js';
import { redisConfig } from '#config/redis-config.js';
import { webhookSendConfig } from '#config/webhook-send-config.js';
import { createApiApp } from '#edge/api-app.js';
import { createHttpHandler } from '#edge/http-handler.js';
import { composeAuth } from '#features/auth/compose.js';
import { composeOrganizations } from '#features/organizations/compose.js';
import { composePosts } from '#features/posts/compose.js';
import { composeSubscribers } from '#features/subscribers/compose.js';
import { composeUsers } from '#features/users/compose.js';
import { Membership } from '#shared/services/membership.js';
import { createPublishers } from './domain-event-publishers.js';
import { startMaintenance } from './maintenance.js';
import { createRuntime } from './runtime.js';
import { createSessions } from './sessions.js';
import { onShutdown } from './shutdown.js';
import { createWebhookUrlChecker } from './webhook-url-checker.js';

export async function main(env: Env): Promise<void> {
  // All of these fail before the server listens. Config comes first, so one run names every variable that is wrong.
  const { redis, listen, logs, webhookSend, session, token } = await preflight({
    redis: () => redisConfig(env),
    listen: () => httpConfig(env),
    logs: () => loggerConfig(env),
    webhookSend: () => webhookSendConfig(env),
    session: () => sessionConfig(env),
    token: () => joseConfig(env),
  });
  await preflight({ redis: (signal) => pingRedis(redis.url, signal) });
  const runtime = await createRuntime({ redis, logger: logs });
  // Only HTTP reads tokens, so only HTTP builds sessions.
  const { sessions, store: sessionStore } = createSessions({
    session,
    token,
    redisUrl: runtime.redisUrl,
    logger: runtime.logger,
  });
  // Registered before start, so a signal during startup still stops what has started.
  let closeServer: (() => Promise<void>) | undefined;
  let stopMaintenance: (() => Promise<void>) | undefined;
  onShutdown(runtime.logger, async () => {
    await closeServer?.();
    await stopMaintenance?.();
    await sessionStore.stop();
    await runtime.stop();
  });
  await runtime.domainEventsQueue.start();
  await sessionStore.start();
  await seedDemoTenancy({
    users: runtime.users,
    organizations: runtime.organizations,
  });

  const { domainEvents } = createPublishers(runtime);
  const users = runtime.users;
  const organizations = runtime.organizations;
  const auth = composeAuth({
    credentials: new StaticCredentials(demoUsers),
    users,
  });
  const accounts = composeUsers({ users });
  const membership = new Membership({ users });
  const orgs = composeOrganizations({ organizations, users, membership });
  const posts = composePosts({
    posts: runtime.posts,
    membership,
    organizations,
    domainEvents,
    logger: runtime.logger,
  });
  const subscribers = composeSubscribers({
    subscribers: runtime.subscribers,
    organizations,
    domainEvents,
    checkWebhookUrl: createWebhookUrlChecker(runtime, webhookSend),
  });
  const api = {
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

  const { maintenance, stop } = await startMaintenance(runtime);
  stopMaintenance = stop;
  const server = serve({
    port: listen.port,
    fetch: maintenance.fetch(
      createHttpHandler(createApiApp(api, sessions), {
        sessions,
        logger: runtime.logger,
      }),
    ),
    gracefulShutdown: false,
    silent: true,
  });
  closeServer = () => server.close();
  await server.ready();
  runtime.logger.info('http listening', { url: server.url });
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const env = process.env;
  main(env).catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
