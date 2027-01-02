/**
 * The `@hexok/*` packages named for a capability. The application may use their
 * ports. A test compares this list with the catalog in `agent/hexok.md`.
 */
export const capabilityPackages: ReadonlySet<string> = new Set([
  '@hexok/typebox',
  '@hexok/queue',
  '@hexok/ordered-queue',
  '@hexok/broadcast',
  '@hexok/email',
  '@hexok/sms',
  '@hexok/logger',
  '@hexok/quarantine',
  '@hexok/rate-limit',
  '@hexok/preflight',
  '@hexok/maintenance',
  '@hexok/schedule-coordinator',
  '@hexok/auth',
  '@hexok/oauth-server',
  '@hexok/integration-events',
  '@hexok/webhooks',
  '@hexok/catch-up',
]);

/**
 * Libraries that do I/O. The list cannot be complete. A library that is not on
 * it passes, so a miss never blocks a project that uses a pure library.
 */
const technologyLibraries = [
  // Databases and stores
  'mongodb',
  'mongoose',
  'ioredis',
  'redis',
  '@upstash/',
  'pg',
  'postgres',
  'mysql',
  'mysql2',
  'better-sqlite3',
  '@libsql/',
  '@prisma/',
  'drizzle-orm',
  'kysely',
  'knex',
  'typeorm',
  'sequelize',
  '@opensearch-project/',
  '@elastic/',
  '@supabase/',
  'firebase',
  'firebase-admin',
  // Queues
  'bullmq',
  'kafkajs',
  'amqplib',
  'nats',
  // HTTP servers, clients, and RPC transports
  'express',
  'hono',
  'koa',
  'fastify',
  '@nestjs/',
  'srvx',
  'axios',
  'got',
  'undici',
  'node-fetch',
  'ws',
  'socket.io',
  '@trpc/',
  '@ts-pf/',
  '@grpc/',
  // Vendor SDKs
  '@aws-sdk/',
  '@google-cloud/',
  '@azure/',
  '@sentry/',
  'newrelic',
  'stripe',
  'twilio',
  'resend',
  'mailgun.js',
  '@sendgrid/',
  'nodemailer',
  'openai',
  '@anthropic-ai/',
];

/** Node modules that reach outside the process. */
const ioModules = new Set([
  'child_process',
  'cluster',
  'dgram',
  'dns',
  'fs',
  'http',
  'http2',
  'https',
  'net',
  'tls',
  'worker_threads',
]);

/** Whether a library belongs in an adapter, not in `data/` or a feature. */
export function isTechnologyLibrary(specifier: string): boolean {
  if (specifier.startsWith('@hexok/')) {
    const name = specifier.split('/').slice(0, 2).join('/');
    return !capabilityPackages.has(name);
  }
  const [first = ''] = specifier.replace(/^node:/, '').split('/');
  if (ioModules.has(first)) return true;
  return technologyLibraries.some((library) =>
    library.endsWith('/')
      ? specifier.startsWith(library)
      : specifier === library || specifier.startsWith(`${library}/`),
  );
}
