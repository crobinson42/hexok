import type { Redis } from 'ioredis';
import { redisNow } from './scripts.js';

/**
 * How long a message waits for every group to finish it. A message still unfinished after that is removed, and the removal is logged.
 * `'forever'` never removes one.
 */
export type KeepUnfinishedFor =
  | { readonly days: number; readonly hours?: never }
  | { readonly hours: number; readonly days?: never }
  | 'forever';

const HOUR_MS = 3_600_000;

const CHOICES = "Pass { days: 7 }, { hours: 2 }, or 'forever'.";

/** Finished entries stay this long, so a group added later still sees recent history. */
const HISTORY_MS = 24 * HOUR_MS;

/** About how many finished entries stay at most. */
const HISTORY_COUNT = 10_000;

/** A consumer idle this long with nothing pending belongs to a process that is gone. */
const IDLE_CONSUMER_MS = HOUR_MS;

/** A promote run never fills a stream past this share of `maxLen`, so `MAXLEN ~` does not trim entries it just moved. */
const BACK_PRESSURE = 0.9;

/**
 * The choice as Redis stores it: `<milliseconds or forever>:<maxLen, or 0 for none>`.
 * Throws when `keep` is missing or is not one of the choices.
 */
export function encodeRetention(
  keep: KeepUnfinishedFor | undefined,
  maxLen: number | undefined,
): string {
  if (maxLen !== undefined && (!Number.isSafeInteger(maxLen) || maxLen < 1)) {
    throw new Error('queue: maxLen must be a positive integer');
  }
  return `${keepText(keep)}:${maxLen ?? 0}`;
}

function keepText(keep: KeepUnfinishedFor | undefined): string {
  if (keep === undefined || keep === null) {
    throw new Error(
      `queue: keepUnfinishedFor is required. It says how long a message waits for a group to finish it. ${CHOICES}`,
    );
  }
  if (keep === 'forever') return keep;
  const { days, hours } = keep;
  const ms =
    days !== undefined && hours === undefined
      ? days * 24 * HOUR_MS
      : hours !== undefined && days === undefined
        ? hours * HOUR_MS
        : Number.NaN;
  const whole = Math.ceil(ms);
  if (!Number.isSafeInteger(whole) || whole < 1) {
    throw new Error(`queue: keepUnfinishedFor is not valid. ${CHOICES}`);
  }
  return String(whole);
}

/** Lua that parses a topic's saved choice. `choiceOf` returns `<keep>:<maxLen>` and the publisher's start time, or nil. */
const savedRetention = `
local function choiceOf(saved)
  if type(saved) ~= 'string' then return nil end
  return string.match(saved, '^(.+):(%d+)$')
end
local function maxLenOf(choice)
  return tonumber(choice and string.match(choice, ':(%d+)$') or 0)
end
`;

/**
 * Cleans one topic: the stream `KEYS[1]`, its delayed set `KEYS[2]`, and its choice in the hash `KEYS[3]`, field `ARGV[1]`.
 *
 * 1. A publisher passes its choice in `ARGV[2]` and how long ago it started in `ARGV[3]`. The choice of the most recently started publisher is kept.
 *    With no saved choice the script removes nothing.
 * 2. It removes entries every group finished, keeping those newer than `ARGV[4]` ms and about the newest `ARGV[5]`.
 *    The count is estimated from the ids, because Redis cannot count a range without reading it. The estimate never passes the oldest unfinished entry.
 * 3. It removes unfinished entries older than the choice, and delayed entries that were due before that.
 * 4. With `ARGV[6]` zero or more, it removes this package's consumers that own nothing and were idle that long.
 *
 * It replies `{replaced choice, lost entries, lost delayed, waiting, at maxLen, slowest group, groups that lost entries}`.
 */
