import { LifecycleError, type LogSink } from '@hexok/ioredis-lifecycle';
import type { Redis } from 'ioredis';
import {
  deleteIdleStream,
  destroyIdleGroup,
  releaseConsumer,
  type ScriptOutcome,
} from './scripts.js';

export interface RedisQueueMaintainOptions {
  /** Default true: the report lists what a real run would do, and nothing is written. Pass `false` to apply it. */
  readonly dryRun?: boolean;
  /**
   * Trims each stream in the run to this age. Unset, `maintain()` does not trim.
   * It comes from the call, because `maintain()` runs from one process across streams that other services publish with their own retention.
   */
  readonly retentionMs?: number;
  readonly idleConsumerMs?: number;
  readonly dropIdleGroups?: { readonly idleMs: number };
  readonly dropIdleStreams?: { readonly idleMs: number };
  readonly topics?: readonly string[];
}

export type RedisQueueStuckReason =
  | 'no-consumers'
  | 'pending-owned-by-idle-consumer';

export type RedisQueueMaintainSkipReason =
  | 'not-a-stream'
  | 'missing'
  | 'xinfo-failed'
  | 'never-delivered'
  | 'never-written'
  | 'unread-entries'
  | 'empty-topic';

export interface RedisQueueMaintainReport {
  readonly dryRun: boolean;
  readonly scanned: number;
  /** Topics that lost entries to the trim. A dry run lists topics whose first entry is old enough, and the trim may remove none of them. */
  readonly trimmed: readonly string[];
  readonly consumersRemoved: readonly {
    readonly topic: string;
    readonly group: string;
    readonly consumer: string;
    readonly idleMs: number;
  }[];
  readonly groupsDestroyed: readonly {
    readonly topic: string;
    readonly group: string;
  }[];
  readonly streamsDeleted: readonly {
    readonly topic: string;
    readonly length: number;
  }[];
  readonly stuck: readonly {
    readonly topic: string;
    readonly group: string;
    readonly pending: number;
    readonly reason: RedisQueueStuckReason;
  }[];
  /** `group` names the group for a reason that belongs to one: `never-delivered` and `unread-entries`. */
  readonly skipped: readonly {
    readonly key: string;
    readonly reason: RedisQueueMaintainSkipReason;
    readonly group?: string;
  }[];
}

/** Runs one command through the queue's lifecycle, so `stop()` can end it. */
export type MaintainRun = <T>(
  command: (commands: Redis) => Promise<T>,
) => Promise<T>;

interface MaintainInput {
  readonly run: MaintainRun;
  /** A key that is the prefix alone holds each topic's saved choice. A scan skips it. */
  readonly keyPrefix: string;
  /** Delayed sets are not streams. A scan skips them when `keyPrefix` also covers them. */
  readonly delayedPrefix: string;
  readonly options: RedisQueueMaintainOptions;
  readonly logger: LogSink;
}

interface ReportBuilder {
  dryRun: boolean;
  scanned: number;
  trimmed: string[];
  consumersRemoved: Array<RedisQueueMaintainReport['consumersRemoved'][number]>;
  groupsDestroyed: Array<RedisQueueMaintainReport['groupsDestroyed'][number]>;
  streamsDeleted: Array<RedisQueueMaintainReport['streamsDeleted'][number]>;
  stuck: Array<RedisQueueMaintainReport['stuck'][number]>;
  skipped: Array<RedisQueueMaintainReport['skipped'][number]>;
}

interface StreamInfo {
  length: number;
  lastGeneratedId: string;
  firstId: string | undefined;
}

interface GroupInfo {
  name: string;
  consumers: number;
  pending: number;
  lastDeliveredId: string;
}

interface ConsumerInfo {
  name: string;
  pending: number;
  idleMs: number;
}

const OWN_CONSUMER_PREFIX = 'hexok:';

/** Log fields for a failed command. */
const COMMANDS = { adapter: 'queue', connection: 'commands' } as const;

/** A lifecycle error means `stop()` interrupted `maintain()`. It ends the run instead of skipping one key. */
function throwIfStopped(error: unknown): void {
  if (LifecycleError.is(error)) throw error;
}

