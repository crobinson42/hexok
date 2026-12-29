import type { CheckedFile, CheckedPackage } from './checked-package.js';
import { resolveImport } from './checked-package.js';
import type { CodePlace } from './code-place.js';
import type { ClassFact } from './source-facts.js';
import type { Rule, Violation } from './violation.js';

type Report = (
  rule: Rule,
  line: number,
  subject: string,
  message: string,
) => void;

/** What each file declares: how much, of which kind, and with which token. */
export function checkDeclarations(pkg: CheckedPackage): Violation[] {
  const violations: Violation[] = [];
  for (const file of pkg.files.values()) {
    if (file.isTest || file.place === undefined) continue;
    const report: Report = (rule, line, subject, message) =>
      violations.push({ rule, path: file.path, line, subject, message });
    checkExports(file, report);
    for (const declared of file.facts.classes) {
      checkClassPlace(file, declared, report);
      checkToken(file, declared, report);
      if (declared.executeIsField && declared.factory !== undefined) {
        report(
          'execute-method',
          declared.line,
          declared.name,
          `${declared.name} must declare execute as a method`,
        );
      }
    }
    checkFunctions(pkg, file, report);
  }
  return violations;
}

function checkExports(file: CheckedFile, report: Report): void {
  const { area, folders } = file.place ?? {};
  if (area === 'testing') return;
  const [first, ...others] = file.facts.exports;
  if (first !== undefined && others.length > 0) {
    const names = [first, ...others].map(({ name }) => name);
    report(
      'one-export',
      others[0]?.line ?? 1,
      [...names].sort().join(' '),
      `Export one class or function per file, not ${names.join(', ')}`,
    );
  }
  if (!folders?.includes('services')) return;
  for (const { kind, name, line } of file.facts.exports) {
    if (kind === 'function') {
      report(
        'service-class',
        line,
        name,
        `${name} is a function. A service is a class`,
      );
    }
  }
}

const dataFolderOf: Record<string, string> = {
  Entity: 'entities',
  Schema: 'schemas',
  Event: 'events',
  EventCatalog: 'events',
  Errors: 'errors',
};

function checkClassPlace(
  file: CheckedFile,
  { name, factory, line }: ClassFact,
  report: Report,
): void {
  if (factory === undefined || file.place === undefined) return;
  const expected = expectedPlace(file.place, factory);
  if (expected === undefined) return;
  report(
    'placement',
    line,
    name,
    `${name} extends ${factory}, so it goes in ${expected}`,
  );
}

/** Where a class from this factory goes, or `undefined` when it is there. */
function expectedPlace(
  { area, folders }: CodePlace,
  factory: string,
): string | undefined {
  if (area === 'testing') return undefined;
  const inApplication = area === 'shared' || area === 'features';
  const dataFolder = dataFolderOf[factory];
  if (dataFolder !== undefined) {
    // An adapter may give its own stored records a schema or an entity.
    const isHere = area === 'data' && folders[0] === dataFolder;
    return isHere || !(inApplication || area === 'data')
      ? undefined
      : `data/${dataFolder}/`;
  }
  if (factory === 'Port') {
    return !(inApplication || area === 'data') || folders.includes('ports')
      ? undefined
      : 'ports/';
  }
  if (factory === 'Adapter') {
    return area === 'adapters' ? undefined : 'adapters/<technology>/';
  }
  // The use case families in `shared/` extend one another.
  if (area === 'shared') return undefined;
  if (factory.endsWith('EventHandler')) {
    return folders.includes('event-handlers') ? undefined : 'event-handlers/';
  }
  if (factory === 'ScheduledUseCase') {
    return folders.includes('scheduled') ? undefined : 'scheduled/';
  }
  const isInternal = folders[0] === 'api' && folders[1] === 'internal';
  if (factory === 'InternalUseCase') {
    return isInternal ? undefined : 'api/internal/';
  }
  if (factory.endsWith('UseCase')) {
    return folders.includes('api') && !isInternal
      ? undefined
      : 'api/commands/ or api/queries/';
  }
  return undefined;
}

function isEntryFactory(factory: string): boolean {
  return factory.endsWith('UseCase') || factory.endsWith('EventHandler');
}

const actionToken = /^([a-z][a-zA-Z0-9]*)\.[a-z][a-zA-Z0-9]*$/;

function checkToken(
  file: CheckedFile,
  { factory, token, line }: ClassFact,
  report: Report,
): void {
  const feature = file.place?.feature;
  if (feature === undefined || factory === undefined || token === undefined) {
    return;
  }
  if (!isEntryFactory(factory)) return;
  const expected = camelCase(feature);
  if (actionToken.exec(token)?.[1] !== expected) {
    report(
      'token',
      line,
      token,
      `The token "${token}" is not ${expected}.<action>`,
    );
  }
}

function camelCase(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_, letter: string) =>
    letter.toUpperCase(),
  );
}

/** Logic that needs a port is a method of a use case or a service. */
function checkFunctions(
  pkg: CheckedPackage,
  file: CheckedFile,
  report: Report,
): void {
  const { area, folders } = file.place ?? {};
  if (area !== 'shared' && area !== 'features') return;
  if (folders?.length === 0 && file.sourcePath.endsWith('/compose.ts')) return;
  const ports = new Set(
    file.facts.imports.flatMap(({ specifier, names, importedNames }) => {
      const target = resolveImport(pkg, file, specifier);
      if (target?.place.folders.includes('ports') !== true) return [];
      const callable = target.file?.facts.callableTypes;
      return names.filter((_, index) =>
        callable?.has(importedNames[index] ?? ''),
      );
    }),
  );
  if (ports.size === 0) return;
  for (const { name, line, parameterTypes } of file.facts.functions) {
    const taken = [...parameterTypes].filter((type) => ports.has(type));
    if (taken.length > 0) {
      report(
        'function-port',
        line,
        name,
        `${name} takes the port ${taken.join(', ')}. Make it a method of a use case or a service`,
      );
    }
  }
}
