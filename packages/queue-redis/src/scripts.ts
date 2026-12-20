import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

/**
 * What a check-and-act script did. `gone` means the key, group, or consumer no longer exists, such as when another `maintain()` run removed it first.
 * The scripts reply 1, 0, and -1.
 */
export type ScriptOutcome = 'removed' | 'kept' | 'gone';

/** Lua that returns a group's `XINFO GROUPS` fields by name, or nil when the key or the group does not exist. */
const groupLookup = `
local function groupOf(key, name)
  if redis.call('EXISTS', key) == 0 then return nil end
  for _, row in ipairs(redis.call('XINFO', 'GROUPS', key)) do
    local fields = {}
    for i = 1, #row, 2 do fields[row[i]] = row[i + 1] end
    if fields['name'] == name then return fields end
  end
  return nil
end
`;

/**
 * Deletes a consumer only when it owns no pending entry.
 * DELCONSUMER drops the consumer's pending entries, and no other consumer could then reclaim them.
 */
// Atomic, because a read still blocked in Redis can hand the consumer an entry between XPENDING and DELCONSUMER.
export const releaseConsumerScript = `${groupLookup}
if groupOf(KEYS[1], ARGV[1]) == nil then
  return -1
end
local found = false
for _, row in ipairs(redis.call('XINFO', 'CONSUMERS', KEYS[1], ARGV[1])) do
  for i = 1, #row, 2 do
    if row[i] == 'name' and row[i + 1] == ARGV[2] then found = true end
  end
end
if not found then
  return -1
end
if #redis.call('XPENDING', KEYS[1], ARGV[1], '-', '+', 1, ARGV[2]) > 0 then
  return 0
end
redis.call('XGROUP', 'DELCONSUMER', KEYS[1], ARGV[1], ARGV[2])
return 1
`;

/** `kept` when the consumer owns a pending entry. */
export async function releaseConsumer(
  commands: Redis,
  key: string,
  group: string,
  consumer: string,
): Promise<ScriptOutcome> {
  const reply = await commands.eval(
    releaseConsumerScript,
    1,
    key,
    group,
    consumer,
  );
  return verdict(reply, 'consumer release');
}

/**
 * Acks the consumer's pending entries that are gone from the stream, and returns their ids.
 * Redis 6.2 keeps such an entry pending and `XAUTOCLAIM` returns it as `nil`, without its id.
 */
export const ackDeletedScript = `
local gone = {}
for _, row in ipairs(redis.call('XPENDING', KEYS[1], ARGV[1], '-', '+', ARGV[3], ARGV[2])) do
  if #redis.call('XRANGE', KEYS[1], row[1], row[1]) == 0 then
    gone[#gone + 1] = row[1]
  end
end
if #gone > 0 then
  redis.call('XACK', KEYS[1], ARGV[1], unpack(gone))
end
return gone
`;

/** How many of the consumer's pending entries one {@link ackDeleted} call checks. */
const ACK_DELETED_SCAN = 1000;

/** Acks the consumer's pending entries that are gone from the stream. Resolves their ids. */
export async function ackDeleted(
  commands: Redis,
  key: string,
  group: string,
  consumer: string,
): Promise<string[]> {
  const reply = await commands.eval(
    ackDeletedScript,
    1,
    key,
    group,
    consumer,
    ACK_DELETED_SCAN,
  );
  return Array.isArray(reply) ? reply.map(String) : [];
}

/**
 * Destroys a group only while it has no consumers, nothing pending, and no entry after its last-delivered id.
 * Replies 2 for a group with an entry it has not read. An entry the stream trimmed lies before that id and does not count.
 * `XRANGE` with an exclusive start needs Redis 6.2.
 */
// Atomic, because a consumer can join, or a message can be published, between the XINFO that maintain() read and the destroy.
export const destroyIdleGroupScript = `${groupLookup}
local group = groupOf(KEYS[1], ARGV[1])
if group == nil then
  return -1
end
if group['consumers'] > 0 or group['pending'] > 0 then
  return 0
end
if #redis.call('XRANGE', KEYS[1], '(' .. group['last-delivered-id'], '+', 'COUNT', 1) > 0 then
  return 2
end
redis.call('XGROUP', 'DESTROY', KEYS[1], ARGV[1])
return 1
`;

/**
 * Deletes a stream only while it has no groups and its last id is at least `ARGV[1]` ms old. A `0-0` last id is never old.
 * Stream ids carry Redis time, so the age is measured on the Redis clock from `TIME`, not on this process's clock.
 * `TIME` before a write is allowed, because scripts replicate their effects, the default since Redis 5.
 */
// Atomic, because a group or an entry can arrive between the XINFO that maintain() read and the delete.
export const deleteIdleStreamScript = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return -1
end
if #redis.call('XINFO', 'GROUPS', KEYS[1]) > 0 then
  return 0