export async function maintainStreams(
  input: MaintainInput,
): Promise<RedisQueueMaintainReport> {
  const dryRun = input.options.dryRun !== false;
  const report: ReportBuilder = {
    dryRun,
    scanned: 0,
    trimmed: [],
    consumersRemoved: [],
    groupsDestroyed: [],
    streamsDeleted: [],
    stuck: [],
    skipped: [],
  };
  const now = Date.now();
  const keys = input.options.topics
    ? input.options.topics.map((topic) => `${input.keyPrefix}${topic}`)
    : (await scanKeys(input.run, input.keyPrefix)).filter(
        (key) =>
          key !== input.keyPrefix && !key.startsWith(input.delayedPrefix),
      );
  for (const key of keys) {
    await processKey(input, report, key, now);
  }
  return report;
}

async function scanKeys(run: MaintainRun, prefix: string): Promise<string[]> {
  const keys: string[] = [];
  const seen = new Set<string>();
  let cursor = '0';
  do {
    if (seen.has(cursor)) {
      throw new Error('queue: SCAN cursor repeated');
    }
    seen.add(cursor);
    const page = await run((commands) =>
      commands.scan(cursor, 'MATCH', `${escapeGlob(prefix)}*`, 'COUNT', 100),
    );
    const next = page[0];
    const found = page[1];
    if (typeof next !== 'string' || !Array.isArray(found)) {
      throw new Error('queue: SCAN returned an unexpected page');
    }
    cursor = String(next);
    for (const key of found) {
      if (typeof key === 'string' && key.startsWith(prefix)) keys.push(key);
    }
  } while (cursor !== '0');
  return keys;
}

function escapeGlob(value: string): string {
  return value.replace(/[\\*?[\]]/g, (char) => `\\${char}`);
}

async function processKey(
  input: MaintainInput,
  report: ReportBuilder,
  key: string,
  now: number,
): Promise<void> {
  report.scanned += 1;
  const topic = topicOf(input.keyPrefix, key);
  if (topic === undefined) {
    report.skipped.push({ key, reason: 'empty-topic' });
    return;
  }
  let rawStream: unknown;
  try {
    rawStream = await input.run((commands) => commands.xinfo('STREAM', key));
  } catch (error) {
    throwIfStopped(error);
    report.skipped.push({ key, reason: skipReason(error) });
    if (skipReason(error) === 'xinfo-failed') {
      input.logger.error(
        error instanceof Error ? error : new Error('queue: XINFO failed'),
        { ...COMMANDS, topic },
      );
    }
    return;
  }
  const stream = streamInfo(rawStream);
  if (!stream) {
    report.skipped.push({ key, reason: 'xinfo-failed' });
    return;
  }
  const retentionMs = input.options.retentionMs;
  if (retentionMs !== undefined) {
    if (report.dryRun) {
      const stale =
        stream.firstId !== undefined &&
        isOlderThan(stream.firstId, retentionMs, now);
      if (stale) report.trimmed.push(topic);
    } else {
      try {
        const minId = `${now - retentionMs}-0`;
        const removed = await input.run((commands) =>
          commands.xtrim(key, 'MINID', '~', minId),
        );
        // An approximate trim can remove nothing from a stream whose first entry is stale.
        if (removed > 0) report.trimmed.push(topic);
      } catch (error) {
        throwIfStopped(error);
        input.logger.error(
          error instanceof Error ? error : new Error('queue: XTRIM failed'),
          { ...COMMANDS, topic },
        );
      }
    }
  }

  let rawGroups: unknown;
  try {
    rawGroups = await input.run((commands) => commands.xinfo('GROUPS', key));
  } catch (error) {
    throwIfStopped(error);
    report.skipped.push({ key, reason: skipReason(error) });
    input.logger.error(
      error instanceof Error ? error : new Error('queue: XINFO GROUPS failed'),
      { ...COMMANDS, topic },
    );
    return;
  }
  const groups = groupList(rawGroups);
  if (groups === undefined) {
    report.skipped.push({ key, reason: 'xinfo-failed' });
    return;
  }
  let remainingGroups = groups.length;
  let blocked = false;
  for (const group of groups) {
    try {
      const destroyed = await processGroup(
        input,
        report,
        key,
        topic,
        group,
        now,
      );
      if (destroyed) remainingGroups -= 1;
    } catch (error) {
      throwIfStopped(error);
      blocked = true;
      report.skipped.push({ key, reason: 'xinfo-failed' });
      input.logger.error(
        error instanceof Error
          ? error
          : new Error('queue: XINFO CONSUMERS failed'),
        { ...COMMANDS, topic, group: group.name },
      );
    }
  }
  if (blocked || !input.options.dropIdleStreams) return;
  if (remainingGroups > 0) return;
  const idleMs = input.options.dropIdleStreams.idleMs;
  if (!isOlderThan(stream.lastGeneratedId, idleMs, now)) {
    if (streamIdTime(stream.lastGeneratedId) === undefined) {
      report.skipped.push({ key, reason: 'never-written' });
    }
    return;
  }
  if (!report.dryRun) {
    try {
      const deleted = await input.run((commands) =>
        deleteIdleStream(commands, key, idleMs),
      );
      // It gained a group or an entry after XINFO, or another run deleted it first.
      if (deleted !== 'removed') return;
    } catch (error) {
      throwIfStopped(error);
      input.logger.error(
        error instanceof Error ? error : new Error('queue: DEL failed'),
        { ...COMMANDS, topic },
      );
      return;
    }
  }
  report.streamsDeleted.push({ topic, length: stream.length });
}

