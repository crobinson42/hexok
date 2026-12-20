import { EmailError, type EmailMessage } from '@hexok/email';
import { Resend } from 'resend';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SEND_TIMEOUT_MS } from './deadline.js';
import type { LogSink } from './log-sink.js';
import type { ParkInput } from './park.js';
import { ResendEmailSender, type ResendLike } from './resend-email.js';
import { retryOptions } from './retry.js';

const base: EmailMessage = {
  to: ['person@example.com'],
  cc: ['cc@example.com'],
  from: { email: 'from@example.com', name: 'From' },
  subject: 'Hello',
  text: 'body',
  idempotencyKey: 'key-1',
  tags: { env: 'test' },
};

const address = 'user@example.com';
const code = '482913';
const providerText = `Cannot send to ${address}: Your code is ${code}`;

const secret: EmailMessage = {
  to: [address],
  cc: ['cc@example.com'],
  from: { email: 'from@example.com' },
  subject: `Your code is ${code}`,
  text: `Your code is ${code}`,
  idempotencyKey: 'key-otp',
  sensitive: true,
};

function spyLogger(): LogSink & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    debug: (...args) => calls.push(['debug', ...args]),
    info: (...args) => calls.push(['info', ...args]),
    warn: (...args) => calls.push(['warn', ...args]),
    error: (...args) => calls.push(['error', ...args]),
  };
}

/** `JSON.stringify(new Error())` is `{}`, so errors and their causes are expanded. */
function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    field instanceof Error
      ? {
          ...field,
          name: field.name,
          message: field.message,
          stack: field.stack,
          cause: field.cause,
        }
      : field,
  );
}

function failing(statusCode: number, name: string): ResendLike {
  return {
    emails: {
      async send() {
        return {
          data: null,
          error: { message: providerText, name, statusCode },
        };
      },
    },
  };
}

const noWait = { retries: 1, minTimeout: 0, maxTimeout: 0, randomize: false };

