import {
  Queue,
  type QueueDisposition,
  type QueueHandler,
  type QueuePublishOptions,
  type QueueSubscribeOptions,
} from '@hexok/queue';
import { Adapter, CodedError, EventHandler } from 'hexok';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Contract } from './contract.js';
import { createIntegrationDispatcher } from './dispatcher.js';
import type { IntegrationMeta } from './envelope.js';
import { Message } from './message.js';
import { IntegrationPublisher, prepareIntegrationEvent } from './publisher.js';
import { IntegrationSubscriber, type ParkInput } from './subscriber.js';

class InvoicePaid extends Message(
  'invoice.paid',
  1,
  z.object({ invoiceId: z.string(), amountCents: z.number().int() }),
) {}
class InvoicePaidV2 extends Message(
  'invoice.paid',
  2,
  z.object({
    invoiceId: z.string(),
    amount: z.object({ cents: z.number().int(), currency: z.string() }),
  }),
  {
    downgrade: {
      to: InvoicePaid,
      map: (v2) => ({ invoiceId: v2.invoiceId, amountCents: v2.amount.cents }),
    },
  },
) {}
class InvoiceVoided extends Message(
  'invoice.voided',
  1,
  z.object({ invoiceId: z.string() }),
) {}
class CustomerCreated extends Message(
  'customer.created',
  1,
  z.object({ customerId: z.string() }),
) {}

class Billing extends Contract('billing', {
  invoices: [InvoicePaid, InvoicePaidV2, InvoiceVoided],
  customers: [CustomerCreated],
}) {}

class Outside extends Message('outside', 1, z.object({})) {}

type Delivery = {
  topic: string;
  group: string;
  disposition: QueueDisposition | 'threw';
};

/** Every subscription of a topic receives each publish, once. */
class MemoryQueue extends Adapter(Queue) {
  readonly published: Array<{ topic: string; payload: unknown }> = [];
  readonly deliveries: Delivery[] = [];
  readonly subscribed: Array<{
    topic: string;
    options: QueueSubscribeOptions<unknown>;
  }> = [];
  readonly unsubscribed: Array<{ topic: string; consumerGroup: string }> = [];
  /** The 1-based `subscribe` call that rejects with `subscribeError`. */
  failSubscribeAt: number | undefined;
  readonly subscribeError = new Error('subscribe failed');
  /** When set, `unsubscribe` rejects with it. */
  unsubscribeError: Error | undefined;
  #subscribeCalls = 0;
  readonly #handlers = new Map<
    string,
    Array<{ group: string; handler: QueueHandler<unknown> }>
  >();

  /** Cannot delay, so it throws on `delayMs` and on a retry result, as the port requires. */
  async publish(
    topic: string,
    payload: unknown,
    options: QueuePublishOptions = {},
  ): Promise<string> {
    if (options.delayMs) throw new Error('memory queue: cannot delay');
    this.published.push({ topic, payload });
    const id = `${this.published.length}-0`;
    for (const { group, handler } of this.#handlers.get(topic) ?? []) {
      let returned: Awaited<ReturnType<QueueHandler<unknown>>>;
      try {
        returned = await handler({ id, topic, payload, deliveries: 1 });
      } catch {
        this.deliveries.push({ topic, group, disposition: 'threw' });
        continue;
      }
      if (typeof returned === 'object') {
        throw new Error('memory queue: cannot delay a retry');
      }
      this.deliveries.push({ topic, group, disposition: returned ?? 'ack' });
    }
    return id;
  }

  async subscribe<T>(
    topic: string,
    options: QueueSubscribeOptions<T>,
  ): Promise<void> {
    this.#subscribeCalls += 1;
    if (this.#subscribeCalls === this.failSubscribeAt) {
      throw this.subscribeError;
    }
    const subscriptions = this.#handlers.get(topic) ?? [];
    subscriptions.push({
      group: options.consumerGroup,
      handler: options.handler as QueueHandler<unknown>,
    });
    this.#handlers.set(topic, subscriptions);
    this.subscribed.push({
      topic,
      options: options as QueueSubscribeOptions<unknown>,
    });
  }

