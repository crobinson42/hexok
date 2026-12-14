import { inspect } from 'node:util';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import { openRedis } from './open-redis.js';

const clients: Redis[] = [];

function open(...args: Parameters<typeof openRedis>): Redis {
  const client = openRedis(...args);
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.disconnect();
});

describe('openRedis', () => {
  it('waits through an outage and replaces a silent socket by default, in every form', () => {
    const url = 'redis://cache.internal:6380/2';
    const forms = [
      url,
      { host: 'cache.internal', port: 6380, db: 2 },
      { url, options: {} },
    ] as const;
    for (const form of forms) {
      expect(open(form, { lazyConnect: true }).options).toMatchObject({
        host: 'cache.internal',
        port: 6380,
        db: 2,
        maxRetriesPerRequest: null,
        socketTimeout: 30_000,
      });
    }
  });

  it('lets options win over the defaults', () => {
    const options = {
      lazyConnect: true,
      maxRetriesPerRequest: 3,
      socketTimeout: 5000,
    };
    const url = 'redis://cache.internal:6380';
    for (const form of [options, { url, options }]) {
      expect(open(form).options).toMatchObject({
        maxRetriesPerRequest: 3,
        socketTimeout: 5000,
      });
    }
  });

  it('lets options turn the socket timeout off', () => {
    const client = open({ lazyConnect: true, socketTimeout: undefined });
    expect(client.options.socketTimeout).toBeUndefined();
  });

  it('reconnects for a write a replica refused, and not for an error that quotes the word', () => {
    const refusals = [
      "READONLY You can't write against a read only replica.",
      "READONLY You can't write against a read only replica. script: 2c8, on @user_script:1.",
      "ERR Error running script (call to f_2c8): @user_script:1: @user_script: 1: -READONLY You can't write against a read only replica. ",
    ];
    for (const message of refusals) {
      const { reconnectOnError } = open({ lazyConnect: true }).options;
      expect(reconnectOnError?.(new Error(message))).toBe(2);
    }
    const others = [
      "ERR unknown command 'SETT', with args beginning with: 'READONLY' ",
      'WRONGTYPE Operation against a key holding the wrong kind of value',
    ];
    for (const message of others) {
      const { reconnectOnError } = open({ lazyConnect: true }).options;
      expect(reconnectOnError?.(new Error(message))).toBe(false);
    }
  });

  it('lets options replace or turn off reconnectOnError', () => {
    const own = () => false;
    for (const reconnectOnError of [own, null]) {
      const client = open({ lazyConnect: true, reconnectOnError });
      expect(client.options.reconnectOnError).toBe(reconnectOnError);
    }
  });

  it('takes a URL with options, and what the URL states wins', () => {
    const client = open({
      url: 'rediss://app:secret@cache.internal:6380/4',
      options: {
        lazyConnect: true,
        host: 'ignored.internal',
        db: 9,
        commandTimeout: 2000,
      },
    });
    expect(client.options).toMatchObject({
      host: 'cache.internal',
      port: 6380,
      username: 'app',
      password: 'secret',
      db: 4,
      tls: true,
      commandTimeout: 2000,
      maxRetriesPerRequest: null,
    });
  });

  it('keeps TLS options from the options when the URL is rediss', () => {
    const tls = { servername: 'cache.internal' };
    const client = open({
      url: 'rediss://cache.internal:6380',
      options: { lazyConnect: true, tls },
    });
    expect(client.options.tls).toEqual(tls);
  });

  it('applies overrides over every form', () => {
    const forms = [
      'redis://cache.internal:6380',
      { host: 'cache.internal', commandTimeout: 2000 },
      {
        url: 'redis://cache.internal:6380',
        options: { commandTimeout: 2000 },
      },
    ] as const;
    for (const form of forms) {
      const client = open(form, {
        lazyConnect: true,
        commandTimeout: undefined,
      });
      expect(client.options.commandTimeout).toBeUndefined();
      expect(client.options.host).toBe('cache.internal');
    }
  });

  it('keeps the URL out of the error when it does not parse', () => {
    const url = 'redis://app:hunter#2@cache.internal:6379';
    for (const form of [url, { url, options: {} }]) {
      let thrown: unknown;
      try {
        open(form);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(TypeError);
      expect(thrown).toMatchObject({ code: 'ERR_INVALID_URL' });
      expect(inspect(thrown)).not.toContain('hunter');
    }
  });
});
