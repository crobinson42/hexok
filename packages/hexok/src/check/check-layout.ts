import { basename } from 'node:path/posix';
import type { CheckedPackage } from './checked-package.js';
import type { CodePlace } from './code-place.js';
import type { Violation } from './violation.js';

const dataFolders = [
  'entities',
  'schemas',
  'value-objects',
  'constants',
  'events',
  'errors',
];
const behaviourFolders = ['ports', 'services', 'policies'];
const featureFolders = ['event-handlers', 'scheduled', ...behaviourFolders];

/** Each file is in a directory of the layout, and each feature is composed. */
export function checkLayout(pkg: CheckedPackage): Violation[] {
  const violations: Violation[] = [];
  const features = new Map<string, { directory: string; composed: boolean }>();
  for (const file of pkg.files.values()) {
    if (!file.sourcePath.includes('/')) continue;
    const problem =
      file.place === undefined
        ? 'This directory is not part of the layout'
        : misplaced(file.place);
    if (problem !== undefined) {
      violations.push({
        rule: 'layout',
        path: file.path,
        line: 1,
        subject: '',
        message: problem,
      });
    }
    const { feature, folders } = file.place ?? {};
    if (feature === undefined || folders === undefined) continue;
    const known = features.get(feature);
    const isCompose =
      folders.length === 0 && file.sourcePath.endsWith('/compose.ts');
    const hasEntry = ['api', 'event-handlers', 'scheduled'].includes(
      folders[0] ?? '',
    );
    if (!isCompose && !hasEntry) continue;
    features.set(feature, {
      directory:
        known?.directory ??
        file.path.slice(0, -[...folders, basename(file.path)].join('/').length),
      composed: known?.composed === true || isCompose,
    });
  }
  for (const [feature, { directory, composed }] of features) {
    if (composed) continue;
    violations.push({
      rule: 'missing-compose',
      path: `${directory}compose.ts`,
      line: 1,
      subject: feature,
      message: `The feature "${feature}" has no compose.ts`,
    });
  }
  return violations;
}

function misplaced({ area, folders }: CodePlace): string | undefined {
  const [first, second] = folders;
  if (area === 'data') {
    return first !== undefined && dataFolders.includes(first)
      ? undefined
      : `A file in data/ goes in one of ${dataFolders.join(', ')}`;
  }
  if (area === 'adapters') {
    return first === undefined
      ? 'An adapter goes in adapters/<technology>/'
      : undefined;
  }
  if (area === 'shared') {
    return first === undefined || behaviourFolders.includes(first)
      ? undefined
      : `A directory in shared/ is one of ${behaviourFolders.join(', ')}`;
  }
  if (area !== 'features' || first === undefined) return undefined;
  if (first === 'api') {
    return ['commands', 'queries', 'internal'].includes(second ?? '')
      ? undefined
      : 'A use case goes in api/commands/, api/queries/, or api/internal/';
  }
  return featureFolders.includes(first)
    ? undefined
    : `A directory in a feature is api or one of ${featureFolders.join(', ')}`;
}
