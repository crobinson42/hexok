import { describe, expect, it } from 'vitest';
import { runCli } from './run-cli.js';

async function run(args: string[], env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, env, {
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('hexok-maintenance without Redis', () => {
  it('prints the usage for --help', async () => {
    const { code, out } = await run(['--help']);
    expect(code).toBe(0);
    expect(out).toContain('Usage: hexok-maintenance');
  });

  it.each([
    [[], 'Give one command'],
    [['up'], 'Give one command'],
    [['on', 'off'], 'Give one command'],
    [['off', '--message', 'x'], 'only go with on'],
    [['on', '--retry-after', '1.5'], 'positive whole number'],
    [['on', '--retry-after', '0'], 'positive whole number'],
    [['on', '--key', ''], 'must not be empty'],
    [['on', '--nope'], '--nope'],
    [['on'], 'REDIS_URL is required'],
  ])('exits 2 for %j', async (args, message) => {
    const { code, err } = await run(args);
    expect(code).toBe(2);
    expect(err).toContain(message);
  });
});
