import { connect, createServer, type Server, type Socket } from 'node:net';

/** `pass` forwards. `refuse` closes the listener, so a new connection gets `ECONNREFUSED`. `blackhole` accepts and never answers. */
export type ProxyMode = 'pass' | 'refuse' | 'blackhole';

interface Target {
  readonly host: string;
  readonly port: number;
}

interface Pair {
  readonly client: Socket;
  /** Where the proxy pointed when the client connected. */
  readonly target: Target;
  upstream: Socket | undefined;
  /** Client bytes held while blackholed. They are sent in order on `restore()`, as TCP would retransmit them. */
  held: Buffer[];
  clientEnded: boolean;
  /** Set by `strand()`. Nothing passes in either direction again. */
  stranded: boolean;
}

/**
 * A TCP proxy in front of Redis that fakes outages for integration tests.
 * Point a client at `host` and `port`, then call `refuse()`, `blackhole()`, `strand()`, `drop()`, and `restore()`.
 */
export class RedisProxy {
  readonly host = '127.0.0.1';
  #target: Target;
  readonly #pairs = new Set<Pair>();
  #server: Server | undefined;
  #port = 0;
  #mode: ProxyMode = 'pass';

  private constructor(target: Target) {
    this.#target = target;
  }

  /** Starts a proxy on a free port. `target` defaults to `REDIS_URL`. */
  static async start(
    target: string | undefined = process.env.REDIS_URL,
  ): Promise<RedisProxy> {
    if (!target) throw new Error('test-redis: REDIS_URL is not set');
    const proxy = new RedisProxy(targetOf(target));
    await proxy.#listen();
    return proxy;
  }

  get port(): number {
    return this.#port;
  }

  get url(): string {
    return `redis://${this.host}:${this.#port}`;
  }

  get mode(): ProxyMode {
    return this.#mode;
  }

  /** Client sockets accepted and not yet closed. It is 0 once every client the proxy saw has closed its socket. */
  get connections(): number {
    return this.#pairs.size;
  }

  /** The part of {@link connections} that goes to the server at `url`. */
  connectionsTo(url: string): number {
    const { host, port } = targetOf(url);
    return [...this.#pairs].filter(
      ({ target }) => target.host === host && target.port === port,
    ).length;
  }

  /** Sockets the proxy holds open, both sides. Subtract it from a process socket count to count only the client's sockets. */
  get sockets(): number {
    let open = 0;
    for (const pair of this.#pairs) {
      if (!pair.client.destroyed) open += 1;
      if (pair.upstream && !pair.upstream.destroyed) open += 1;
    }
    return open;
  }

  /** New connections are refused. Open connections keep working. Pair it with `drop()` for "Redis is down". */
  async refuse(): Promise<void> {
    this.#mode = 'refuse';
    const server = this.#server;
    this.#server = undefined;
    // close() stops accepting now. Its callback waits for open connections, so it is not awaited.
    server?.close();
  }

  /** Accepts connections and answers nothing, on open and new connections alike. Like a network partition. */
  blackhole(): void {
    this.#mode = 'blackhole';
    for (const pair of this.#pairs) pair.upstream?.pause();
  }

  /**
   * Silences every open connection for good, and passes new ones through. Like a NAT that forgot the flow: no close reaches the client.
   * `restore()` does not revive a stranded connection.
   */
  strand(): void {
    for (const pair of this.#pairs) {
      pair.stranded = true;
      pair.upstream?.pause();
    }
  }

  /** Sends new connections to the server at `url`. Open ones stay where they are, as they do when a DNS name moves. */
  target(url: string): void {
    this.#target = targetOf(url);
  }

  /** Destroys every open connection. Clients see the socket close and reconnect. */
  drop(): void {
    for (const pair of [...this.#pairs]) this.#destroy(pair);
  }

  /** Goes back to pass-through. Held bytes are forwarded and refused connections are accepted again. */
  async restore(): Promise<void> {
    const wasRefusing = this.#server === undefined;
    this.#mode = 'pass';
    if (wasRefusing) await this.#listen();
    for (const pair of this.#pairs) this.#flow(pair);
  }

  /** Destroys every connection and closes the listener. It leaves no handles. */
  async close(): Promise<void> {
    this.#mode = 'refuse';
    this.drop();
    const server = this.#server;
    this.#server = undefined;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  async #listen(): Promise<void> {
    const server = createServer({ allowHalfOpen: true }, (client) => {
      this.#accept(client);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#port, this.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('test-redis: proxy has no port');
    }
    this.#port = address.port;
    this.#server = server;
  }

  #accept(client: Socket): void {
    const pair: Pair = {
      client,
      target: this.#target,
      upstream: undefined,
      held: [],
      clientEnded: false,
      stranded: false,
    };
    this.#pairs.add(pair);
    client.on('error', () => {});
    client.on('close', () => this.#destroy(pair));
    client.on('data', (chunk: Buffer) => {
      if (pair.stranded) return;
      if (this.#mode === 'blackhole' || pair.upstream === undefined) {
        pair.held.push(chunk);
      } else {
        pair.upstream.write(chunk);
      }
    });
    client.on('end', () => {
      pair.clientEnded = true;
      if (this.#mode !== 'blackhole' && !pair.stranded) pair.upstream?.end();
    });
    if (this.#mode !== 'blackhole') this.#flow(pair);
  }

  /** Connects the upstream if needed, sends held bytes, and resumes replies. */
  #flow(pair: Pair): void {
    if (!this.#pairs.has(pair) || pair.stranded) return;
    if (pair.upstream === undefined) {
      const upstream = connect({ ...pair.target, allowHalfOpen: true });
      pair.upstream = upstream;
      upstream.on('error', () => {});
      upstream.on('close', () => this.#destroy(pair));
      upstream.on('data', (chunk: Buffer) => pair.client.write(chunk));
      upstream.on('end', () => pair.client.end());
    }
    const upstream = pair.upstream;
    for (const chunk of pair.held) upstream.write(chunk);
    pair.held = [];
    if (pair.clientEnded) upstream.end();
    upstream.resume();
  }

  #destroy(pair: Pair): void {
    if (!this.#pairs.delete(pair)) return;
    pair.client.destroy();
    pair.upstream?.destroy();
  }
}

function targetOf(url: string): Target {
  const { hostname, port } = new URL(url);
  return { host: hostname, port: Number(port || 6379) };
}
