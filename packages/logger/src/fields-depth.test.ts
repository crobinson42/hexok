import { describe, expect, it } from 'vitest';
import { normalizeFields } from './fields.js';
import { JsonLineLogger } from './json-line-logger.js';
import { MemoryLogger } from './memory-logger.js';
import { redactFields } from './redact.js';

/** An object `levels` plain objects deep below `fields`, with `leaf` in the deepest. */
function nested(levels: number, leaf: unknown): Record<string, unknown> {
  let value: Record<string, unknown> = { leaf };
  for (let level = 1; level < levels; level += 1) value = { next: value };
  return value;
}

/** The values from `fields.deep` down, to the first that is not an object. */
function descend(value: unknown): { levels: number; end: unknown } {
  let levels = 0;
  let current = value;
  while (typeof current === 'object' && current !== null) {
    current = (current as Record<string, unknown>).next;
    levels += 1;
  }
  return { levels, end: current };
}

const keepAll = { error: () => undefined };

describe('fields nested deeper than the cap', () => {
  it('writes a container 64 levels below the fields as [Truncated], and does not throw', () => {
    const fields = { deep: nested(10_000, 'x') };

    const lines: string[] = [];
    const original = console.log;
    console.log = (line: unknown) => {
      lines.push(String(line));
    };
    try {
      new JsonLineLogger().info('deep', fields);
    } finally {
      console.log = original;
    }
    expect(lines[0]).toContain('"[Truncated]"');
    expect(lines[0]?.length).toBeLessThan(5_000);

    const memory = new MemoryLogger();
    memory.info('deep', fields);
    // `fields.deep` is level 1, so 63 containers sit between it and the cap.
    const { levels, end } = descend(memory.records[0]?.fields.deep);
    expect(end).toBe('[Truncated]');
    expect(levels).toBe(63);

    const redacted = redactFields(fields, keepAll);
    expect(JSON.stringify(redacted)).toContain('"[Truncated]"');
    expect(normalizeFields(fields)).not.toBe(fields);
  });

  it('puts [Truncated] at level 64', () => {
    const out = normalizeFields({ deep: nested(100, 'x') }) as {
      deep: unknown;
    };
    let current: unknown = out.deep;
    for (let level = 1; level < 64; level += 1) {
      current = (current as { next: unknown }).next;
    }
    expect(current).toBe('[Truncated]');
  });

  it('puts [Truncated] in an array at the cap', () => {
    let value: unknown = ['x'];
    for (let level = 0; level < 200; level += 1) value = [value];
    const out = normalizeFields({ deep: value }) as { deep: unknown[] };
    let current: unknown = out.deep;
    let levels = 1;
    while (Array.isArray(current)) {
      current = current[0];
      levels += 1;
    }
    expect(current).toBe('[Truncated]');
    expect(levels).toBe(64);
  });

  it('returns a 63-deep object as the same object', () => {
    const fields = { deep: nested(63, 'x') };
    expect(normalizeFields(fields)).toBe(fields);
    expect(redactFields(fields, keepAll)).toBe(fields);
  });

  it('still reaches an Error at the last level that is walked', () => {
    const error = new Error('inside');
    const out = redactFields({ deep: nested(63, error) }, { error: () => 'w' });
    let current: unknown = (out as { deep: unknown }).deep;
    while ((current as { next?: unknown }).next !== undefined) {
      current = (current as { next: unknown }).next;
    }
    expect((current as { leaf: Error }).leaf.message).toBe('w');
  });
});
