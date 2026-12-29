import { CheckFileError, parseJson } from './check-file.js';
import type { Violation } from './violation.js';

/** A known violation, without its line and message, because both can change on their own. */
type Entry = Pick<Violation, 'rule' | 'path' | 'subject'>;

export type Baseline = {
  readonly version: 1;
  readonly violations: readonly Entry[];
};

export type Comparison = {
  /** Violations the baseline does not list. */
  readonly added: readonly Violation[];
  /** Entries that no longer happen. */
  readonly fixed: readonly Entry[];
};

export function parseBaseline(text: string): Baseline {
  const value = parseJson(text);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('version' in value) ||
    value.version !== 1 ||
    !('violations' in value) ||
    !Array.isArray(value.violations) ||
    !value.violations.every(isEntry)
  ) {
    throw new CheckFileError('it is not a baseline');
  }
  return { version: 1, violations: value.violations };
}

export function compareWithBaseline(
  violations: readonly Violation[],
  baseline: Baseline,
): Comparison {
  const known = new Map<string, Entry[]>();
  for (const entry of baseline.violations) {
    const entries = known.get(keyOf(entry)) ?? [];
    known.set(keyOf(entry), [...entries, entry]);
  }
  const added = violations.filter(
    (violation) => known.get(keyOf(violation))?.pop() === undefined,
  );
  return { added, fixed: [...known.values()].flat() };
}

/** The baseline without its fixed entries. It never gains one. */
export function shrinkBaseline(
  baseline: Baseline,
  { fixed }: Comparison,
): Baseline {
  const gone = new Set(fixed);
  return {
    version: 1,
    violations: baseline.violations.filter((entry) => !gone.has(entry)),
  };
}

export function createBaseline(violations: readonly Violation[]): Baseline {
  return {
    version: 1,
    violations: violations.map(({ rule, path, subject }) => ({
      rule,
      path,
      subject,
    })),
  };
}

export function formatBaseline(baseline: Baseline): string {
  return `${JSON.stringify(baseline, null, 2)}\n`;
}

function keyOf({ rule, path, subject }: Entry): string {
  // A cycle belongs to its features, not to the file that happens to come first.
  return JSON.stringify(
    rule === 'feature-cycle' ? [rule, subject] : [rule, path, subject],
  );
}

function isEntry(value: unknown): value is Entry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'rule' in value &&
    typeof value.rule === 'string' &&
    'path' in value &&
    typeof value.path === 'string' &&
    'subject' in value &&
    typeof value.subject === 'string'
  );
}