  async unsubscribe(
    topic: string,
    options: { readonly consumerGroup: string },
  ): Promise<void> {
    this.unsubscribed.push({ topic, consumerGroup: options.consumerGroup });
    if (this.unsubscribeError) throw this.unsubscribeError;
    const subscriptions = this.#handlers.get(topic) ?? [];
    this.#handlers.set(
      topic,
      subscriptions.filter((s) => s.group !== options.consumerGroup),
    );
  }
}

const time = new Date('2026-11-05T12:00:00.000Z');

let queue: MemoryQueue;
let publisher: IntegrationPublisher<typeof Billing>;

beforeEach(() => {
  queue = new MemoryQueue();
  publisher = new IntegrationPublisher(Billing, { queue });
});

describe('one entry per integration event', () => {
  const paid = new InvoicePaidV2({
    invoiceId: 'inv_1',
    amount: { cents: 500, currency: 'USD' },
  });
  const entry = prepareIntegrationEvent(Billing, paid, {
    id: 'evt_1',
    time,
    subject: 'inv_1',
  });
  const [v2, v1] = entry.payload;
  const ignore = [InvoiceVoided.token] as const;
  class Sync extends EventHandler('sync', InvoicePaid) {
    readonly seen: Array<{ event: InvoicePaid; meta?: IntegrationMeta }> = [];
    handle(event: InvoicePaid, meta?: IntegrationMeta) {
      this.seen.push({ event, ...(meta && { meta }) });
    }
  }

  it('bundles the same envelopes the ordinary publisher sends separately', async () => {
    await publisher.publish(paid, { id: 'evt_1', time, subject: 'inv_1' });
    expect(entry).toEqual({
      topic: 'billing.invoices',
      id: 'evt_1',
      payload: queue.published.map((item) => item.payload),
    });
    expect(entry.payload.map((item) => item.version)).toEqual([2, 1]);
    expect(() =>
      prepareIntegrationEvent(
        Billing,
        // @ts-expect-error Only the newest version can be prepared.
        new InvoicePaid({ invoiceId: 'inv_1', amountCents: 10 }),
      ),
    ).toThrow('has a newer version');
    expect(() =>
      prepareIntegrationEvent(
        Billing,
        new InvoiceVoided({ invoiceId: 1 } as never),
      ),
    ).toThrow('validation failed');
  });

  it('allows an older contract to select its version once and passes the attempt signal', async () => {
    class Older extends Contract('billing', {
      invoices: [InvoicePaid, InvoiceVoided],
    }) {}
    const sync = new Sync();
    const dispatch = createIntegrationDispatcher(Older, 'invoices', {
      handlers: [sync],
      ignore,
    });
    const { signal } = new AbortController();
    await dispatch({ ...entry, signal });
    await dispatch(
      prepareIntegrationEvent(
        Billing,
        new InvoiceVoided({ invoiceId: 'inv_1' }),
      ),
    );
    expect(sync.seen).toHaveLength(1);
    expect(sync.seen[0]?.event).toBeInstanceOf(InvoicePaid);
    expect(sync.seen[0]?.event.payload).toEqual({
      invoiceId: 'inv_1',
      amountCents: 500,
    });
    expect(sync.seen[0]?.meta).toEqual({
      id: 'evt_1',
      source: 'billing',
      time: time.toISOString(),
      subject: 'inv_1',
      signal,
    });
  });

  it('requires exactly one route per type on the selected topic', () => {
    const sync = new Sync();
    const newer = { token: 'newer', event: InvoicePaidV2, handle() {} };
    expect(() =>
      createIntegrationDispatcher(Billing, 'invoices', { handlers: [sync] }),
    ).toThrow('missing handler or ignore for "invoice.voided"');
    expect(() =>
      createIntegrationDispatcher(Billing, 'invoices', {
        handlers: [sync, newer],
        ignore,
      }),
    ).toThrow('duplicate route');
    expect(() =>
      createIntegrationDispatcher(Billing, 'invoices', {
        handlers: [sync],
        ignore: [InvoicePaid.token, ...ignore],
      }),
    ).toThrow('duplicate route');
    expect(() =>
      createIntegrationDispatcher(Billing, 'invoices', {
        handlers: [sync],
        // @ts-expect-error Ignores name types on this topic.
        ignore: ['customer.created'],
      }),
    ).toThrow('unknown type');
    expect(() =>
      createIntegrationDispatcher(Billing, 'customers', {
        // @ts-expect-error InvoicePaid is on invoices.
        handlers: [sync],
      }),
    ).toThrow('invalid handler');
  });

  it('rejects invalid bundles before dispatch, including those with an ignored first type', async () => {
    const sync = new Sync();
    const dispatch = createIntegrationDispatcher(Billing, 'invoices', {
      handlers: [sync],
      ignore,
    });
    await expect(
      dispatch({ ...entry, topic: 'billing.customers' }),
    ).rejects.toThrow('expected topic');
    for (const payload of [
      v1,
      [],
      [null],
      [v2],
      [v1, v1],
      [v1, v2],
      [v1, null],
      [{ ...v1, source: 'other' }],
      [{ ...v1, type: 'unknown' }],
      [{ ...v2, type: InvoiceVoided.token }, v1],
      [v2, { ...v1, id: 'different' }],
      [v2, { ...v1, subject: 'different' }],
      [v2, { ...v1, time: 'different' }],
      [v2, { ...v1, data: {} }],
    ]) {
      await expect(dispatch({ ...entry, payload })).rejects.toThrow();
    }
    expect(sync.seen).toEqual([]);
  });

  it('propagates cancellation and handler failures to the queue', async () => {
    const failure = new Error('write failed');
    const dispatch = createIntegrationDispatcher(Billing, 'invoices', {
      handlers: [
        {
          token: 'sync',
          event: InvoicePaidV2,
          async handle() {
            throw failure;
          },
        },
      ],
      ignore,
    });
    const cancelled = new Error('lease lost');
    await expect(
      dispatch({ ...entry, signal: AbortSignal.abort(cancelled) }),
    ).rejects.toBe(cancelled);
    await expect(dispatch(entry)).rejects.toBe(failure);
  });
});

