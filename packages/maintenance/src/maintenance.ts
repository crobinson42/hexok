import type { IncomingMessage, RequestListener } from 'node:http';
import type { Duplex } from 'node:stream';
import type {
  MaintenanceNotice,
  MaintenanceState,
} from './maintenance-state.js';
import type { MaintenanceSwitch } from './maintenance-switch.js';
import { Pausable, type PausableWork } from './pausable.js';
import {
  defaultBody,
  isPreflight,
  type MaintenanceBody,
  type MaintenanceRequest,
  type Refusal,
  refusalFor,
} from './refusal.js';

export type { PausableWork } from './pausable.js';

/** A structural logger. `@hexok/logger` fits it, and so does `console`. */
export interface MaintenanceLogSink {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string | Error, fields?: Record<string, unknown>): void;
}

export interface MaintenanceConfig {
  readonly switch: MaintenanceSwitch;
  /** Paths the application still answers, compared exactly and without the query. Put the health check here. */
  readonly allow?: readonly string[];
  /** Milliseconds between reads of the switch. Default 1000. */
  readonly refreshMs?: number;
  /** Headers to add to the 503, such as `access-control-allow-origin`. The application's own middleware does not run for it. */
  readonly headers?: (
    request: MaintenanceRequest,
  ) => Readonly<Record<string, string>>;
  /** Replaces the default page and problem JSON. */
  readonly render?: (
    notice: MaintenanceNotice,
    request: MaintenanceRequest,
  ) => MaintenanceBody;
  /** Default `console`. */
  readonly logger?: MaintenanceLogSink;
}

/** A listener of a Node server's `upgrade` event. */
export type UpgradeListener = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => void;

/** The longest delay a Node timer takes. A longer one fires at once. */
const MAX_REFRESH_MS = 2 ** 31 - 1;

/**
 * Answers 503 in place of the application while the switch is on, and pauses background work.
 * It reads the switch on a timer and keeps the last state it read, so a request never waits for the store.
 */
export class Maintenance {
  readonly #switch: MaintenanceSwitch;
  readonly #allow: ReadonlySet<string>;
  readonly #refreshMs: number;
  readonly #headers: NonNullable<MaintenanceConfig['headers']>;
  readonly #render: NonNullable<MaintenanceConfig['render']>;
  readonly #logger: MaintenanceLogSink;
  readonly #work = new Set<Pausable>();
  /** On until the first read, so a handler called before `start()` never runs the application by mistake. */
  #state: MaintenanceState = { active: true, notice: {} };
  #running = false;
  #reachable = true;
  #timer: NodeJS.Timeout | undefined;

  constructor(config: MaintenanceConfig) {
    const refreshMs = config.refreshMs ?? 1000;
    if (
      !Number.isSafeInteger(refreshMs) ||
      refreshMs < 1 ||
      refreshMs > MAX_REFRESH_MS
    ) {
      throw new RangeError(
        `maintenance: refreshMs must be an integer from 1 to ${MAX_REFRESH_MS}`,
      );
    }
    this.#switch = config.switch;
    this.#allow = new Set(config.allow);
    this.#refreshMs = refreshMs;
    this.#headers = config.headers ?? (() => ({}));
    this.#render = config.render ?? defaultBody;
    this.#logger = config.logger ?? console;
  }

  /** The last state read. Maintenance is on before `start()`. */
  get state(): MaintenanceState {
    return this.#state;
  }

  /**
   * Reads the switch once, then keeps reading it. Start the switch's adapter first.
   * It rejects when that first read fails, because the process cannot know whether it may serve.
   */
  async start(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      this.#state = await this.#switch.read();
    } catch (error) {
      this.#running = false;
      throw error;
    }
    if (this.#state.active) this.#logger.warn('maintenance: on at start');
    this.#schedule();
  }

