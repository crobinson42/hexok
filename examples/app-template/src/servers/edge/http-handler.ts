import { type Logger, NoopLogger } from '@hexok/logger';
import { FetchHandler } from '@ts-pf/server-http';
import type { SessionJwt } from '#features/auth/ports/session-jwt.js';
import type { ApiApp } from './api-app.js';
import { callerContext } from './caller-context.js';
import { healthPath, healthResponse } from './health.js';
import { logUnexpected } from './log-unexpected.js';

/**
 * The API at `/rpc` as one fetch function. srvx, Bun, Deno, Hono, or a test
 * calls it with a `Request`. It reads the caller from the `Authorization`
 * header with `sessions`. It also answers `/healthz`.
 */
export function createHttpHandler(
  app: ApiApp,
  options: { sessions: SessionJwt; logger?: Logger },
): (request: Request) => Promise<Response> {
  const logger = options.logger ?? new NoopLogger();
  const onError = logUnexpected(logger);
  const handler = new FetchHandler(app, { onError });
  const caller = callerContext(options.sessions, logger);
  const context = (request: Request) =>
    caller(request.headers.get('authorization'));

  return async (request) => {
    if (new URL(request.url).pathname === healthPath) return healthResponse();
    const result = await handler.handle(request, { prefix: '/rpc', context });
    if (result.matched) return result.response;
    return new Response('Not Found', { status: 404 });
  };
}
