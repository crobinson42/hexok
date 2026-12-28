import { CheckFileError, parseJson } from './check-file.js';
import type { Rule, Violation } from './violation.js';

/**
 * Whether a project may make a rule a warning. A boundary rule always fails,
 * because one break lets the next file depend on it.
 */
const mayWarn: Record<Rule, boolean> = {
  layout: true,
  'missing-compose': true,
  name: true,
  'one-export': true,
  'service-class': true,
  placement: true,
  token: true,
  'relative-import': true,
  'function-port': true,
  'execute-method': false,
  'import-direction': false,
  'feature-import': false,
  'feature-cycle': false,
  'testing-import': false,
  library: false,
  env: false,
};

export type Exception = {
  readonly rule: Rule;
  /** Paths from the project root. `*` is one directory level and `**` is any. */
  readonly files: readonly string[];
  readonly reason: string;
};

export type CheckConfig = {
  readonly warn: ReadonlySet<Rule>;
  readonly exceptions: readonly Exception[];
};

export type Sorted = {
  readonly errors: readonly Violation[];
  readonly warnings: readonly Violation[];
  /** Exceptions that match no violation. */
  readonly unused: readonly Exception[];
};

export const defaultConfig: CheckConfig = { warn: new Set(), exceptions: [] };

/** Reads the project's settings. Throws `CheckFileError` for a wrong one, so a typo never turns a rule off. */
export function parseCheckConfig(text: string): CheckConfig {
  const value = record(parseJson(text), 'it');
  onlyKeys(value, ['warn', 'exceptions'], 'it');
  const warn = list(value.warn ?? [], 'warn').map((name) => {
    const rule = ruleNamed(name, 'warn');
    if (!mayWarn[rule]) {
      throw new CheckFileError(
        `${rule} always fails. Use an exception for the files that need one`,
      );
    }
    return rule;
  });
  const exceptions = list(value.exceptions ?? [], 'exceptions').map(
    (item, index) => {
      const at = `exceptions[${index}]`;
      const entry = record(item, at);
      onlyKeys(entry, ['rule', 'files', 'reason'], at);
      const files = list(entry.files, `${at}.files`).map((file) =>
        filled(file, `${at}.files`),
      );
      if (files.length === 0) {
        throw new CheckFileError(`${at}.files names no file`);
      }
      return {
        rule: ruleNamed(entry.rule, `${at}.rule`),
        files,
        reason: filled(entry.reason, `${at}.reason`),
      };
    },
  );
  return { warn: new Set(warn), exceptions };
}

export function applyCheckConfig(
  violations: readonly Violation[],
  { warn, exceptions }: CheckConfig,
): Sorted {
  const matchers = exceptions.map((exception) => ({
    exception,
    patterns: exception.files.map(globPattern),
    used: false,
  }));
  const errors: Violation[] = [];
  const warnings: Violation[] = [];
  for (const violation of violations) {
    const matching = matchers.filter(
      ({ exception, patterns }) =>
        exception.rule === violation.rule &&
        patterns.some((pattern) => pattern.test(violation.path)),
    );
    for (const matcher of matching) matcher.used = true;
    if (matching.length > 0) continue;
    (warn.has(violation.rule) ? warnings : errors).push(violation);
  }
  return {
    errors,
    warnings,
    unused: matchers
      .filter(({ used }) => !used)
      .map(({ exception }) => exception),
  };
}

function globPattern(glob: string): RegExp {
  const source = glob
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => {
      if (part === '**/') return '(?:.*/)?';
      if (part === '**') return '.*';
      if (part === '*') return '[^/]*';
      return part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`);
}

function ruleNamed(value: unknown, at: string): Rule {
  if (typeof value === 'string' && isRule(value)) return value;
  throw new CheckFileError(
    `${at} has no rule ${JSON.stringify(value)}. The rules are ${Object.keys(mayWarn).join(', ')}`,
  );
}

function isRule(name: string): name is Rule {
  return Object.hasOwn(mayWarn, name);
}

function record(value: unknown, at: string): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return { ...value };
  }
  throw new CheckFileError(`${at} is not an object`);
}

function list(value: unknown, at: string): readonly unknown[] {
  if (Array.isArray(value)) return value;
  throw new CheckFileError(`${at} is not a list`);
}

function filled(value: unknown, at: string): string {
  if (typeof value === 'string' && value.trim() !== '') return value;
  throw new CheckFileError(`${at} needs text`);
}

function onlyKeys(
  value: Record<string, unknown>,
  known: readonly string[],
  at: string,
): void {
  const unknown = Object.keys(value).find((key) => !known.includes(key));
  if (unknown !== undefined) {
    throw new CheckFileError(`${at} has an unknown key "${unknown}"`);
  }
}