  /** Stops reading the switch, and waits for a `pause` or `resume` in progress. It does not pause the work. Call it before you stop that. */
  async stop(): Promise<void> {
    this.#running = false;
    clearTimeout(this.#timer);
    await Promise.all([...this.#work].map((work) => work.idle()));
  }

  /**
   * Runs `work` only while maintenance is off. It resumes the work now unless maintenance is on, and rejects when that fails.
   * A later `resume` or `pause` that fails is logged and tried again at the next read.
   */
  async pausable(work: PausableWork): Promise<void> {
    if (!this.#running) {
      throw new Error('maintenance: call and await start() before pausable()');
    }
    const pausable = new Pausable(work, () =>
      this.#state.active ? 'paused' : 'running',
    );
    this.#work.add(pausable);
    try {
      await pausable.settle();
    } catch (error) {
      this.#work.delete(pausable);
      throw error;
    }
  }

  /** Wraps a Node request handler: `http.createServer(maintenance.node(app))`. */
  node(handler: RequestListener): RequestListener {
    return (request, response) => {
      const refusal = this.#refuse(fromNode(request));
      if (refusal === undefined) {
        handler(request, response);
        return;
      }
      response.writeHead(refusal.status, refusal.headers);
      response.end(refusal.body);
    };
  }

  /** Wraps a fetch handler: `serve({ fetch: maintenance.fetch(app.fetch) })`. Extra arguments pass through. */
  fetch<Args extends unknown[]>(
    handler: (request: Request, ...args: Args) => Response | Promise<Response>,
  ): (request: Request, ...args: Args) => Response | Promise<Response> {
    return (request, ...args) => {
      const refusal = this.#refuse(fromFetch(request));
      if (refusal === undefined) return handler(request, ...args);
      return new Response(refusal.body || null, refusal);
    };
  }

  /** Wraps a listener of a Node server's `upgrade` event, which `node()` does not see. Connections that are already open stay open. */
  upgrade(handler: UpgradeListener): UpgradeListener {
    return (request, socket, head) => {
      const refusal = this.#refuse(fromNode(request));
      if (refusal === undefined) {
        handler(request, socket, head);
        return;
      }
      // Node leaves an upgraded socket to the listener. A client that resets it would otherwise crash the process.
      socket.on('error', () => socket.destroy());
      socket.end(
        `HTTP/1.1 503 Service Unavailable\r\nRetry-After: ${refusal.headers['retry-after']}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    };
  }

  #refuse(request: MaintenanceRequest): Refusal | undefined {
    if (!this.#state.active) return undefined;
    if (this.#allow.has(request.path) || isPreflight(request)) return undefined;
    return refusalFor(request, this.#state.notice, {
      headers: this.#headers(request),
      render: this.#render,
    });
  }

  #schedule(): void {
    if (!this.#running) return;
    this.#timer = setTimeout(async () => {
      await this.#refresh();
      this.#schedule();
    }, this.#refreshMs);
    // A worker or server holds the process open. This timer must not.
    this.#timer.unref();
  }

  async #refresh(): Promise<void> {
    let next: MaintenanceState;
    try {
      next = await this.#switch.read();
    } catch (error) {
      if (!this.#running) return;
      if (this.#reachable) {
        this.#logger.warn('maintenance: switch unreachable, state kept', {
          active: this.#state.active,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      this.#reachable = false;
      this.#settleWork();
      return;
    }
    if (!this.#running) return;
    if (!this.#reachable) this.#logger.info('maintenance: switch reachable');
    this.#reachable = true;
    this.#apply(next);
  }

  #apply(next: MaintenanceState): void {
    const changed = next.active !== this.#state.active;
    this.#state = next;
    if (changed)
      this.#logger.info(`maintenance: ${next.active ? 'on' : 'off'}`);
    this.#settleWork();
  }

  /** Not awaited: a pause waits for running handlers, and the state must stay fresh meanwhile. */
  #settleWork(): void {
    for (const work of this.#work) {
      work.settle().catch((error: unknown) => {
        this.#logger.error(
          error instanceof Error ? error : new Error(String(error)),
          { during: 'maintenance pause or resume', willRetry: true },
        );
      });
    }
  }
}

function fromNode(request: IncomingMessage): MaintenanceRequest {
  return {
    method: request.method ?? 'GET',
    path: pathOf(request.url ?? '/'),
    header: (name) => {
      const value = request.headers[name.toLowerCase()];
      return Array.isArray(value) ? value.join(', ') : value;
    },
  };
}

function fromFetch(request: Request): MaintenanceRequest {
  return {
    method: request.method,
    path: new URL(request.url).pathname,
    header: (name) => request.headers.get(name) ?? undefined,
  };
}

function pathOf(url: string): string {
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}
