import { readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import {
  compareWithBaseline,
  createBaseline,
  formatBaseline,
  parseBaseline,
  shrinkBaseline,
} from './baseline.js';
import { checkPackages } from './check-packages.js';
import type { CheckedPackage } from './checked-package.js';
import { findPackageDirectories, readPackage } from './read-packages.js';
import type { TypeScriptApi } from './source-facts.js';
import type { Violation } from './violation.js';

export const BASELINE_FILE = 'hexok-baseline.json';

export const CHECK_USAGE =
  'Usage: npx hexok check [directory ...] [--baseline]\n' +
  '  Checks the project against node_modules/hexok/agent/hexok/architecture.md.\n' +
  '  Finds every package with a hexok layout under this directory, or checks only the directories given.\n' +
  `  --baseline   Record the current violations in ${BASELINE_FILE}, for a project that does not follow the layout yet.\n` +
  '               When the file exists, only remove the entries that are fixed.\n' +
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

  const ts = loadTypeScript(io.cwd);
  if (ts === undefined) {
    io.stderr.write(
      'hexok check reads code with the TypeScript 5 or 6 compiler API of the project. Install typescript.\n',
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
    { violations, packages, record, partial: wanted.length > 0 },
    io,
  );
}

async function report(
  {
    violations,
    packages,
    record,
    partial,
  }: {
    violations: readonly Violation[];
    packages: readonly CheckedPackage[];
    record: boolean;
    partial: boolean;
  },
  io: CheckIo,
): Promise<number> {
  const path = join(io.cwd, BASELINE_FILE);
  const text = await readIfPresent(path);
  if (text === undefined && record) {
    if (violations.length === 0) {
      io.stdout.write('No violations, so no baseline is needed.\n');
      return 0;
    }
    await writeFile(path, formatBaseline(createBaseline(violations)));
    io.stdout.write(
      `Recorded ${count(violations.length)} in ${BASELINE_FILE}.\n`,
    );
    return 0;
  }

  const baseline =
    text === undefined ? createBaseline([]) : parseBaseline(text);
  const comparison = compareWithBaseline(violations, baseline);
  const { added, fixed } = comparison;
  if (record && fixed.length > 0) {
    const next = shrinkBaseline(baseline, comparison);
    if (next.violations.length === 0) await rm(path);
    else await writeFile(path, formatBaseline(next));
    io.stdout.write(
      `Removed ${fixed.length} fixed from ${BASELINE_FILE}. ${next.violations.length} left.\n`,
    );
  }
  for (const { path: file, line, rule, message } of added) {
    io.stdout.write(`${file}:${line}  ${rule}  ${message}\n`);
  }
  if (added.length > 0) {
    io.stdout.write(
      `\n${count(added.length)}. The rules are in node_modules/hexok/agent/hexok/architecture.md.\n`,
    );
    return 1;
  }
  // A partial run does not see the other entries, so it cannot call them fixed.
  if (!record && !partial && fixed.length > 0) {
    io.stdout.write(
      `${fixed.length} in ${BASELINE_FILE} no longer happen. Run npx hexok check --baseline to remove them.\n`,
    );
    return 1;
  }
  const files = packages.reduce((sum, { files }) => sum + files.size, 0);
  const left = baseline.violations.length - (record ? fixed.length : 0);
  io.stdout.write(
    `ok: ${files} files in ${packages.map(({ directory }) => directory || '.').join(', ')}${left > 0 ? `, with ${left} known in ${BASELINE_FILE}` : ''}\n`,
  );
  return 0;
}

function count(violations: number): string {
  return `${violations} violation${violations === 1 ? '' : 's'}`;
}

/** The project's own compiler, so `hexok` depends on none. */
function loadTypeScript(cwd: string): TypeScriptApi | undefined {
  try {
    const loaded: unknown = createRequire(join(cwd, 'package.json'))(
      'typescript',
    );
    return isTypeScriptApi(loaded) ? loaded : undefined;
  } catch {
    return undefined;
  }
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
