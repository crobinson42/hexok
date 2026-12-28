import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { CheckedFile, CheckedPackage } from './checked-package.js';
import { codePlace, type PackageLayout } from './code-place.js';
import { readSourceFacts, type TypeScriptApi } from './source-facts.js';

/** How deep below the project root a package may be, such as `packages/domain`. */
const packageDepth = 3;
const skipped = new Set(['node_modules', 'dist', 'build', 'coverage']);

/** Every package under `root` that has a hexok layout, sorted by directory. */
export async function findPackageDirectories(root: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (directory: string, depth: number): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    const names = new Set(entries.map(({ name }) => name));
    if (names.has('package.json') && names.has('src')) {
      if ((await layoutOf(join(directory, 'src'))) !== undefined) {
        found.push(directory);
      }
    }
    if (depth === packageDepth) return;
    await Promise.all(
      entries
        .filter(
          (entry) =>
            entry.isDirectory() &&
            entry.name !== 'src' &&
            !entry.name.startsWith('.') &&
            !skipped.has(entry.name),
        )
        .map(({ name }) => visit(join(directory, name), depth + 1)),
    );
  };
  await visit(root, 0);
  return found.sort();
}

/** Reads and parses the TypeScript files of one package. */
export async function readPackage(
  ts: TypeScriptApi,
  root: string,
  directory: string,
): Promise<CheckedPackage | undefined> {
  const source = join(directory, 'src');
  const layout = await layoutOf(source);
  if (layout === undefined) return undefined;
  const manifest: unknown = JSON.parse(
    await readFile(join(directory, 'package.json'), 'utf8'),
  );
  const files = new Map<string, CheckedFile>();
  for (const sourcePath of await sourceFiles(source)) {
    const absolute = join(source, sourcePath);
    files.set(sourcePath, {
      path: forwardSlashes(relative(root, absolute)),
      sourcePath,
      isTest: /\.(test|spec)\.tsx?$/.test(sourcePath),
      place: codePlace(sourcePath, layout),
      facts: readSourceFacts(ts, absolute, await readFile(absolute, 'utf8')),
    });
  }
  return {
    name: nameOf(manifest) ?? directory,
    layout,
    directory: forwardSlashes(relative(root, directory)),
    files,
  };
}

async function layoutOf(source: string): Promise<PackageLayout | undefined> {
  const has = await directoriesIn(source);
  if (has.has('app') && has.has('domain')) return 'single';
  if (has.has('features') && has.has('data')) return 'domain';
  if (has.has('adapters') && has.has('composition')) return 'infra';
  return undefined;
}

async function directoriesIn(directory: string): Promise<Set<string>> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return new Set(
      entries.filter((entry) => entry.isDirectory()).map(({ name }) => name),
    );
  } catch {
    return new Set();
  }
}

async function sourceFiles(source: string): Promise<string[]> {
  const entries = await readdir(source, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter(({ name }) => /\.tsx?$/.test(name) && !name.endsWith('.d.ts'))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      forwardSlashes(relative(source, join(entry.parentPath, entry.name))),
    )
    .sort();
}

function nameOf(manifest: unknown): string | undefined {
  if (typeof manifest !== 'object' || manifest === null) return undefined;
  if (!('name' in manifest) || typeof manifest.name !== 'string') {
    return undefined;
  }
  return manifest.name;
}

function forwardSlashes(path: string): string {
  return path.split(sep).join('/');
}
