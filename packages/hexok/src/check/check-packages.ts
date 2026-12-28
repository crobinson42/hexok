import { checkDeclarations } from './check-declarations.js';
import { checkImports } from './check-imports.js';
import { checkLayout } from './check-layout.js';
import { checkNames } from './check-names.js';
import type { CheckedPackage } from './checked-package.js';
import type { Violation } from './violation.js';

/** Every violation in the packages, in a stable order. */
export function checkPackages(
  packages: readonly CheckedPackage[],
): Violation[] {
  return packages
    .flatMap((pkg) => [
      ...checkLayout(pkg),
      ...checkNames(pkg),
      ...checkDeclarations(pkg),
      ...checkImports(pkg, packages),
    ])
    .sort(
      (a, b) =>
        a.path.localeCompare(b.path) ||
        a.line - b.line ||
        a.rule.localeCompare(b.rule) ||
        a.message.localeCompare(b.message),
    );
}
