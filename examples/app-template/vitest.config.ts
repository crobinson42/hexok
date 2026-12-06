import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

type ImportTarget = { 'hexok-source': string };

const manifest: { imports: Record<string, ImportTarget> } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
);

/** Resolves each `#alias/*.js` import to its TypeScript source, as `hexok-source` does for tsc. */
const alias = Object.entries(manifest.imports).map(([key, target]) => ({
  find: new RegExp(`^${key.replace('/*.js', '/(.*)\\.js')}$`),
  replacement: fileURLToPath(
    new URL(target['hexok-source'].replace('*', '$1'), import.meta.url),
  ),
}));

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
  resolve: { alias },
});
