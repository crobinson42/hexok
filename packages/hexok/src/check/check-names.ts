import type { CheckedFile, CheckedPackage } from './checked-package.js';
import type { Violation } from './violation.js';

const vagueNames = new Set([
  'util',
  'utils',
  'helper',
  'helpers',
  'common',
  'misc',
  'lib',
]);
const kebabCase = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Files and directories are kebab-case and say what they are for. */
export function checkNames(pkg: CheckedPackage): Violation[] {
  const violations = new Map<string, Violation>();
  for (const file of pkg.files.values()) {
    for (const { name, path } of namesIn(file)) {
      const message = vagueNames.has(name)
        ? `"${name}" does not say what is inside`
        : kebabCase.test(name)
          ? undefined
          : `"${name}" is not kebab-case`;
      // One report for a directory, whatever it holds.
      if (message !== undefined && !violations.has(path)) {
        violations.set(path, {
          rule: 'name',
          path,
          line: 1,
          subject: name,
          message,
        });
      }
    }
  }
  return [...violations.values()];
}

function namesIn(file: CheckedFile): { name: string; path: string }[] {
  const parts = file.sourcePath.split('/');
  const root = file.path.slice(0, -file.sourcePath.length);
  return parts.map((part, index) => ({
    // `save-post.integration.test.ts` is named `save-post`.
    name: index === parts.length - 1 ? (part.split('.')[0] ?? part) : part,
    path: root + parts.slice(0, index + 1).join('/'),
  }));
}
