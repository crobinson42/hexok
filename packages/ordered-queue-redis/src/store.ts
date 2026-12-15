import { randomUUID } from 'node:crypto';
import {
  type BlockedPage,
  type BlockResolution,
  OrderedQueueError as Failure,
  type OrderedRegistration,
} from '@hexok/ordered-queue';
import type { Redis } from 'ioredis';
import * as scripts from './scripts.js';

interface Registration extends OrderedRegistration {
  readonly generation: string;
}

export interface Group extends Registration {
  readonly root: string;
}

export interface Grant {
  readonly orderingKey: string;
  readonly owner: string;
  readonly id: string;
  readonly payload: string;
  readonly deliveries: number;
}

const maxGroups = 32;
const pageSize = 100;

function due(root: string, generation: string) {
  return `${root}due:${generation}`;
}

// Read the membership first so EVAL receives all of its keys explicitly.
// GET can be repeated on a lost reply. Never repeat an ambiguous write.
async function registry(client: Redis, root: string) {
  const read = () => client.get(`${root}groups`);
  let raw: string | null;
  try {
    raw = await read();
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) throw error;
    raw = await read();
  }
  const groups: Registration[] = raw === null ? [] : JSON.parse(raw).groups;
  return { raw: raw ?? '', groups };
}

export async function findGroup(
  client: Redis,
  root: string,
  name: string,
): Promise<Group> {
  const group = (await registry(client, root)).groups.find(
    (g) => g.consumerGroup === name,
  );
  if (!group) throw Failure.UnknownGroup();
  return { root, ...group };
}

async function replace(
  client: Redis,
  root: string,
  raw: string,
  groups: Registration[],
  remove?: string,
) {
  const keys = [`${root}groups`];
  if (remove !== undefined) keys.push(due(root, remove));
  const result = await client.eval(
    scripts.changeRegistry,
    keys.length,
    ...keys,
    raw,
    JSON.stringify({ revision: randomUUID(), groups }),
  );
  if (result === 'busy') throw Failure.GroupBusy();
  return result === 'ok';
}

export async function register(
  client: Redis,
  root: string,
  options: OrderedRegistration,
): Promise<Group> {
  const { consumerGroup, maxDeliveries } = options;
  for (;;) {
    const { raw, groups } = await registry(client, root);
    const found = groups.find((g) => g.consumerGroup === consumerGroup);
    if (found) {
      if (found.maxDeliveries !== maxDeliveries) throw Failure.GroupConflict();
      return { root, ...found };
    }
    if (groups.length >= maxGroups) throw Failure.GroupLimit();
    const group = { consumerGroup, maxDeliveries, generation: randomUUID() };
    if (await replace(client, root, raw, [...groups, group]))
      return { root, ...group };
  }
}

export async function remove(
  client: Redis,
  root: string,
  name: string,
  generation: string,
) {
  for (;;) {
    const { raw, groups } = await registry(client, root);
    const found = groups.find((g) => g.consumerGroup === name);
    if (found?.generation !== generation) throw Failure.StaleGroup();
    if (
      await replace(
        client,
        root,
        raw,
        groups.filter((g) => g !== found),
        generation,
      )
    )
      return;
  }
}

export async function publish(
  client: Redis,
  root: string,
  key: string,
  payload: string,
  backlog?: (atLeast: number) => void,
): Promise<string> {
  const id = randomUUID();
  for (;;) {
    const { raw, groups } = await registry(client, root);
    if (!groups.length) throw Failure.NoConsumerGroups();
    const schedules = groups.map((g) => due(root, g.generation));
    const reply = await client.eval(
      scripts.append,
      2 + schedules.length,
      `${root}groups`,
      `${root}data`,
      ...schedules,
      raw,
      key,
      id + payload,
    );
    if (reply === 'ok') return id;
    if (typeof reply === 'number') {
      backlog?.(reply);
      return id;
    }
    if (reply !== 'changed')
      throw new Error('ordered-queue: unexpected publish reply');
  }
}

async function run(
  client: Redis,
  group: Group,
  script: string,
  ...args: (string | number)[]
) {
  const { root, generation } = group;
  const result = await client.eval(
    script,
    3,
    `${root}groups`,
    `${root}data`,
    due(root, generation),
    generation,
    ...args,
  );
  if (result === 'retired') throw Failure.StaleGroup();
  return result;
}

export async function claim(
  client: Redis,
  group: Group,
  leaseMs: number,
): Promise<Grant | number | 'idle' | 'blocked' | 'repaired'> {
  const owner = randomUUID();
  const reply = await run(client, group, scripts.take, owner, leaseMs);
  if (typeof reply === 'number') return reply;
  if (reply === 'idle' || reply === 'blocked' || reply === 'repaired')
    return reply;
  if (!Array.isArray(reply))
    throw new Error('ordered-queue: unexpected claim reply');
  const [orderingKey, entry, deliveries] = reply;
  return {
    owner,
    orderingKey,
    id: entry.slice(0, 36),
    payload: entry.slice(36),
    deliveries,
  };
}

export async function renew(
  client: Redis,
  group: Group,
  grants: readonly Grant[],
  leaseMs: number,
) {
  const result = await run(
    client,
    group,
    scripts.renewLeases,
    leaseMs,
    ...grants.flatMap((g) => [g.orderingKey, g.owner]),
  );
  if (!Array.isArray(result) || result.length !== grants.length)
    throw new Error('ordered-queue: unexpected renewal reply');
  return result.map((v) => v === 1);
}

export async function settle(
  client: Redis,
  group: Group,
  grant: Grant,
  outcome: 'ack' | 'decode' | number,
) {
  const reply = await run(
    client,
    group,
    scripts.finish,
    grant.orderingKey,
    grant.owner,
    outcome,
    randomUUID(),
  );
  if (reply !== 'ok' && reply !== 'stale' && reply !== 'blocked')
    throw new Error('ordered-queue: unexpected settlement reply');
  return reply;
}

export async function resolveBlock(
  client: Redis,
  group: Group,
  options: BlockResolution,
) {
  const reply = await run(
    client,
    group,
    scripts.finish,
    options.orderingKey,
    options.token,
    options.action === 'retry' ? 'resume' : 'skip',
  );
  if (reply !== 'ok') throw Failure.StaleResolution();
}

export async function blocked(
  client: Redis,
  group: Group,
  cursor?: string,
): Promise<BlockedPage> {
  const offset = cursor === undefined ? 0 : Number(cursor);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > Number.MAX_SAFE_INTEGER - pageSize ||
    (cursor !== undefined && String(offset) !== cursor)
  )
    throw Failure.InvalidInput('Invalid block cursor');
  const rows = await run(client, group, scripts.inspect, offset, pageSize);
  if (!Array.isArray(rows))
    throw new Error('ordered-queue: unexpected inspection reply');
  return {
    items: rows
      .slice(0, pageSize)
      .map(([orderingKey, id, deliveries, reason, time, token]) => ({
        consumerGroup: group.consumerGroup,
        orderingKey,
        id,
        deliveries,
        reason,
        blockedAt: new Date(time),
        token,
      })),
    ...(rows.length > pageSize ? { cursor: String(offset + pageSize) } : {}),
  };
}
