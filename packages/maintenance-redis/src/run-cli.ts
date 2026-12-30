import { parseArgs } from 'node:util';
import type { MaintenanceState } from '@hexok/maintenance';
import { RedisMaintenanceSwitch } from './redis-maintenance-switch.js';

const USAGE = `Usage: hexok-maintenance <on|off|status> [options]
  on                       Turn maintenance on. Run it again to change the notice.
  off                      Turn maintenance off.
  status                   Print the state.
Options:
  --message <text>         What callers are told. Only with on.
  --retry-after <seconds>  The Retry-After header. Only with on.
  --key <key>              The Redis key. Default hexok:maintenance.
  --help                   Print this text.
REDIS_URL is required.`;

export interface CliOutput {
  log(line: string): void;
  error(line: string): void;
}

/** Resolves the exit code: 0 when it worked, 1 when Redis could not be reached, and 2 for bad usage. */
export async function runCli(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  output: CliOutput,
): Promise<number> {
  let command: Command;
  try {
    command = parse(args, env);
  } catch (error) {
    output.error(`${messageOf(error)}\n\n${USAGE}`);
    return 2;
  }
  if (command.name === 'help') {
    output.log(USAGE);
    return 0;
  }
  const maintenanceSwitch = new RedisMaintenanceSwitch({
    redis: command.redis,
    ...(command.key === undefined ? {} : { key: command.key }),
    startTimeoutMs: 5000,
    // The command reports its own failure once. The adapter would log each reconnect as well.
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  try {
    await maintenanceSwitch.start();
    if (command.name === 'on') await maintenanceSwitch.turnOn(command.notice);
    if (command.name === 'off') await maintenanceSwitch.turnOff();
    output.log(describe(await maintenanceSwitch.read()));
    return 0;
  } catch (error) {
    output.error(`hexok-maintenance: ${messageOf(error)}`);
    return 1;
  } finally {
    await maintenanceSwitch.stop();
  }
}

type Command =
  | { readonly name: 'help' }
  | {
      readonly name: 'on' | 'off' | 'status';
      readonly redis: string;
      readonly key: string | undefined;
      readonly notice: { message?: string; retryAfterSeconds?: number };
    };

function parse(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Command {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      message: { type: 'string' },
      'retry-after': { type: 'string' },
      key: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) return { name: 'help' };
  const [name, ...rest] = positionals;
  if (
    (name !== 'on' && name !== 'off' && name !== 'status') ||
    rest.length > 0
  ) {
    throw new Error('Give one command: on, off, or status.');
  }
  const { message, 'retry-after': retryAfter, key } = values;
  if (name !== 'on' && (message !== undefined || retryAfter !== undefined)) {
    throw new Error('--message and --retry-after only go with on.');
  }
  if (retryAfter !== undefined && !/^[1-9]\d{0,8}$/.test(retryAfter)) {
    throw new Error('--retry-after must be a positive whole number.');
  }
  if (key === '') throw new Error('--key must not be empty.');
  const redis = env.REDIS_URL?.trim();
  if (!redis) throw new Error('REDIS_URL is required.');
  return {
    name,
    redis,
    key,
    notice: {
      ...(message === undefined ? {} : { message }),
      ...(retryAfter === undefined
        ? {}
        : { retryAfterSeconds: Number(retryAfter) }),
    },
  };
}

function describe(state: MaintenanceState): string {
  if (!state.active) return 'maintenance: off';
  const { message, retryAfterSeconds } = state.notice;
  return [
    'maintenance: on',
    ...(message === undefined ? [] : [`  message: ${message}`]),
    ...(retryAfterSeconds === undefined
      ? []
      : [`  retry after: ${retryAfterSeconds} s`]),
  ].join('\n');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
