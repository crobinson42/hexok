/** The directories both layouts share, from the innermost layer to the outermost. */
const layers = {
  data: 0,
  shared: 1,
  features: 2,
  adapters: 3,
  testing: 3,
  composition: 4,
  config: 4,
  edge: 4,
  admin: 4,
} as const;

export type Area = keyof typeof layers;

/** Where a file is, whichever of the two layouts the package uses. */
export type CodePlace = {
  readonly area: Area;
  /** Set when `area` is `features`. */
  readonly feature: string | undefined;
  /** The directories between the area, or the feature, and the file. */
  readonly folders: readonly string[];
};

/** The role directory that holds each area in a single-package project. */
const roleAreas: Record<string, readonly Area[]> = {
  domain: ['data'],
  app: ['shared', 'features'],
  infra: ['adapters', 'testing'],
  servers: ['composition', 'config', 'edge', 'admin'],
};

export type PackageLayout = 'single' | 'domain' | 'infra';

const flatAreas: Record<'domain' | 'infra', readonly Area[]> = {
  domain: ['data', 'shared', 'features', 'testing'],
  infra: ['adapters', 'composition', 'config', 'edge', 'admin'],
};

export function isArea(name: string | undefined): name is Area {
  return name !== undefined && Object.hasOwn(layers, name);
}

export function layerOf(area: Area): number {
  return layers[area];
}

/**
 * The place of a path from `src/`, or `undefined` when no directory of the
 * layout holds it.
 */
export function codePlace(
  path: string,
  layout: PackageLayout,
): CodePlace | undefined {
  const parts = path.split('/');
  const role = layout === 'single' ? parts.shift() : undefined;
  const areas =
    layout === 'single' ? (roleAreas[role ?? ''] ?? []) : flatAreas[layout];
  const area = parts.shift();
  if (!isArea(area) || !areas.includes(area)) return undefined;
  const folders = parts.slice(0, -1);
  const feature = area === 'features' ? folders.shift() : undefined;
  if (area === 'features' && feature === undefined) return undefined;
  return { area, feature, folders };
}