/** Resolves `true` when the group no longer exists after this run. */
async function processGroup(
  input: MaintainInput,
  report: ReportBuilder,
  key: string,
  topic: string,
  group: GroupInfo,
  now: number,
): Promise<boolean> {
  let remaining = group.consumers;
  const idleConsumerMs = input.options.idleConsumerMs;
  if (idleConsumerMs !== undefined && group.consumers > 0) {
    const raw = await input.run((commands) =>
      commands.xinfo('CONSUMERS', key, group.name),
    );
    const consumers = consumerList(raw);
    if (consumers === undefined) {
      throw new Error('queue: XINFO CONSUMERS failed');
    }
    for (const consumer of consumers) {
      if (consumer.pending > 0 && consumer.idleMs >= idleConsumerMs) {
        report.stuck.push({
          topic,
          group: group.name,
          pending: consumer.pending,
          reason: 'pending-owned-by-idle-consumer',
        });
      }
      if (
        consumer.pending !== 0 ||
        consumer.idleMs < idleConsumerMs ||
        !consumer.name.startsWith(OWN_CONSUMER_PREFIX)
      ) {
        continue;
      }
      if (!report.dryRun) {
        let released: ScriptOutcome;
        try {
          released = await input.run((commands) =>
            releaseConsumer(commands, key, group.name, consumer.name),
          );
        } catch (error) {
          throwIfStopped(error);
          input.logger.error(
            error instanceof Error
              ? error
              : new Error('queue: consumer release failed'),
            { ...COMMANDS, topic, group: group.name },
          );
          continue;
        }
        // It took a pending entry after XINFO, so it stays and still counts as a consumer of the group.
        if (released === 'kept') continue;
        // Another run removed it first. It no longer counts, and this run does not report it.
        if (released === 'gone') {
          remaining -= 1;
          continue;
        }
      }
      report.consumersRemoved.push({
        topic,
        group: group.name,
        consumer: consumer.name,
        idleMs: consumer.idleMs,
      });
      remaining -= 1;
    }
  }
  if (group.pending > 0 && remaining <= 0) {
    report.stuck.push({
      topic,
      group: group.name,
      pending: group.pending,
      reason: 'no-consumers',
    });
  }
  const drop = input.options.dropIdleGroups;
  if (!drop || remaining > 0 || group.pending > 0) return false;
  if (!isOlderThan(group.lastDeliveredId, drop.idleMs, now)) {
    if (streamIdTime(group.lastDeliveredId) === undefined) {
      report.skipped.push({
        key,
        reason: 'never-delivered',
        group: group.name,
      });
    }
    return false;
  }
  // A group whose workers are down has no consumers and nothing pending, but its backlog is still unread.
  try {
    const unread = await input.run((commands) =>
      commands.xrange(key, `(${group.lastDeliveredId}`, '+', 'COUNT', 1),
    );
    if (unread.length > 0) {
      report.skipped.push({ key, reason: 'unread-entries', group: group.name });
      return false;
    }
  } catch (error) {
    throwIfStopped(error);
    input.logger.error(
      error instanceof Error ? error : new Error('queue: XRANGE failed'),
      { ...COMMANDS, topic, group: group.name },
    );
    return false;
  }
  if (!report.dryRun) {
    try {
      const destroyed = await input.run((commands) =>
        destroyIdleGroup(commands, key, group.name),
      );
      // It gained a consumer or a pending entry after XINFO, so it stays and still counts as a group of the stream.
      if (destroyed === 'kept') return false;
      // An entry arrived after the XRANGE above.
      if (destroyed === 'unread') {
        report.skipped.push({
          key,
          reason: 'unread-entries',
          group: group.name,
        });
        return false;
      }
      // Another run removed it first. It no longer counts, and this run does not report it.
      if (destroyed === 'gone') return true;
    } catch (error) {
      throwIfStopped(error);
      input.logger.error(
        error instanceof Error
          ? error
          : new Error('queue: XGROUP DESTROY failed'),
        { ...COMMANDS, topic, group: group.name },
      );
      return false;
    }
  }
  report.groupsDestroyed.push({ topic, group: group.name });
  return true;
}

