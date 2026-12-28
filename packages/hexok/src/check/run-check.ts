import { readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import {
  type Baseline,
  compareWithBaseline,
  createBaseline,
  formatBaseline,
  parseBaseline,
  shrinkBaseline,
} from './baseline.js';
import {
  applyCheckConfig,
  type CheckConfig,
  defaultConfig,
  parseCheckConfig,
} from './check-config.js';
import { CheckFileError } from './check-file.js';
import { checkPackages } from './check-packages.js';
import type { CheckedPackage } from './checked-package.js';
import { findPackageDirectories, readPackage } from './read-packages.js';
import type { TypeScriptApi } from './source-facts.js';
import type { Violation } from './violation.js';

export const CONFIG_FILE = 'hexok-check.json';
export const BASELINE_FILE = 'hexok-check-baseline.json';

export const CHECK_USAGE =
  'Usage: npx hexok check [directory ...] [--baseline]\n' +
  '  Checks the project against node_modules/hexok/agent/hexok/architecture.md.\n' +
  '  Finds every package with a hexok layout under this directory, or checks only the directories given.\n' +
  `  --baseline   Record the current violations in ${BASELINE_FILE}, for a project that does not follow the layout yet.\n` +
  '               When the file exists, only remove the entries that are fixed.\n' +
  `  ${CONFIG_FILE} holds the project's settings: rules that only warn, and exceptions with a reason.\n` +
  '  Exits 0 when clean, 1 when there are violations, and 2 when it cannot check.\n';

export type CheckIo = {
  cwd: string;
  stdout: { write: (chunk: string) => void };
  stderr: { write: (chunk: string) => void };
};

export async function runCheck(argv: string[], io: CheckIo): Promise<number> {
  const directories: string[] = [];
  let record = false;
  for (const argument of argv) {
    if (argument === '--help' || argument === '-h') {
      io.stdout.write(CHECK_USAGE);
      return 0;
    }
    if (argument === '--baseline') record = true;
    else if (argument.startsWith('-')) {
      io.stderr.write(`Unknown argument: ${argument}\n${CHECK_USAGE}`);
      return 2;
    } else directories.push(resolve(io.cwd, argument));
  }
  if (record && directories.length > 0) {
    io.stderr.write(
      '--baseline covers the whole project. Pass no directory.\n',
    );
    return 2;
  }

  let config: CheckConfig;
  let baseline: Baseline | undefined;
  try {
    config =
      (await readParsed(io.cwd, CONFIG_FILE, parseCheckConfig)) ??
      defaultConfig;
    baseline = await readParsed(io.cwd, BASELINE_FILE, parseBaseline);
  } catch (error) {
    if (!(error instanceof CheckFileError)) throw error;
    io.stderr.write(`${error.message}.\n`);
    return 2;
  }

  const ts = loadTypeScript(io.cwd);
  if (ts === undefined) {
    io.stderr.write(
      'hexok check needs a TypeScript 5 or 6 API to read the code. With typescript 7, run npm i -D @typescript/typescript6. Without typescript, install it.\n',
    );
    return 2;
  }
  const packages: CheckedPackage[] = [];
  // Every package is read, because one package may import another.
  const all = await findPackageDirectories(io.cwd);
  for (const directory of new Set([...all, ...directories])) {
    const pkg = await readPackage(ts, io.cwd, directory);
    if (pkg !== undefined) packages.push(pkg);
    else {
      io.stderr.write(`${directory} has no hexok layout in src/.\n`);
      return 2;
    }
  }
  if (packages.length === 0) {
    io.stderr.write(
      'No package here has a hexok layout. See node_modules/hexok/agent/hexok/architecture.md.\n',
    );
    return 2;
  }

  const wanted = directories.map((directory) => join(directory, '/'));
  const violations = checkPackages(packages).filter(
    ({ path }) =>
      wanted.length === 0 ||
      wanted.some((directory) => join(io.cwd, path).startsWith(directory)),
  );
  return report(
    {
      violations,
      config,
      baseline,
      packages,
      record,
      partial: wanted.length > 0,
    },
    io,
  );
}

async function report(
  run: {
    violations: readonly Violation[];
    config: CheckConfig;
    /** `undefined` when the project has no baseline file. */
    baseline: Baseline | undefined;
    packages: readonly CheckedPackage[];
    record: boolean;
    partial: boolean;
  },
  io: CheckIo,
): Promise<number> {
  const { packages, record, partial } = run;
  const print = (line: string) => io.stdout.write(`${line}\n`);
  const { errors, warnings, unused } = applyCheckConfig(
    run.violations,
    run.config,
  );
  for (const warning of warnings) print(`${describe(warning)} (warning)`);

  const path = join(io.cwd, BASELINE_FILE);
  let baseline = run.baseline ?? createBaseline([]);
  if (record && run.baseline === undefined && errors.length > 0) {
    baseline = createBaseline(errors);
    await writeFile(path, formatBaseline(baseline));
    print(`Recorded ${count(errors.length, 'violation')} in ${BASELINE_FILE}.`);
  }
  const comparison = compareWithBaseline(errors, baseline);
  const { added, fixed } = comparison;
  if (record && fixed.length > 0) {
    baseline = shrinkBaseline(baseline, comparison);
    if (baseline.violations.length === 0) await rm(path);
    else await writeFile(path, formatBaseline(baseline));
    print(
      `Removed ${fixed.length} fixed from ${BASELINE_FILE}. ${baseline.violations.length} left.`,
    );
  }

  for (const violation of added) print(describe(violation));
  if (added.length > 0) {
    print(
      `\n${count(added.length, 'violation')}. The rules are in node_modules/hexok/agent/hexok/architecture.md.`,
    );
  }
  // A partial run does not see every file, so it cannot call an entry unused.
  const isStale = !record && !partial && fixed.length > 0;
  if (isStale) {
    print(
      `${fixed.length} in ${BASELINE_FILE} no longer fail. Run npx hexok check --baseline to remove them.`,
    );
  }
  const idle = partial ? [] : unused;
  for (const { rule, files } of idle) {
    print(
      `The ${rule} exception for ${files.join(', ')} in ${CONFIG_FILE} matches nothing. Remove it.`,
    );
  }
  if (added.length > 0 || isStale || idle.length > 0) return 1;

  const files = packages.reduce((sum, { files }) => sum + files.size, 0);
  const notes = [
    ...(warnings.length > 0 ? [count(warnings.length, 'warning')] : []),
    ...(baseline.violations.length > 0
      ? [`${baseline.violations.length} known in ${BASELINE_FILE}`]
      : []),
  ];
  print(
    `ok: ${files} files in ${packages.map(({ directory }) => directory || '.').join(', ')}${notes.length > 0 ? `, with ${notes.join(' and ')}` : ''}`,
  );
  return 0;
}

function describe({ path, line, rule, message }: Violation): string {
  return `${path}:${line}  ${rule}  ${message}`;
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? '' : 's'}`;
}

/**
 * The project's own compiler, so `hexok` depends on none. `typescript` 7 has no
 * JavaScript API to parse with. Microsoft publishes the version 6 one beside it.
 */
function loadTypeScript(cwd: string): TypeScriptApi | undefined {
  const require = createRequire(join(cwd, 'package.json'));
  for (const name of ['typescript', '@typescript/typescript6']) {
    try {
      const loaded: unknown = require(name);
      if (isTypeScriptApi(loaded)) return loaded;
    } catch {
      // Not installed. Try the next one.
    }
  }
  return undefined;
}

function isTypeScriptApi(value: unknown): value is TypeScriptApi {
  return (
    typeof value === 'object' &&
    value !== null &&
    'createSourceFile' in value &&
    typeof value.createSourceFile === 'function'
  );
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

async function readParsed<T>(
  cwd: string,
  file: string,
  parse: (text: string) => T,
): Promise<T | undefined> {
  const text = await readIfPresent(join(cwd, file));
  if (text === undefined) return undefined;
  try {
    return parse(text);
  } catch (error) {
    if (!(error instanceof CheckFileError)) throw error;
    throw new CheckFileError(`${file}: ${error.message}`);
  }
}
