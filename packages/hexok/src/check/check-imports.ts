import type { CheckedFile, CheckedPackage } from './checked-package.js';
import { type ImportTarget, resolveImport } from './checked-package.js';
import { layerOf } from './code-place.js';
import type { ImportFact } from './source-facts.js';
import { isTechnologyLibrary } from './technology-library.js';
import type { Rule, Violation } from './violation.js';

type Report = (
  rule: Rule,
  line: number,
  subject: string,
  message: string,
) => void;

/** Dependencies point inward, and one feature stays out of another. */
export function checkImports(
  pkg: CheckedPackage,
  packages: readonly CheckedPackage[],
): Violation[] {
  const violations: Violation[] = [];
  /** For each feature, the features it imports and where. */
  const links = new Map<string, Map<string, Violation>>();
  for (const file of pkg.files.values()) {
    const { place } = file;
    if (place === undefined) continue;
    const report: Report = (rule, line, subject, message) =>
      violations.push({ rule, path: file.path, line, subject, message });
    for (const found of file.facts.imports) {
      const target = resolveImport(pkg, file, found.specifier);
      checkRelative(file, found, target, report);
      if (file.isTest || place.area === 'testing') continue;
      if (target === undefined) checkLibrary(file, found, packages, report);
      else checkTarget(file, found, target, report);
      const other = target?.place.feature;
      if (
        place.feature !== undefined &&
        other !== undefined &&
        other !== place.feature
      ) {
        const from = links.get(place.feature) ?? new Map<string, Violation>();
        links.set(place.feature, from);
        if (!from.has(other)) {
          from.set(other, {
            rule: 'feature-cycle',
            path: file.path,
            line: found.line,
            subject: '',
            message: '',
          });
        }
      }
    }
    if (mayReadEnvironment(file)) continue;
    for (const line of file.facts.envReads) {
      report(
        'env',
        line,
        'process.env',
        'Only a process entry or config/ reads process.env',
      );
    }
  }
  return [...violations, ...featureCycles(links)];
}

function mayReadEnvironment({ isTest, place }: CheckedFile): boolean {
  return (
    isTest ||
    ['composition', 'config', 'admin', 'testing'].includes(place?.area ?? '')
  );
}

/** Relative imports stay inside one feature, or one other directory of the layout. */
function checkRelative(
  { place }: CheckedFile,
  { specifier, line }: ImportFact,
  target: ImportTarget | undefined,
  report: Report,
): void {
  if (!specifier.startsWith('.') || target === undefined) return;
  if (
    target.place.area !== place?.area ||
    target.place.feature !== place.feature
  ) {
    report(
      'relative-import',
      line,
      specifier,
      `Import ${specifier} through #${target.place.area}/`,
    );
  }
}

function checkTarget(
  { place }: CheckedFile,
  { specifier, line, typeOnly }: ImportFact,
  target: ImportTarget,
  report: Report,
): void {
  if (place === undefined) return;
  if (target.place.area === 'testing') {
    report('testing-import', line, specifier, `Only tests import ${specifier}`);
    return;
  }
  if (layerOf(target.place.area) > layerOf(place.area)) {
    report(
      'import-direction',
      line,
      specifier,
      `${place.area}/ may not import ${specifier}. Dependencies point inward`,
    );
    return;
  }
  if (place.feature === undefined || target.place.feature === place.feature) {
    return;
  }
  if (target.place.area !== 'features') return;
  if (typeOnly && isInternalUseCase(target.file)) return;
  report(
    'feature-import',
    line,
    specifier,
    `The feature "${place.feature}" may import only the type of an internal use case from "${target.place.feature}", not ${specifier}`,
  );
}

function isInternalUseCase(file: CheckedFile | undefined): boolean {
  return (
    file?.facts.classes.some(({ factory }) => factory === 'InternalUseCase') ===
    true
  );
}

function checkLibrary(
  { place }: CheckedFile,
  { specifier, line }: ImportFact,
  packages: readonly CheckedPackage[],
  report: Report,
): void {
  if (place === undefined) return;
  const owner = packages.find(
    ({ name }) => specifier === name || specifier.startsWith(`${name}/`),
  );
  if (owner !== undefined && specifier === `${owner.name}/testing`) {
    report('testing-import', line, specifier, `Only tests import ${specifier}`);
    return;
  }
  if (layerOf(place.area) > layerOf('features')) return;
  if (owner?.layout === 'infra') {
    report(
      'import-direction',
      line,
      specifier,
      `${place.area}/ may not import ${specifier}. Dependencies point inward`,
    );
  } else if (isTechnologyLibrary(specifier)) {
    report(
      'library',
      line,
      specifier,
      `${specifier} does I/O. Import it in an adapter, behind a port`,
    );
  }
}

function featureCycles(
  links: ReadonlyMap<string, ReadonlyMap<string, Violation>>,
): Violation[] {
  const cycles = new Map<string, Violation>();
  const finished = new Set<string>();
  const walk = (feature: string, trail: readonly string[]): void => {
    const start = trail.indexOf(feature);
    if (start >= 0) {
      const members = trail.slice(start);
      const key = [...members].sort().join(' ');
      const next = members[1] ?? feature;
      const at = links.get(feature)?.get(next);
      if (at !== undefined && !cycles.has(key)) {
        cycles.set(key, {
          ...at,
          subject: key,
          message: `Features import each other: ${[...members, feature].join(' -> ')}`,
        });
      }
      return;
    }
    if (finished.has(feature)) return;
    for (const next of links.get(feature)?.keys() ?? []) {
      walk(next, [...trail, feature]);
    }
    finished.add(feature);
  };
  for (const feature of [...links.keys()].sort()) walk(feature, []);
  return [...cycles.values()];
}
