import { Client } from '@opensearch-project/opensearch';
import { OpenSearchError, translate } from './errors.js';

export interface OpenSearchConnectionConfig {
  /** May hold the user and the password, percent-encoded. */
  readonly url: string;
  /** How long one request may take. Default 5000. */
  readonly requestTimeoutMs?: number;
}

/** The oldest server the package is tested on. */
const oldest = [2, 19] as const;

/**
 * One client for the process. It connects with its first call, so the process
 * starts while the search server is down.
 */
export class OpenSearchConnection {
  readonly #client: Client;

  constructor(config: OpenSearchConnectionConfig) {
    const { origin, pathname, username, password } = new URL(config.url);
    this.#client = new Client({
      node: `${origin}${pathname}`,
      ...(username !== '' && {
        auth: {
          username: decodeURIComponent(username),
          password: decodeURIComponent(password),
        },
      }),
      requestTimeout: config.requestTimeoutMs ?? 5_000,
      maxRetries: 1,
    });
  }

  /**
   * Runs one call of the driver's and gives its body. Use it for what the
   * package has no method for. A failure is an {@link OpenSearchError}.
   */
  async ask<T>(call: (client: Client) => Promise<{ body: T }>): Promise<T> {
    try {
      return (await call(this.#client)).body;
    } catch (error) {
      throw translate(error);
    }
  }

  /** Rejects when the server does not answer or is too old. For a startup check. */
  async check(): Promise<void> {
    const { version } = await this.ask((client) => client.info());
    const [major = 0, minor = 0] = version.number.split('.').map(Number);
    if (major < oldest[0] || (major === oldest[0] && minor < oldest[1])) {
      throw OpenSearchError.Unsupported(
        `OpenSearch is ${version.number}. Use ${oldest.join('.')} or newer`,
      );
    }
  }

  async stop(): Promise<void> {
    await this.#client.close();
  }
}
