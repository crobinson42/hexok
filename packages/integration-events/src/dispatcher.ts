import type { ContractDefinition, ContractTopic } from './contract.js';
import { type IntegrationEnvelope, metaOf, readEnvelope } from './envelope.js';
import type { MessageConstructor } from './message.js';
import type { IntegrationHandler } from './subscriber.js';

export interface DispatcherOptions<T extends ContractTopic> {
  /** Choose one version of each handled type. */
  readonly handlers: readonly (IntegrationHandler<ContractDefinition> & {
    readonly event: T['messages'][number];
  })[];
  /** Message types this group deliberately skips, across all versions. */
  readonly ignore?: readonly T['messages'][number]['token'][];
}

/** The fields the dispatcher reads from a delivery. */
export interface IntegrationDelivery {
  readonly topic: string;
  readonly payload: unknown;
  readonly signal?: AbortSignal;
}

interface Route {
  readonly message: MessageConstructor;
  readonly handler: IntegrationHandler<ContractDefinition>;
}

/**
 * Build one handler for a topic. Every type needs a handler or an explicit
 * ignore. A rejection leaves the retry decision to the transport.
 */
export function createIntegrationDispatcher<
  C extends ContractDefinition,
  K extends keyof C['topics'] & string,
>(
  contract: C,
  key: K,
  options: DispatcherOptions<C['topics'][K]>,
): (delivery: IntegrationDelivery) => Promise<void> {
  const topic = contract.topics[key];
  if (!topic || !Object.hasOwn(contract.topics, key)) {
    throw new Error(`integration-events: unknown topic "${key}"`);
  }
  const types = new Set(topic.messages.map((message) => message.token));
  const routes = new Map<string, Route | null>();
  const add = (type: string, route: Route | null) => {
    if (!types.has(type)) {
      throw new Error(
        `integration-events: unknown type "${type}" on "${topic.name}"`,
      );
    }
    if (routes.has(type)) {
      throw new Error(
        `integration-events: duplicate route for "${type}" on "${topic.name}"`,
      );
    }
    routes.set(type, route);
  };
  for (const handler of options.handlers) {
    const message = handler.event;
    if (
      !topic.messages.includes(message) ||
      typeof handler.handle !== 'function'
    ) {
      throw new Error(
        `integration-events: invalid handler "${handler.token}" for "${topic.name}"`,
      );
    }
    add(message.token, { message, handler });
  }
  for (const type of options.ignore ?? []) add(type, null);
  for (const type of types) {
    if (!routes.has(type)) {
      throw new Error(
        `integration-events: missing handler or ignore for "${type}" on "${topic.name}"`,
      );
    }
  }

  return async (delivery) => {
    delivery.signal?.throwIfAborted();
    if (delivery.topic !== topic.name) {
      throw new Error(`integration-events: expected topic "${topic.name}"`);
    }
    const versions = readVersions(delivery.payload, contract.token);
    const type = versions[0].type;
    const route = routes.get(type);
    if (route === null) return;
    if (route === undefined) {
      throw new Error(
        `integration-events: unexpected type "${type}" on "${topic.name}"`,
      );
    }
    const { message, handler } = route;
    const envelope = versions.find((item) => item.version === message.version);
    if (!envelope) {
      throw new Error(
        `integration-events: missing "${type}" v${message.version}`,
      );
    }
    const event = message.parse(envelope.data);
    const meta = metaOf(envelope, delivery.signal);
    await handler.handle(event as never, meta as never);
  };
}

// Validate the entire bundle before handling or ignoring any part of it.
// Other versions can come from a newer contract this consumer does not know.
function readVersions(
  payload: unknown,
  source: string,
): [IntegrationEnvelope, ...IntegrationEnvelope[]] {
  const entries: unknown[] = Array.isArray(payload) ? payload : [];
  const first = readEnvelope(entries[0]);
  if (!first || first.source !== source || first.version < 1) {
    throw new Error(
      `integration-events: expected a version bundle from "${source}"`,
    );
  }
  const versions: [IntegrationEnvelope, ...IntegrationEnvelope[]] = [first];
  let previous = first.version;
  for (let i = 1; i < entries.length; i++) {
    const entry = readEnvelope(entries[i]);
    if (
      !entry ||
      entry.source !== source ||
      entry.id !== first.id ||
      entry.type !== first.type ||
      entry.time !== first.time ||
      entry.subject !== first.subject ||
      entry.version < 1 ||
      entry.version >= previous
    ) {
      throw new Error('integration-events: inconsistent version bundle');
    }
    versions.push(entry);
    previous = entry.version;
  }
  return versions;
}
