// Tarball check. Run after `npm run build`. For every published package,
// `npm pack --dry-run` lists what npm would publish. Each tarball must carry
// its README and `dist`, and every `bin` target. Only `hexok` carries
// `agent/` and `skills/`: the entry file, its references, and the stub skill.
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = join(root, 'packages');
const errors = [];
let checked = 0;

for (const entry of await readdir(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = entry.name;
  let pkg;
  try {
    pkg = JSON.parse(
      await readFile(join(packagesDir, dir, 'package.json'), 'utf8'),
    );
  } catch {
    continue;
  }
  if (pkg.private) continue;
  checked += 1;

  const out = execFileSync(
    'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    {
      cwd: join(packagesDir, dir),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );
  const files = new Set(
    JSON.parse(out)[0].files.map((file) => `package/${file.path}`),
  );
  const has = (path) => files.has(`package/${path}`);
  const hasUnder = (prefix) =>
    [...files].some((file) => file.startsWith(`package/${prefix}`));

  if (!has('README.md')) errors.push(`${dir}: tarball missing README.md`);
  if (!hasUnder('dist/'))
    errors.push(`${dir}: tarball missing dist/ (run npm run build first)`);
  if (dir === 'hexok') {
    if (!has('agent/hexok.md'))
      errors.push('hexok: tarball missing agent/hexok.md');
    if (!hasUnder('agent/hexok/'))
      errors.push('hexok: tarball missing agent/hexok/ references');
    if (!has('skills/hexok/SKILL.md'))
      errors.push('hexok: tarball missing skills/hexok/SKILL.md');
  } else {
    if (hasUnder('agent/'))
      errors.push(`${dir}: tarball includes agent/ (only hexok ships it)`);
    if (hasUnder('skills/'))
      errors.push(
        `${dir}: tarball includes skills/ (only hexok ships the stub)`,
      );
  }
  const bins =
    typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin ?? {});
  for (const target of bins) {
    if (!has(target.replace(/^\.\//, '')))
      errors.push(`${dir}: tarball missing bin target ${target}`);
  }
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`ok: ${checked} tarballs`);
