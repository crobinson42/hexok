import type { CodePlace, PackageLayout } from './code-place.js';
import { type Area, codePlace, isArea } from './code-place.js';
import type { SourceFacts } from './source-facts.js';

export type CheckedFile = {
  /** From the directory the check ran in. */
  readonly path: string;
  /** From the package's `src/`. */
  readonly sourcePath: string;
  readonly isTest: boolean;
  /** `undefined` at the root of `src/` and outside the layout. */
  readonly place: CodePlace | undefined;
  readonly facts: SourceFacts;
};

export type CheckedPackage = {
  readonly name: string;
  readonly layout: PackageLayout;
  /** From the directory the check ran in. Empty for that directory itself. */
  readonly directory: string;
  /** Keyed by the path from `src/`. */
  readonly files: ReadonlyMap<string, CheckedFile>;
};

/** What an import inside a package points at. */
export type ImportTarget = {
  readonly place: CodePlace;
  /** `undefined` when no file matches, such as a generated one. */
  readonly file: CheckedFile | undefined;
};

/** Resolves a relative import or a `#data/…` alias. `undefined` for a library. */
export function resolveImport(
  pkg: CheckedPackage,
  from: CheckedFile,
  specifier: string,
): ImportTarget | undefined {
  const path = specifier.startsWith('.')
    ? joinPath(from.sourcePath, specifier)
    : aliasPath(pkg.layout, specifier);
  if (path === undefined) return undefined;
  const place = codePlace(path, pkg.layout);
  if (place === undefined) return undefined;
  return { place, file: fileAt(pkg, path) };
}

const roleOf: Record<Area, string> = {
  data: 'domain',
  shared: 'app',
  features: 'app',
  adapters: 'infra',
  testing: 'infra',
  composition: 'servers',
  config: 'servers',
  edge: 'servers',
  admin: 'servers',
};

function aliasPath(
  layout: PackageLayout,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith('#')) return undefined;
  const path = specifier.slice(1);
  const area = path.split('/')[0];
  if (!isArea(area)) return undefined;
  return layout === 'single' ? `${roleOf[area]}/${path}` : path;
}

function joinPath(from: string, specifier: string): string | undefined {
  const parts = from.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '.' || part === '') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return undefined;
  }
  return parts.join('/');
}

function fileAt(pkg: CheckedPackage, path: string): CheckedFile | undefined {
  const base = path.replace(/\.[jt]sx?$/, '');
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${path}.ts`,
  ]) {
    const file = pkg.files.get(candidate);
    if (file !== undefined) return file;
  }
  return undefined;
}