function topicOf(prefix: string, key: string): string | undefined {
  if (!key.startsWith(prefix)) return undefined;
  const topic = key.slice(prefix.length);
  if (topic === '') return undefined;
  return topic;
}

function skipReason(error: unknown): RedisQueueMaintainSkipReason {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('WRONGTYPE')) return 'not-a-stream';
  if (message.includes('no such key')) return 'missing';
  return 'xinfo-failed';
}

function streamInfo(raw: unknown): StreamInfo | undefined {
  const fields = pairs(raw);
  if (!fields) return undefined;
  const length = asNumber(fields.length) ?? 0;
  const lastGeneratedId = asString(fields['last-generated-id']) ?? '0-0';
  const firstId = entryId(fields['first-entry']);
  return { length, lastGeneratedId, firstId };
}

function groupList(raw: unknown): GroupInfo[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const groups: GroupInfo[] = [];
  for (const item of raw) {
    const fields = pairs(item);
    if (!fields) return undefined;
    const name = asString(fields.name);
    if (name === undefined) return undefined;
    groups.push({
      name,
      consumers: asNumber(fields.consumers) ?? 0,
      pending: asNumber(fields.pending) ?? 0,
      lastDeliveredId: asString(fields['last-delivered-id']) ?? '0-0',
    });
  }
  return groups;
}

function consumerList(raw: unknown): ConsumerInfo[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const consumers: ConsumerInfo[] = [];
  for (const item of raw) {
    const fields = pairs(item);
    if (!fields) return undefined;
    const name = asString(fields.name);
    const idleMs = asNumber(fields.idle);
    if (name === undefined || idleMs === undefined) return undefined;
    consumers.push({
      name,
      pending: asNumber(fields.pending) ?? 0,
      idleMs,
    });
  }
  return consumers;
}

function pairs(raw: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (let i = 0; i < raw.length - 1; i += 2) {
    const key = raw[i];
    if (typeof key !== 'string') return undefined;
    out[key] = raw[i + 1];
  }
  return out;
}

function entryId(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return typeof value[0] === 'string' ? value[0] : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (
    typeof value === 'string' &&
    value !== '' &&
    Number.isFinite(Number(value))
  ) {
    return Number(value);
  }
  return undefined;
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

function streamIdTime(id: string): number | undefined {
  const head = id.split('-')[0] ?? '';
  if (head === '' || head === '0') return undefined;
  const ms = Number(head);
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return ms;
}

function isOlderThan(id: string, idleMs: number, now: number): boolean {
  const time = streamIdTime(id);
  if (time === undefined) return false;
  return time <= now - idleMs;
}