end
local info = redis.call('XINFO', 'STREAM', KEYS[1])
local last = ''
for i = 1, #info, 2 do
  if info[i] == 'last-generated-id' then last = info[i + 1] end
end
local ms = tonumber(string.match(last, '^(%d+)-'))
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if ms == nil or ms == 0 or ms > now - tonumber(ARGV[1]) then
  return 0
end
redis.call('DEL', KEYS[1])
return 1
`;

/** `kept` when the group gained a consumer or a pending entry. `unread` when an entry waits after its last-delivered id. */
export async function destroyIdleGroup(
  commands: Redis,
  key: string,
  group: string,
): Promise<ScriptOutcome | 'unread'> {
  const reply = await commands.eval(destroyIdleGroupScript, 1, key, group);
  if (reply === 2) return 'unread';
  return verdict(reply, 'group destroy');
}

/** `kept` when the stream gained a group or a newer entry. */
export async function deleteIdleStream(
  commands: Redis,
  key: string,
  idleMs: number,
): Promise<ScriptOutcome> {
  const reply = await commands.eval(deleteIdleStreamScript, 1, key, idleMs);
  return verdict(reply, 'stream delete');
}

/** Lua that sets `now` to the Redis clock in milliseconds. */
export const redisNow = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
`;

/**
 * A delayed-set member: `<id>:<sensitive flag>:<group byte length>:<group>:<encoded payload>`.
 * The id is a random UUID, so two identical payloads do not merge into one member. A replacement with `retries` above 0 writes it as `<uuid>.<retries>`.
 * A retry names the group that returned it, so only that group handles the replacement. A delayed publish names no group.
 */
export function delayedMember(
  encoded: string,
  sensitive: boolean,
  group = '',
  retries = 0,
): { readonly id: string; readonly member: string } {
  const id = randomUUID();
  const flag = sensitive ? '1' : '0';
  const segment = retries > 0 ? `${id}.${retries}` : id;
  return {
    id,
    member: `${segment}:${flag}:${Buffer.byteLength(group)}:${group}:${encoded}`,
  };
}

/** Adds `ARGV[2]` to the delayed set `KEYS[1]`, due `ARGV[1]` ms from now on the Redis clock. */
export const addDelayedScript = `${redisNow}
redis.call('ZADD', KEYS[1], now + tonumber(ARGV[1]), ARGV[2])
return 1
`;

/** Adds a member to the delayed set, timed by Redis, so a publisher's clock cannot make it due early. */
export async function addDelayed(
  commands: Redis,
  delayedKey: string,
  entry: { readonly delayMs: number; readonly member: string },
): Promise<void> {
  const reply = await commands.eval(
    addDelayedScript,
    1,
    delayedKey,
    entry.delayMs,
    entry.member,
  );
  if (reply !== 1) {
    throw new Error('queue: the delayed add script replied unexpectedly');
  }
}

/**
 * Acks entry `ARGV[2]` of the stream `KEYS[1]` for group `ARGV[1]`, and adds its replacement `ARGV[4]` to the delayed set `KEYS[2]`, due `ARGV[3]` ms from now on the Redis clock.
 * It adds nothing and replies 0 when the entry was no longer pending, so a retry is never doubled.
 */
// Redis scripts do not roll back earlier writes on error. Store the replacement before XACK.
// NX keeps a replay after a lost reply from rescheduling or removing the first call's member.
export const retryLaterScript = `
${redisNow}
if redis.call('ZADD', KEYS[2], 'NX', now + tonumber(ARGV[3]), ARGV[4]) == 0 then
  return 0
end
local ack = redis.pcall('XACK', KEYS[1], ARGV[1], ARGV[2])
if ack ~= 1 then
  redis.call('ZREM', KEYS[2], ARGV[4])
end
return ack
`;

/** Resolves false when the entry was no longer pending and no replacement was added. */
export async function retryLater(
  commands: Redis,
  keys: { readonly stream: string; readonly delayed: string },
  entry: { readonly group: string; readonly id: string },
  replacement: { readonly delayMs: number; readonly member: string },
): Promise<boolean> {
  const reply = await commands.eval(
    retryLaterScript,
    2,
    keys.stream,
    keys.delayed,
    entry.group,
    entry.id,
    replacement.delayMs,
    replacement.member,
  );
  if (reply !== 0 && reply !== 1) {
    throw new Error('queue: the retry script replied unexpectedly');
  }
  return reply === 1;
}

function verdict(reply: unknown, script: string): ScriptOutcome {
  if (reply === 1) return 'removed';
  if (reply === 0) return 'kept';
  if (reply === -1) return 'gone';
  throw new Error(`queue: the ${script} script replied unexpectedly`);
}