describe('IntegrationPublisher', () => {
  it('publishes a CloudEvents envelope to the message topic', async () => {
    const id = await publisher.publish(
      new CustomerCreated({ customerId: 'cus_1' }),
    );

    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(queue.published).toHaveLength(1);
    const [entry] = queue.published;
    expect(entry?.topic).toBe('billing.customers');
    expect(entry?.payload).toEqual({
      specversion: '1.0',
      id,
      source: 'billing',
      type: 'customer.created',
      version: 1,
      time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      data: { customerId: 'cus_1' },
    });
    expect(entry?.payload).not.toHaveProperty('subject');
  });

  it('uses the id, time, and subject it is given', async () => {
    const id = await publisher.publish(
      new InvoiceVoided({ invoiceId: 'inv_1' }),
      { id: 'evt_1', time, subject: 'inv_1' },
    );

    expect(id).toBe('evt_1');
    expect(queue.published[0]?.payload).toMatchObject({
      id: 'evt_1',
      time: '2026-11-05T12:00:00.000Z',
      subject: 'inv_1',
    });
  });

  it('publishes the newest version, then each downgrade, with one id', async () => {
    await publisher.publish(
      new InvoicePaidV2({
        invoiceId: 'inv_1',
        amount: { cents: 500, currency: 'USD' },
      }),
      { id: 'evt_1', time },
    );

    expect(queue.published).toEqual([
      {
        topic: 'billing.invoices',
        payload: expect.objectContaining({
          id: 'evt_1',
          type: 'invoice.paid',
          version: 2,
          data: { invoiceId: 'inv_1', amount: { cents: 500, currency: 'USD' } },
        }),
      },
      {
        topic: 'billing.invoices',
        payload: expect.objectContaining({
          id: 'evt_1',
          type: 'invoice.paid',
          version: 1,
          time: '2026-11-05T12:00:00.000Z',
          data: { invoiceId: 'inv_1', amountCents: 500 },
        }),
      },
    ]);
  });

  it('rejects a version that has a newer version', async () => {
    await expect(
      publisher.publish(
        // @ts-expect-error v1 is superseded by v2
        new InvoicePaid({ invoiceId: 'inv_1', amountCents: 500 }),
      ),
    ).rejects.toThrow(
      'integration-events: "invoice.paid" v1 has a newer version in topic "billing.invoices"',
    );
    expect(queue.published).toEqual([]);
  });

  it('rejects a message that is not in the contract', async () => {
    await expect(
      // @ts-expect-error Outside is not in Billing
      publisher.publish(new Outside({})),
    ).rejects.toThrow(
      'integration-events: "outside" v1 is not in contract "billing"',
    );
  });

  it('rejects an invalid payload before publishing', async () => {
    const error = await publisher
      .publish(new InvoiceVoided({ invoiceId: 1 } as never))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CodedError);
    expect(error).toMatchObject({
      code: 'VALIDATION',
      message: 'integration-events: "invoice.voided" v1 validation failed',
    });
    expect(queue.published).toEqual([]);
  });

  it('rejects an invalid downgrade before publishing any version', async () => {
    class V1 extends Message('n', 1, z.object({ a: z.string() })) {}
    class V2 extends Message('n', 2, z.object({ b: z.string() }), {
      downgrade: { to: V1, map: (v2) => ({ a: v2.b.length as never }) },
    }) {}
    class Broken extends Contract('broken', { t: [V1, V2] }) {}
    const broken = new IntegrationPublisher(Broken, { queue });

    await expect(broken.publish(new V2({ b: 'x' }))).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'integration-events: "n" v1 validation failed',
    });
    expect(queue.published).toEqual([]);
  });

  describe('sends the JSON form it validates', () => {
    class Plan extends Message(
      'plan',
      1,
      z.object({ id: z.string(), tier: z.string() }),
    ) {}
    const mapped: unknown[] = [];
    class PlanV2 extends Message(
      'plan',
      2,
      z.object({ id: z.string(), tier: z.string().default('free') }),
      {
        downgrade: {
          to: Plan,
          map: (v2) => {
            mapped.push(v2);
            return { id: v2.id, tier: v2.tier };
          },
        },
      },
    ) {}
    class Big extends Message('big', 1, z.object({ cents: z.number() })) {}
    class BigV2 extends Message('big', 2, z.object({ cents: z.bigint() }), {
      downgrade: { to: Big, map: (v2) => ({ cents: Number(v2.cents) }) },
    }) {}
    class Scheduled extends Message(
      'scheduled',
      1,
      z.object({ at: z.date() }),
    ) {}
    class Charged extends Message(
      'charged',
      1,
      z.object({ cents: z.string().transform(Number) }),
    ) {}
    class Plans extends Contract('plans', {
      plans: [Plan, PlanV2],
      big: [Big, BigV2],
      scheduled: [Scheduled],
      charged: [Charged],
    }) {}

    let plans: IntegrationPublisher<typeof Plans>;

    beforeEach(() => {
      mapped.length = 0;
      plans = new IntegrationPublisher(Plans, { queue });
    });

    it('sends the input, so a consumer with the same schema accepts it', async () => {
      await plans.publish(new Charged({ cents: '500' } as never));

      const data = (
        queue.published[0]?.payload as { data?: unknown } | undefined
      )?.data;
      expect(data).toEqual({ cents: '500' });
      expect(Charged.parse(data).payload).toEqual({ cents: 500 });
    });

    it('downgrades the schema output', async () => {
      await plans.publish(new PlanV2({ id: 'p_1' } as never));

      expect(mapped).toEqual([{ id: 'p_1', tier: 'free' }]);
      expect(queue.published[0]?.payload).toHaveProperty('data', {
        id: 'p_1',
      });
      expect(queue.published[1]?.payload).toHaveProperty('data', {
        id: 'p_1',
        tier: 'free',
      });
    });

    it('rejects a Date, which arrives as a string', async () => {
      const error = await plans
        .publish(new Scheduled({ at: time }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(CodedError);
      expect(error).toMatchObject({
        code: 'VALIDATION',
        message: 'integration-events: "scheduled" v1 validation failed',
      });
      expect(queue.published).toEqual([]);
    });

    it('rejects a payload that is not JSON before publishing any version', async () => {
      const error = await plans
        .publish(new BigV2({ cents: 500n }))
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(CodedError);
      expect(error).toMatchObject({
        code: 'VALIDATION',
        message: expect.stringContaining(
          'integration-events: "big" v2 payload is not JSON: ',
        ),
      });
      expect(queue.published).toEqual([]);
    });
  });
});