// Atomic, because a group can be created or an entry read between finding the oldest unfinished entry and the trim.
export const cleanTopicScript = `${redisNow}${savedRetention}
local stream, delayed = KEYS[1], KEYS[2]
local choice, savedAt = choiceOf(redis.call('HGET', KEYS[3], ARGV[1]))
local replaced = ''
if ARGV[2] ~= '' then
  local startedAt = now - tonumber(ARGV[3])
  if choice == nil or startedAt > tonumber(savedAt) then
    if choice ~= nil and choice ~= ARGV[2] then replaced = choice end
    choice = ARGV[2]
    redis.call('HSET', KEYS[3], ARGV[1], choice .. ':' .. string.format('%.0f', startedAt))
  end
end
if choice == nil then
  return {'', 0, 0, 0, 0, '', {}}
end
local maxLen = maxLenOf(choice)
local keepMs = tonumber(string.match(choice, '^(%d+):'))
local expiry = nil
if keepMs ~= nil and now > keepMs then expiry = now - keepMs end

local lostDelayed = 0
if expiry ~= nil then
  lostDelayed = redis.call('ZREMRANGEBYSCORE', delayed, '-inf', '(' .. string.format('%.0f', expiry))
end
if redis.call('EXISTS', stream) == 0 then
  return {replaced, 0, lostDelayed, 0, 0, '', {}}
end

local function parts(id)
  local ms, seq = string.match(id, '^(%d+)-(%d+)$')
  return tonumber(ms), tonumber(seq)
end
local function before(a, b)
  local aMs, aSeq = parts(a)
  local bMs, bSeq = parts(b)
  return aMs < bMs or (aMs == bMs and aSeq < bSeq)
end
local function edge(command, from, to)
  local rows = redis.call(command, stream, from, to, 'COUNT', 1)
  return rows[1] and rows[1][1]
end
-- '~' drops whole nodes and at most a bounded number of them. When no whole node is old enough, the exact trim touches less than one node.
local function trim(floor)
  local removed = redis.call('XTRIM', stream, 'MINID', '~', floor)
  if removed == 0 then removed = redis.call('XTRIM', stream, 'MINID', floor) end
  return removed
end

local groups = {}
for _, row in ipairs(redis.call('XINFO', 'GROUPS', stream)) do
  for i = 1, #row, 2 do
    if row[i] == 'name' then groups[#groups + 1] = {name = row[i + 1]} end
    if row[i] == 'last-delivered-id' then groups[#groups].last = row[i + 1] end
  end
end

-- The oldest entry some group has not finished. A stream with no group has finished nothing.
local oldest, slowest = nil, ''
local behind = {}
for _, group in ipairs(groups) do
  local pending = redis.call('XPENDING', stream, group.name)
  local from = '(' .. group.last
  if pending[1] > 0 then from = pending[2] end
  local id = edge('XRANGE', from, '+')
  if id then
    if oldest == nil or before(id, oldest) then
      oldest = id
      slowest = group.name
    end
    if expiry ~= nil and parts(id) < expiry then behind[#behind + 1] = group.name end
  end
end
if #groups == 0 then oldest = edge('XRANGE', '-', '+') end

local history = tonumber(ARGV[5])
if maxLen > 0 then history = math.min(history, math.floor(maxLen / 2)) end
for _ = 1, 10 do
  local first = edge('XRANGE', '-', '+')
  if not first then break end
  local firstMs = parts(first)
  local lastMs = parts(edge('XREVRANGE', '+', '-'))
  local finishedMs = lastMs
  if oldest ~= nil then finishedMs = parts(oldest) end
  local perEntry = math.max(1, lastMs - firstMs) / redis.call('XLEN', stream)
  local floorMs = math.max(0, now - tonumber(ARGV[4]), expiry or 0, finishedMs - math.ceil(history * perEntry))
  local floor = string.format('%.0f-0', floorMs)
  if oldest ~= nil and before(oldest, floor) then floor = oldest end
  if trim(floor) == 0 then break end
end

local lost = 0
if oldest ~= nil and expiry ~= nil and parts(oldest) < expiry then
  for _ = 1, 10 do
    local removed = trim(string.format('%.0f-0', expiry))
    if removed == 0 then break end
    lost = lost + removed
  end
end

local length = redis.call('XLEN', stream)
local first = edge('XRANGE', '-', '+')
local waiting = 0
if oldest ~= nil and first then
  waiting = length
  -- Finished entries are still in front, up to the history this script keeps.
  if before(first, oldest) then waiting = math.max(0, length - history) end
end
local capped = 0
if maxLen > 0 and length >= maxLen and waiting == length then capped = 1 end

local idleMs = tonumber(ARGV[6])
if idleMs >= 0 then
  for _, group in ipairs(groups) do
    for _, row in ipairs(redis.call('XINFO', 'CONSUMERS', stream, group.name)) do
      local consumer = {}
      for i = 1, #row, 2 do consumer[row[i]] = row[i + 1] end
      if consumer.pending == 0 and consumer.idle >= idleMs and string.sub(consumer.name, 1, 6) == 'hexok:' then
        redis.call('XGROUP', 'DELCONSUMER', stream, group.name, consumer.name)
      end
    end
  end
end
return {replaced, lost, lostDelayed, waiting, capped, slowest, behind}
`;