describe('ResendEmailSender', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('cancels a request that never answers, retries it with the same key, and leaves no timer', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const keys: unknown[] = [];
    const client: ResendLike = {
      emails: {
        send(_body, options) {
          keys.push(options?.idempotencyKey);
          if (options?.signal) signals.push(options.signal);
          if (keys.length === 1) return new Promise(() => {});
          return Promise.resolve({ data: { id: 'email_1' }, error: null });
        },
      },
    };
    const sender = new ResendEmailSender({
      client,
      retry: noWait,
      logger: spyLogger(),
    });
    const { idempotencyKey: _, ...keyless } = base;
    const sent = sender.send(keyless);
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS + 10);
    await expect(sent).resolves.toEqual({ id: 'email_1' });
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    expect(keys[0]).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(keys[1]).toBe(keys[0]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives each send without a key its own key', async () => {
    const keys: unknown[] = [];
    const client: ResendLike = {
      emails: {
        async send(_body, options) {
          keys.push(options?.idempotencyKey);
          return { data: { id: 'email_1' }, error: null };
        },
      },
    };
    const sender = new ResendEmailSender({ client });
    const { idempotencyKey: _, ...keyless } = base;
    await sender.send(keyless);
    await sender.send(keyless);
    expect(new Set(keys).size).toBe(2);
  });

  it('prints a failed attempt to the console when no logger is passed, without the recipient', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sender = new ResendEmailSender({
      client: failing(503, 'internal_server_error'),
      retry: noWait,
    });
    await expect(sender.send(secret)).rejects.toMatchObject({
      code: 'Unavailable',
    });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(serialize(warn.mock.calls)).not.toContain(address);
  });

  it('retries 429 and does not retry 422', async () => {
    let calls = 0;
    const client: ResendLike = {
      emails: {
        async send() {
          calls += 1;
          if (calls < 2) {
            return {
              data: null,
              error: {
                message: 'slow',
                name: 'rate_limit_exceeded',
                statusCode: 429,
              },
            };
          }
          return { data: { id: 'email_1' }, error: null };
        },
      },
    };
    const sender = new ResendEmailSender({
      client,
      retry: retryOptions({ minTimeout: 0, maxTimeout: 0, randomize: false }),
    });
    await expect(sender.send(base)).resolves.toEqual({ id: 'email_1' });
    expect(calls).toBe(2);

    const rejected: ResendLike = {
      emails: {
        async send() {
          return {
            data: null,
            error: {
              message: 'nope',
              name: 'validation_error',
              statusCode: 422,
            },
          };
        },
      },
    };
    const once = new ResendEmailSender({
      client: rejected,
      retry: { retries: 3, minTimeout: 0, maxTimeout: 0, randomize: false },
    });
    await expect(once.send(base)).rejects.toBeInstanceOf(EmailError);
    await expect(once.send(base)).rejects.toMatchObject({ code: 'Rejected' });
  });

  it('rewrites sandbox recipients and keeps from', async () => {
    let payload: unknown;
    let options: unknown;
    const client: ResendLike = {
      emails: {
        async send(body, sendOptions) {
          payload = body;
          options = sendOptions;
          return { data: { id: 'email_2' }, error: null };
        },
      },
    };
    const sender = new ResendEmailSender({
      client,
      sandbox: true,
      retry: { retries: 0, minTimeout: 0, maxTimeout: 0, randomize: false },
    });
    await sender.send(base);
    expect(payload).toMatchObject({
      from: 'From <from@example.com>',
      to: ['delivered@resend.dev'],
      cc: ['delivered@resend.dev'],
      text: 'body',
      tags: [{ name: 'env', value: 'test' }],
    });
    expect(payload).not.toHaveProperty('html');
    expect(options).toMatchObject({ idempotencyKey: 'key-1' });
  });

  it('passes headers through and parks them unless the message is sensitive', async () => {
    let payload: unknown;
    const headers = {
      'In-Reply-To': '<a@example.com>',
      'Auto-Submitted': 'auto-replied',
    };
    const client: ResendLike = {
      emails: {
        async send(body) {
          payload = body;
          return { data: { id: 'email_h' }, error: null };
        },
      },
    };
    await new ResendEmailSender({ client }).send({ ...base, headers });
    expect(payload).toMatchObject({ headers });

    const parked: ParkInput[] = [];
    const quarantine = {
      async park(input: ParkInput) {
        parked.push(input);
        return { id: 'q1' };
      },
    };
    const retry = {
      retries: 0,
      minTimeout: 0,
      maxTimeout: 0,
      randomize: false,
    };
    for (const message of [
      { ...base, headers },
      { ...secret, headers },
    ]) {
      await expect(
        new ResendEmailSender({
          client: failing(503, 'application_error'),
          quarantine,
          retry,
        }).send(message),
      ).rejects.toMatchObject({ code: 'Unavailable' });
    }
    expect(parked[0]?.payload).toMatchObject({ headers });
    expect(parked[1]?.payload).not.toHaveProperty('headers');
  });

  it.each([
    [
      'Ada Lovelace via Acme Support',
      'Ada Lovelace via Acme Support <from@example.com>',
    ],
    ['Ada, PhD via Acme', '"Ada, PhD via Acme" <from@example.com>'],
    ['Acme Inc.', '"Acme Inc." <from@example.com>'],
    ['ops@acme <bot>', '"ops@acme <bot>" <from@example.com>'],
    ['Say "hi" \\ bye', '"Say \\"hi\\" \\\\ bye" <from@example.com>'],
  ])('formats the display name %j', async (name, expected) => {
    let payload: unknown;
    const client: ResendLike = {
      emails: {
        async send(body) {
          payload = body;
          return { data: { id: 'email_n' }, error: null };
        },
      },
    };
    await new ResendEmailSender({ client }).send({
      ...base,
      from: { email: 'from@example.com', name },
    });
    expect(payload).toMatchObject({ from: expected });
  });

  it('refuses a subject with a line break before it calls Resend', async () => {
    let calls = 0;
    const sender = new ResendEmailSender({
      client: {
        emails: {
          send: async () => {
            calls += 1;
            return { data: { id: 'sent' }, error: null };
          },
        },
      },
    });
    await expect(
      sender.send({ ...base, subject: 'Hello\r\nthere' }),
    ).rejects.toMatchObject({ code: 'InvalidHeader' });
    expect(calls).toBe(0);
  });

  it.each([
    'key\r1',
    'key\n1',
    'key-1\n',
    'key\u00001',
    'key\u00011',
    'key\u001f1',
    'key\u007f1',
    'keyĀ1',
    'key\u{1f600}1',
  ])(
    'rejects an idempotency key a header cannot carry: %j',
    async (idempotencyKey) => {
      const logger = spyLogger();
      let sends = 0;
      let parks = 0;
      const sender = new ResendEmailSender({
        client: {
          emails: {
            async send() {
              sends += 1;
              return { data: { id: 'sent' }, error: null };
            },
          },
        },
        logger,
        quarantine: {
          async park() {
            parks += 1;
            return { id: 'parked' };
          },
        },
        retry: noWait,
      });
      await expect(
        sender.send({ ...base, idempotencyKey }),
      ).rejects.toMatchObject({
        code: 'Rejected',
        message: 'Email idempotency key is not allowed',
      });
      expect({ sends, parks, logs: logger.calls }).toEqual({
        sends: 0,
        parks: 0,
        logs: [],
      });
    },
  );

  it.each([
    'post.published:post-1:sub-1',
    'key\t1',
    'key 1',
    'key~1',
    'key\u00801',
    'keyé1',
    'keyÿ1',
  ])('passes the idempotency key to Resend: %j', async (idempotencyKey) => {
    const keys: unknown[] = [];
    const sender = new ResendEmailSender({
      client: {
        emails: {
          async send(_payload, options) {
            keys.push(options?.idempotencyKey);
            return { data: { id: 'sent' }, error: null };
          },
        },
      },
    });
    await sender.send({ ...base, idempotencyKey });
    expect(keys).toEqual([idempotencyKey]);
  });

  it('sends attachments', async () => {
    let payload: unknown;
    const client: ResendLike = {
      emails: {
        async send(body) {
          payload = body;
          return { data: { id: 'email_3' }, error: null };
        },
      },
    };
    const data = Buffer.from('report');
    await new ResendEmailSender({ client }).send({
      ...base,
      attachments: [
        { data, filename: 'report.txt', contentType: 'text/plain' },
      ],
    });
    expect(payload).toMatchObject({
      attachments: [
        { content: data, filename: 'report.txt', contentType: 'text/plain' },
      ],
    });
  });

  it('parks an exhausted outage once and does not park a rejection', async () => {
    const parked: ParkInput[] = [];
    const quarantine = {
      async park(input: ParkInput) {
        parked.push(input);
        return { id: 'q1' };
      },
    };
    let calls = 0;
    const client: ResendLike = {
      emails: {
        async send() {
          calls += 1;
          return {
            data: null,
            error: {
              message: 'down',
              name: 'internal_server_error',
              statusCode: 500,
            },
          };
        },
      },
    };
    const sender = new ResendEmailSender({
      client,
      quarantine,
      retry: { retries: 1, minTimeout: 0, maxTimeout: 0, randomize: false },
    });
    await expect(
      sender.send({
        ...base,
        attachments: [
          {
            data: Buffer.from('x'),
            filename: 'a.txt',
            contentType: 'text/plain',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'Unavailable' });
    expect(calls).toBe(2);
    expect(parked).toHaveLength(1);
    expect(parked[0]).toMatchObject({
      source: 'email',
      operation: 'send',
      subject: 'key-1',
      attempts: 2,
      context: { adapter: 'resend' },
      error: { code: 'Unavailable', catalog: 'email' },
    });
    expect(parked[0]?.payload).toMatchObject({
      text: 'body',
      attachmentCount: 1,
    });
    expect(parked[0]?.payload).not.toHaveProperty('attachments');

    const rejected: ResendLike = {
      emails: {
        async send() {
          return {
            data: null,
            error: {
              message: 'nope',
              name: 'validation_error',
              statusCode: 422,
            },
          };
        },
      },
    };
    await expect(
      new ResendEmailSender({
        client: rejected,
        quarantine,
        retry: { retries: 3, minTimeout: 0, maxTimeout: 0, randomize: false },
      }).send(base),
    ).rejects.toMatchObject({ code: 'Rejected' });
    expect(parked).toHaveLength(1);
  });

  it('still throws Unavailable when park throws', async () => {
    const client: ResendLike = {
      emails: {
        async send() {
          return {
            data: null,
            error: {
              message: 'down',
              name: 'internal_server_error',
              statusCode: 500,
            },
          };
        },
      },
    };
    const sender = new ResendEmailSender({
      client,
      quarantine: {
        async park() {
          throw new Error('store down');
        },
      },
      retry: { retries: 0, minTimeout: 0, maxTimeout: 0, randomize: false },
    });
    await expect(sender.send(base)).rejects.toMatchObject({
      code: 'Unavailable',
    });
  });

  it('accepts the resend SDK client without a cast', () => {
    const sender = new ResendEmailSender({ client: new Resend('re_test') });
    expect(sender).toBeInstanceOf(ResendEmailSender);
  });

  it('keeps provider text and a sensitive message out of logs, errors, and quarantine', async () => {
    const cases: Array<[number, string, string]> = [
      [500, 'internal_server_error', 'Unavailable'],
      [429, 'rate_limit_exceeded', 'RateLimited'],
    ];
    for (const [statusCode, name, expected] of cases) {
      const logger = spyLogger();
      const parked: ParkInput[] = [];
      const sender = new ResendEmailSender({
        client: failing(statusCode, name),
        logger,
        quarantine: {
          async park(input) {
            parked.push(input);
            return { id: 'q1' };
          },
        },
        retry: noWait,
      });
      const thrown = await sender.send(secret).catch((error) => error);
      expect(thrown).toMatchObject({ code: expected });
      expect(parked).toHaveLength(1);
      expect(parked[0]).toMatchObject({
        subject: 'key-otp',
        attempts: 2,
        error: { code: expected, catalog: 'email' },
        context: { adapter: 'resend' },
      });
      expect(parked[0]?.payload).toEqual({
        sensitive: true,
        recipientCount: 2,
        attachmentCount: 0,
      });
      expect(logger.calls).toContainEqual([
        'warn',
        'email: resend attempt failed',
        { idempotencyKey: 'key-otp', status: statusCode, attempt: 1 },
      ]);
      for (const leaked of [address, code]) {
        expect(serialize(logger.calls)).not.toContain(leaked);
        expect(serialize(thrown)).not.toContain(leaked);
        expect(serialize(parked)).not.toContain(leaked);
      }
    }
  });

  it('rejects a 4xx with the default message', async () => {
    for (const message of [base, secret]) {
      const logger = spyLogger();
      const thrown = await new ResendEmailSender({
        client: failing(422, 'validation_error'),
        logger,
        retry: noWait,
      })
        .send(message)
        .catch((error) => error);
      expect(thrown).toMatchObject({
        code: 'Rejected',
        message: 'Email was rejected',
      });
      for (const leaked of [address, code]) {
        expect(serialize(logger.calls)).not.toContain(leaked);
        expect(serialize(thrown)).not.toContain(leaked);
      }
    }
  });

  it('retries a concurrent idempotent request and returns the stored answer', async () => {
    let calls = 0;
    const client: ResendLike = {
      emails: {
        async send() {
          calls += 1;
          if (calls === 1) {
            return failing(409, 'concurrent_idempotent_requests').emails.send(
              {} as never,
            );
          }
          return { data: { id: 'email_1' }, error: null };
        },
      },
    };
    const sender = new ResendEmailSender({ client, retry: noWait });
    await expect(
      sender.send({ ...base, idempotencyKey: 'key_1' }),
    ).resolves.toEqual({ id: 'email_1' });
    expect(calls).toBe(2);
  });

  it('reports Unavailable when the concurrent request outlasts the retries', async () => {
    const sender = new ResendEmailSender({
      client: failing(409, 'concurrent_idempotent_requests'),
      retry: noWait,
    });
    await expect(sender.send(base)).rejects.toMatchObject({
      code: 'Unavailable',
    });
  });

  it('throws KeyConflict, not Rejected, for a key reused with another payload', async () => {
    const parks: unknown[] = [];
    const logs = spyLogger();
    for (const exposeProviderErrors of [false, true]) {
      let calls = 0;
      const client: ResendLike = {
        emails: {
          send(...args) {
            calls += 1;
            return failing(409, 'invalid_idempotent_request').emails.send(
              ...args,
            );
          },
        },
      };
      const sender = new ResendEmailSender({
        client,
        retry: noWait,
        exposeProviderErrors,
        logger: logs,
        quarantine: {
          async park(input) {
            parks.push(input);
            return { id: 'parked' };
          },
        },
      });
      for (const message of [
        { ...base, idempotencyKey: 'key_1' },
        { ...secret, idempotencyKey: 'key_2' },
      ]) {
        const thrown = await sender.send(message).catch((error) => error);
        expect(EmailError.is(thrown)).toBe(true);
        expect(thrown).toMatchObject({
          code: 'KeyConflict',
          message:
            'Email idempotency key was already used with different content',
        });
        expect(serialize(thrown)).not.toContain(address);
        expect(serialize(thrown)).not.toContain('key_');
      }
      // Each send made one request, so a conflict is not retried.
      expect(calls).toBe(2);
    }
    expect(parks).toEqual([]);
    expect(logs.calls).toEqual([]);
  });

  it('exposes provider text only for a message that is not sensitive', async () => {
    const sender = new ResendEmailSender({
      client: failing(422, 'validation_error'),
      exposeProviderErrors: true,
      retry: noWait,
    });
    await expect(sender.send(base)).rejects.toMatchObject({
      code: 'Rejected',
      message: providerText,
    });
    const thrown = await sender.send(secret).catch((error) => error);
    expect(thrown).toMatchObject({
      code: 'Rejected',
      message: 'Email was rejected',
    });
    expect(serialize(thrown)).not.toContain(address);
    expect(serialize(thrown)).not.toContain(code);
  });

  it('logs only the error name when park fails', async () => {
    const quoting = {
      async park(): Promise<{ id: string }> {
        throw new Error(`Cannot park ${address}: Your code is ${code}`, {
          cause: new Error(`Duplicate row for ${address}`),
        });
      },
    };
    const plain: EmailMessage = { ...secret, sensitive: false };
    const cases: Array<[EmailMessage, boolean, boolean]> = [
      [plain, false, false],
      [secret, false, false],
      [secret, true, false],
      [plain, true, true],
    ];
    for (const [message, exposeProviderErrors, exposed] of cases) {
      const logger = spyLogger();
      const sender = new ResendEmailSender({
        client: failing(500, 'internal_server_error'),
        logger,
        quarantine: quoting,
        exposeProviderErrors,
        retry: noWait,
      });
      await expect(sender.send(message)).rejects.toMatchObject({
        code: 'Unavailable',
      });
      if (exposed) {
        expect(serialize(logger.calls)).toContain(
          `Duplicate row for ${address}`,
        );
        expect(serialize(logger.calls)).toContain(code);
        continue;
      }
      expect(logger.calls).toContainEqual([
        'error',
        'quarantine: park failed',
        { name: 'Error' },
      ]);
      for (const leaked of [address, code]) {
        expect(serialize(logger.calls)).not.toContain(leaked);
      }
    }
  });
});
