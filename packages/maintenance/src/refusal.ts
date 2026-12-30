import type { MaintenanceNotice } from './maintenance-state.js';

/** The parts of a request that a Node server and a fetch server both have. */
export interface MaintenanceRequest {
  readonly method: string;
  /** The path without the query. */
  readonly path: string;
  /** Reads a header by name, in any case. */
  header(name: string): string | undefined;
}

export interface MaintenanceBody {
  readonly contentType: string;
  readonly body: string;
}

/** The response sent in place of the application's. */
export interface Refusal {
  readonly status: 503;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const DEFAULT_MESSAGE = 'Down for maintenance. Please try again soon.';
const DEFAULT_RETRY_AFTER_SECONDS = 60;

export function refusalFor(
  request: MaintenanceRequest,
  notice: MaintenanceNotice,
  options: {
    readonly headers: Readonly<Record<string, string>>;
    readonly render: (
      notice: MaintenanceNotice,
      request: MaintenanceRequest,
    ) => MaintenanceBody;
  },
): Refusal {
  const { contentType, body } = options.render(notice, request);
  return {
    status: 503,
    headers: {
      'cache-control': 'no-store',
      'retry-after': String(
        notice.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS,
      ),
      'content-type': contentType,
      ...options.headers,
    },
    body: request.method === 'HEAD' ? '' : body,
  };
}

/** A page for a browser, and problem JSON (RFC 9457) for any other client. */
export function defaultBody(
  notice: MaintenanceNotice,
  request: MaintenanceRequest,
): MaintenanceBody {
  const message = notice.message ?? DEFAULT_MESSAGE;
  if (request.header('accept')?.includes('text/html')) {
    return { contentType: 'text/html; charset=utf-8', body: page(message) };
  }
  return {
    contentType: 'application/problem+json',
    body: JSON.stringify({
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      detail: message,
    }),
  };
}

/**
 * A browser asks before a cross-origin request. The answer runs no application work, and without it the browser reports a network
 * error, so the page never sees the 503.
 */
export function isPreflight(request: MaintenanceRequest): boolean {
  return (
    request.method === 'OPTIONS' &&
    request.header('access-control-request-method') !== undefined
  );
}

function page(message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Down for maintenance</title>
</head>
<body style="font-family:system-ui;max-width:36rem;margin:20vh auto;padding:0 1rem">
<h1>Down for maintenance</h1>
<p>${escapeHtml(message)}</p>
</body>
</html>
`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