/** One topic's keys. `settings` is the hash that holds every topic's choice. */
export interface TopicKeys {
  readonly stream: string;
  readonly delayed: string;
  readonly settings: string;
}

export interface CleanTopicInput {
  readonly topic: string;
  /** Set by a process that published to the topic. */
  readonly publisher?:
    | { readonly retention: string; readonly startedMsAgo: number }
    | undefined;
  /** Whether this process subscribes to the topic. Only a subscriber removes idle consumers, so a publisher needs no right to. */
  readonly subscribed: boolean;
}

export interface CleanTopicReport {
  /** The choice of another publisher that this run replaced with a different one. */
  readonly replaced: string | undefined;
  /** Unfinished entries removed because the time limit passed. */
  readonly lost: number;
  /** Delayed entries removed because their due time passed the time limit. */
  readonly lostDelayed: number;
  /** At least how many entries wait for a group. Finished entries kept in front of them hide up to 10,000. */
  readonly waiting: number;
  /** The stream is at `maxLen` and its oldest entry is unfinished, so the next publish deletes unfinished entries. */
  readonly capped: boolean;
  /** The group with the oldest unfinished entry. Undefined when the topic has no group, or nothing is unfinished. */
  readonly slowest: string | undefined;
  /** The groups that had not finished the entries in `lost`. */
  readonly behind: readonly string[];
}

export async function cleanTopic(
  commands: Redis,
  keys: TopicKeys,
  input: CleanTopicInput,
  // Tests pass smaller limits.
  history: { readonly ms: number; readonly count: number } = {
    ms: HISTORY_MS,
    count: HISTORY_COUNT,
  },
  idleConsumerMs = IDLE_CONSUMER_MS,
): Promise<CleanTopicReport> {
  const reply: unknown = await commands.eval(
    cleanTopicScript,
    3,
    keys.stream,
    keys.delayed,
    keys.settings,
    input.topic,
    input.publisher?.retention ?? '',
    Math.max(0, Math.floor(input.publisher?.startedMsAgo ?? 0)),
    history.ms,
    history.count,
    input.subscribed ? idleConsumerMs : -1,
  );
  if (!Array.isArray(reply) || reply.length !== 7) {
    throw new Error('queue: the cleanup script replied unexpectedly');
  }
  const [replaced, lost, lostDelayed, waiting, capped, slowest, behind] = reply;
  return {
    replaced: replaced === '' ? undefined : String(replaced),
    lost: Number(lost),
    lostDelayed: Number(lostDelayed),
    waiting: Number(waiting),
    capped: capped === 1,
    slowest: slowest === '' ? undefined : String(slowest),
    behind: Array.isArray(behind) ? behind.map(String) : [],
  };
}

