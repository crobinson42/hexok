import { createClient } from 'redis';

/** Proves that Redis accepts the credentials and answers. It opens a connection of its own, does not retry, and closes when `signal` aborts. */
export async function pingRedis(
  url: string,
  signal: AbortSignal,
): Promise<void> {
  const client = createClient({ url, socket: { reconnectStrategy: false } });
  // The rejected `connect` or `ping` carries the same error. Without a listener, Node throws it.
  client.on('error', () => {});
  const destroy = () => client.destroy();
  signal.addEventListener('abort', destroy, { once: true });
  try {
    await client.connect();
    await client.ping();
  } finally {
    signal.removeEventListener('abort', destroy);
    if (client.isOpen) client.destroy();
  }
}