describe('IntegrationSubscriber', () => {
  const received: Array<{ event: object; meta: IntegrationMeta | undefined }> =
    [];
  const parked: ParkInput[] = [];
  const logged: Array<{ message: string; fields: unknown }> = [];

  class SyncInvoice extends EventHandler('sync-invoice', InvoicePaid) {
    handle(event: InvoicePaid, meta?: IntegrationMeta): void {
      received.push({ event, meta });
    }
  }
  class SyncInvoiceV2 extends EventHandler('sync-invoice-v2', InvoicePaidV2) {
    handle(event: InvoicePaidV2, meta?: IntegrationMeta): void {
      received.push({ event, meta });
    }
  }
  class CustomerHandler extends EventHandler('customer', CustomerCreated) {
    handle(event: CustomerCreated, meta?: IntegrationMeta): void {
      received.push({ event, meta });
    }
  }
  class FailingHandler extends EventHandler('failing', InvoiceVoided) {
    handle(): void {
      throw new Error('boom');
    }
  }

  let subscriber: IntegrationSubscriber<typeof Billing>;

  beforeEach(() => {
    received.length = 0;
    parked.length = 0;
    logged.length = 0;
    subscriber = new IntegrationSubscriber(Billing, {
      queue,
      service: 'crm',
      logger: {
        error: (message, fields) =>
          logged.push({
            message: message instanceof Error ? message.message : message,
            fields,
          }),
      },
      quarantine: {
        park: async (input) => {
          parked.push(input);
          return { id: String(parked.length) };
        },
      },
    });
  });

  it('subscribes each handler with group <service>:<token>', async () => {
    const subscriptions = await subscriber.subscribe({
      maxDeliveries: 5,
      startFrom: 'earliest',
      handlers: [new SyncInvoice(), new CustomerHandler()],
    });

    expect(subscriptions).toEqual([
      {
        topic: 'billing.invoices',
        group: 'crm:sync-invoice',
        type: 'invoice.paid',
        version: 1,
      },
      {
        topic: 'billing.customers',
        group: 'crm:customer',
        type: 'customer.created',
        version: 1,
      },
    ]);
    expect(queue.subscribed.map((s) => [s.topic, s.options])).toEqual([
      [
        'billing.invoices',
        expect.objectContaining({
          consumerGroup: 'crm:sync-invoice',
          maxDeliveries: 5,
          startFrom: 'earliest',
        }),
      ],
      [
        'billing.customers',
        expect.objectContaining({ consumerGroup: 'crm:customer' }),
      ],
    ]);
  });

  it('omits startFrom when it is not given', async () => {
    await subscriber.subscribe({
      maxDeliveries: 1,
      handlers: [new SyncInvoice()],
    });

    expect(queue.subscribed[0]?.options).not.toHaveProperty('startFrom');
  });

  it('delivers each version to its handler and skips the rest', async () => {
    await subscriber.subscribe({
      maxDeliveries: 5,
      handlers: [new SyncInvoice(), new SyncInvoiceV2()],
    });

    await publisher.publish(
      new InvoicePaidV2({
        invoiceId: 'inv_1',
        amount: { cents: 500, currency: 'USD' },
      }),
      { id: 'evt_1', time, subject: 'inv_1' },
    );
    await publisher.publish(new InvoiceVoided({ invoiceId: 'inv_1' }));

    expect(received).toHaveLength(2);
    const [v2, v1] = received;
    expect(v2?.event).toBeInstanceOf(InvoicePaidV2);
    expect(v1?.event).toBeInstanceOf(InvoicePaid);
    expect((v1?.event as InvoicePaid | undefined)?.payload).toEqual({
      invoiceId: 'inv_1',
      amountCents: 500,
    });
    expect(v1?.meta).toEqual({
      id: 'evt_1',
      source: 'billing',
      time: '2026-11-05T12:00:00.000Z',
      subject: 'inv_1',
    });
    expect(queue.deliveries.every((d) => d.disposition === 'ack')).toBe(true);
    expect(queue.deliveries).toHaveLength(6);
  });

  it('omits subject from meta when the envelope has none', async () => {
    await subscriber.subscribe({
      maxDeliveries: 1,
      handlers: [new CustomerHandler()],
    });
    await publisher.publish(new CustomerCreated({ customerId: 'cus_1' }));

    expect(received[0]?.meta).not.toHaveProperty('subject');
  });

  it('parks and drops an entry that is not an envelope', async () => {
    await subscriber.subscribe({
      maxDeliveries: 1,
      handlers: [new SyncInvoice()],
    });
    await queue.publish('billing.invoices', { hello: 'world' });

    expect(received).toEqual([]);
    expect(queue.deliveries).toEqual([
      {
        topic: 'billing.invoices',
        group: 'crm:sync-invoice',
        disposition: 'drop',
      },
    ]);
    expect(logged).toEqual([
      {
        message: 'integration-events: entry is not an integration event',
        fields: {
          topic: 'billing.invoices',
          group: 'crm:sync-invoice',
          id: '1-0',
        },
      },
    ]);
    expect(parked).toEqual([
      {
        source: 'integration-events',
        operation: 'deliver',
        subject: 'billing.invoices:1-0',
        payload: { hello: 'world' },
        error: {
          name: 'Error',
          message: 'integration-events: entry is not an integration event',
        },
        attempts: 1,
        occurredAt: expect.any(Date),
        context: { group: 'crm:sync-invoice' },
      },
    ]);
  });

  it('parks the delivery count as attempts', async () => {
    await subscriber.subscribe({
      maxDeliveries: 5,
      handlers: [new SyncInvoice()],
    });
    const handler = queue.subscribed[0]?.options.handler;

    await expect(
      handler?.({
        id: '7-0',
        topic: 'billing.invoices',
        payload: null,
        deliveries: 3,
      }),
    ).resolves.toBe('drop');
    expect(parked[0]?.attempts).toBe(3);
  });

  it('parks and drops data its schema rejects', async () => {
    await subscriber.subscribe({
      maxDeliveries: 1,
      handlers: [new SyncInvoice()],
    });
    await queue.publish('billing.invoices', {
      specversion: '1.0',
      id: 'evt_1',
      source: 'billing',
      type: 'invoice.paid',
      version: 1,
      time: time.toISOString(),
      data: { invoiceId: 'inv_1' },
    });

    expect(received).toEqual([]);
    expect(queue.deliveries[0]?.disposition).toBe('drop');
    expect(parked[0]?.error).toEqual({
      name: 'CodedError',
      message: 'hexok: invoice.paid validation failed',
      code: 'VALIDATION',
    });
  });

  describe('when `parse` throws an error that is not this copy of CodedError', () => {
    class Imported extends Message('imported', 1, z.object({})) {
      static failure: Error;
      static override parse(): never {
        throw Imported.failure;
      }
    }
    class Imports extends Contract('imports', { all: [Imported] }) {}
    class SyncImported extends EventHandler('sync-imported', Imported) {
      async handle(): Promise<void> {}
    }

    const deliver = async (failure: Error): Promise<void> => {
      Imported.failure = failure;
      const imports = new IntegrationSubscriber(Imports, {
        queue,
        service: 'crm',
        quarantine: {
          park: async (input) => {
            parked.push(input);
            return { id: 'q_1' };
          },
        },
      });
      await imports.subscribe({
        maxDeliveries: 5,
        handlers: [new SyncImported()],
      });
      await queue.publish('imports.all', {
        specversion: '1.0',
        id: 'evt_1',
        source: 'imports',
        type: 'imported',
        version: 1,
        time: time.toISOString(),
        data: {},
      });
    };

    it('parks and drops a schema rejection from another copy of hexok', async () => {
      const rejection = Object.assign(new Error('rejected'), {
        name: 'CodedError',
        code: 'VALIDATION',
      });
      expect(rejection).not.toBeInstanceOf(CodedError);

      await deliver(rejection);

      expect(queue.deliveries[0]?.disposition).toBe('drop');
      expect(parked[0]?.error).toEqual({
        name: 'CodedError',
        message: 'rejected',
        code: 'VALIDATION',
      });
    });

    it.each([
      ['CodedError', 'OTHER'],
      ['AppError', 'VALIDATION'],
    ])('leaves a %s with code %s to the queue', async (name, code) => {
      await deliver(Object.assign(new Error('failed'), { name, code }));

      expect(queue.deliveries[0]?.disposition).toBe('threw');
      expect(parked).toEqual([]);
    });
  });

  it('logs and drops with no quarantine sink', async () => {
    const unparked = new IntegrationSubscriber(Billing, {
      queue,
      service: 'crm',
      logger: {
        error: (message, fields) =>
          logged.push({
            message: message instanceof Error ? message.message : message,
            fields,
          }),
      },
    });
    await unparked.subscribe({
      maxDeliveries: 1,
      handlers: [new SyncInvoice()],
    });
    await queue.publish('billing.invoices', null);

    expect(queue.deliveries[0]?.disposition).toBe('drop');
    expect(logged.map((entry) => entry.message)).toEqual([
      'integration-events: entry is not an integration event',
    ]);
  });

  it('logs a failed park and throws so the queue retries', async () => {
    const failing = new IntegrationSubscriber(Billing, {
      queue,
      service: 'crm',
      logger: {
        error: (message, fields) =>
          logged.push({
            message: message instanceof Error ? message.message : message,
            fields,
          }),
      },
      quarantine: {
        park: async () => {
          throw new Error('quarantine down');
        },
      },
    });
    await failing.subscribe({
      maxDeliveries: 1,
      handlers: [new SyncInvoice()],
    });
    const handler = queue.subscribed[0]?.options.handler;

    await expect(
      handler?.({
        id: '1-0',
        topic: 'billing.invoices',
        payload: null,
        deliveries: 1,
      }),
    ).rejects.toThrow('quarantine down');
    expect(logged.map((entry) => entry.message)).toEqual([
      'integration-events: entry is not an integration event',
      'quarantine down',
    ]);
  });

  it('throws an Error when the park rejects with a non-Error', async () => {
    const failing = new IntegrationSubscriber(Billing, {
      queue,
      service: 'crm',
      quarantine: {
        park: () => Promise.reject('down'),
      },
    });
    await failing.subscribe({
      maxDeliveries: 1,
      handlers: [new SyncInvoice()],
    });
    const handler = queue.subscribed[0]?.options.handler;

    await expect(
      handler?.({
        id: '1-0',
        topic: 'billing.invoices',
        payload: null,
        deliveries: 1,
      }),
    ).rejects.toThrow(new Error('integration-events: park failed'));
  });

  it('lets a handler throw so the queue retries', async () => {
    await subscriber.subscribe({
      maxDeliveries: 3,
      handlers: [new FailingHandler()],
    });
    await publisher.publish(new InvoiceVoided({ invoiceId: 'inv_1' }));

    expect(queue.deliveries).toEqual([
      { topic: 'billing.invoices', group: 'crm:failing', disposition: 'threw' },
    ]);
    expect(parked).toEqual([]);
  });

  it('rejects a handler whose message is not in the contract', async () => {
    class OutsideHandler extends EventHandler('outside', Outside) {
      handle(): void {}
    }

    await expect(
      subscriber.subscribe({
        maxDeliveries: 1,
        // @ts-expect-error Outside is not in Billing
        handlers: [new SyncInvoice(), new OutsideHandler()],
      }),
    ).rejects.toThrow(
      'integration-events: handler "outside" handles "outside" v1, which is not in contract "billing"',
    );
    expect(queue.subscribed).toEqual([]);
  });

  it('rejects two handlers that share a group on one topic', async () => {
    class Twin extends EventHandler('sync-invoice', InvoiceVoided) {
      handle(): void {}
    }
    const message =
      'integration-events: group "crm:sync-invoice" on topic "billing.invoices" is already subscribed. Give each handler its own token';

    await expect(
      subscriber.subscribe({
        maxDeliveries: 1,
        handlers: [new SyncInvoice(), new Twin()],
      }),
    ).rejects.toThrow(message);
    expect(queue.subscribed).toEqual([]);

    await subscriber.subscribe({
      maxDeliveries: 1,
      handlers: [new SyncInvoice()],
    });
    await expect(
      subscriber.subscribe({ maxDeliveries: 1, handlers: [new Twin()] }),
    ).rejects.toThrow(message);
  });

  it('rejects one of two concurrent subscribes of the same handler', async () => {
    const results = await Promise.allSettled([
      subscriber.subscribe({ maxDeliveries: 1, handlers: [new SyncInvoice()] }),
      subscriber.subscribe({ maxDeliveries: 1, handlers: [new SyncInvoice()] }),
    ]);

    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toEqual(
      new Error(
        'integration-events: group "crm:sync-invoice" on topic "billing.invoices" is already subscribed. Give each handler its own token',
      ),
    );
    expect(
      queue.subscribed.filter(
        (s) => s.options.consumerGroup === 'crm:sync-invoice',
      ),
    ).toHaveLength(1);
  });

  it('unsubscribes what it subscribed when a queue subscribe fails', async () => {
    const handlers = [
      new SyncInvoice(),
      new CustomerHandler(),
      new FailingHandler(),
    ];
    queue.failSubscribeAt = 2;

    await expect(
      subscriber.subscribe({ maxDeliveries: 1, handlers }),
    ).rejects.toBe(queue.subscribeError);
    expect(queue.unsubscribed).toEqual([
      { topic: 'billing.invoices', consumerGroup: 'crm:sync-invoice' },
    ]);

    await expect(
      subscriber.subscribe({ maxDeliveries: 1, handlers }),
    ).resolves.toHaveLength(3);
  });

  it('keeps a group reserved when its rollback unsubscribe fails', async () => {
    const handlers = [new SyncInvoice(), new CustomerHandler()];
    queue.failSubscribeAt = 2;
    queue.unsubscribeError = new Error('unsubscribe failed');

    await expect(
      subscriber.subscribe({ maxDeliveries: 1, handlers }),
    ).rejects.toBe(queue.subscribeError);
    expect(logged).toContainEqual({
      message: 'unsubscribe failed',
      fields: { topic: 'billing.invoices', group: 'crm:sync-invoice' },
    });

    await expect(
      subscriber.subscribe({ maxDeliveries: 1, handlers: [new SyncInvoice()] }),
    ).rejects.toThrow(
      '"crm:sync-invoice" on topic "billing.invoices" is already subscribed',
    );
    await expect(
      subscriber.subscribe({
        maxDeliveries: 1,
        handlers: [new CustomerHandler()],
      }),
    ).resolves.toHaveLength(1);
  });

  it('rejects a bad service name', () => {
    for (const service of ['', 'c:rm', 'c rm']) {
      expect(
        () => new IntegrationSubscriber(Billing, { queue, service }),
      ).toThrow(`integration-events: service "${service}" must match`);
    }
  });
});