/**
 * For each pair of keys, a delayed set then its stream, moves the set's due members into the stream, oldest due first.
 * The last key is the hash of saved choices, and `ARGV[2]` onwards names each pair's topic in it. A topic whose publisher set `maxLen` has a back-pressure mark.
 * It replies one item per pair, in order: how many it moved, -1 when the stream was at its mark, or the error a key raised.
 * It moves at most `ARGV[1]` per pair, and never past the mark. Due is measured on the Redis clock.
 * A member that names a group gets a `group` field, which every other group acks without handling.
 * A member whose id ends in `.<retries>` above 0 gets a `retries` field.
 */
// Atomic, so two processes promoting at once move each member once.
// A key of the wrong type fails only its own pair, so one bad topic does not hold back the others.
export const promoteDueScript = `${redisNow}${savedRetention}
local function promote(delayed, stream, topic)
  local length = redis.pcall('XLEN', stream)
  if type(length) == 'table' then
    return length.err
  end
  local count = tonumber(ARGV[1])
  -- A user with the 3.x rules may not HGET. Delayed entries still move then, and the cleanup script reports the missing rule.
  local maxLen = maxLenOf((choiceOf(redis.pcall('HGET', KEYS[#KEYS], topic))))
  if maxLen > 0 then
    local room = math.floor(maxLen * ${BACK_PRESSURE}) - length
    if room <= 0 then
      return -1
    end
    count = math.min(room, count)
  end
  local due = redis.pcall('ZRANGEBYSCORE', delayed, '-inf', now, 'LIMIT', 0, count)
  if due.err then
    return due.err
  end
  for _, member in ipairs(due) do
    local first = string.find(member, ':', 1, true)
    local second = string.find(member, ':', first + 1, true)
    local third = string.find(member, ':', second + 1, true)
    local named = tonumber(string.sub(member, second + 1, third - 1))
    local fields = {'*', 'payload', string.sub(member, third + named + 2)}
    if string.sub(member, first + 1, second - 1) == '1' then
      table.insert(fields, 'sensitive')
      table.insert(fields, '1')
    end
    if named > 0 then
      table.insert(fields, 'group')
      table.insert(fields, string.sub(member, third + 1, third + named))
    end
    -- A replacement carries its retry count in the id segment, as <uuid>.<retries>. A count of 0 adds no field, so the entry matches one from 4.0.
    local retries = string.match(string.sub(member, 1, first - 1), '%.(%d+)$')
    if retries ~= nil and tonumber(retries) > 0 then
      table.insert(fields, 'retries')
      table.insert(fields, retries)
    end
    if maxLen > 0 then
      redis.call('XADD', stream, 'MAXLEN', '~', maxLen, unpack(fields))
    else
      redis.call('XADD', stream, unpack(fields))
    end
    redis.call('ZREM', delayed, member)
  end
  return #due
end
local replies = {}
for i = 1, #KEYS - 1, 2 do
  replies[#replies + 1] = promote(KEYS[i], KEYS[i + 1], ARGV[1 + (i + 1) / 2])
end
return replies
`;

/** One topic for {@link promoteDue}. */
export interface PromoteTopic {
  readonly topic: string;
  readonly delayed: string;
  readonly stream: string;
}

/**
 * Promotes every topic in one script. Resolves one item per topic, in order: how many entries moved,
 * -1 when the stream was at its back-pressure mark, or an error for that topic's keys.
 */
export async function promoteDue(
  commands: Redis,
  settings: string,
  topics: readonly PromoteTopic[],
  max: number,
): Promise<Array<number | Error>> {
  const reply: unknown = await commands.eval(
    promoteDueScript,
    topics.length * 2 + 1,
    ...topics.flatMap((topic) => [topic.delayed, topic.stream]),
    settings,
    max,
    ...topics.map((topic) => topic.topic),
  );
  if (!Array.isArray(reply) || reply.length !== topics.length) {
    throw new Error('queue: the promote script replied unexpectedly');
  }
  return reply.map((item: unknown) => {
    if (typeof item === 'number') return item;
    if (typeof item === 'string') return new Error(item);
    throw new Error('queue: the promote script replied unexpectedly');
  });
}
