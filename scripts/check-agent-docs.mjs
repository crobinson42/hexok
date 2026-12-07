// Consumer agent docs. The `hexok` package ships plain markdown at
// node_modules/hexok/agent/hexok.md (the entry file: how to use the docs, the
// catalog of every published package, the concept table), its references under
// agent/hexok/*.md, and one stub skill, skills/hexok/SKILL.md. Every other
// package's README is its docs page and is the file the catalog points at.
//
// This script checks, from the repository:
// - the stub is the only SKILL.md under packages/; its name, quoted
//   description (a colon in an unquoted YAML scalar makes the skills tool skip
//   the skill), opt-in package names, and body pointer are right
// - the entry file has no frontmatter, a byte ceiling, a catalog row for every
//   published package, and no row for a package that does not exist
// - every relative .md link and every node_modules/... path in the agent docs
//   resolves to a real file
// - no agent doc or README tells a reader to sync or load a skill
//
// `npm run check:pack` checks the tarballs.
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = join(root, 'packages');
const errors = [];

const HUB = 'hexok';
const ENTRY_REL = 'packages/hexok/agent/hexok.md';
const STUB_REL = 'hexok/skills/hexok/SKILL.md';
// The entry file is read on every hexok task. Past this it costs more than the
// skill description it replaced.
const ENTRY_MAX_BYTES = 9000;

const STALE = [
  /experimental_sync/,
  /npx skills update/,
  /\bload (?:the )?skill\b/i,
  /skills\/hexok\/references/,
];

// A description that contains `:` must be a quoted YAML scalar.
function unquoteYamlScalar(raw) {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed = JSON.parse(value);
      return typeof parsed === 'string' ? parsed : null;
    } catch {
      return null;
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  return null;
}

function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const block = match[1];
  const name = block.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const rawDescription = block.match(/^description:\s*(.+)$/m)?.[1]?.trim();
  const quoted = rawDescription ? unquoteYamlScalar(rawDescription) : null;
  return {
    name,
    description: quoted ?? rawDescription,
    needsQuotes: Boolean(
      rawDescription && quoted === null && /:/.test(rawDescription),
    ),
  };
}

async function walk(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, out);
    else out.push(path);
  }
  return out;
}

// Published packages: directory name -> package.json.
const published = new Map();
for (const entry of await readdir(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  let pkg;
  try {
    pkg = JSON.parse(
      await readFile(join(packagesDir, entry.name, 'package.json'), 'utf8'),
    );
  } catch {
    continue;
  }
  if (pkg.private) continue;
  published.set(entry.name, pkg);
}

const packageName = (dir) => (dir === HUB ? HUB : `@hexok/${dir}`);
const dirOf = (name) => (name === HUB ? HUB : name.replace(/^@hexok\//, ''));

for (const [dir, pkg] of published) {
  const files = pkg.files ?? [];
  if (!existsSync(join(packagesDir, dir, 'README.md'))) {
    errors.push(`${dir}: missing README.md (the catalog points at it)`);
  }
  if (dir === HUB) {
    for (const entry of ['agent', 'skills']) {
      if (!files.includes(entry))
        errors.push(`${dir}: package.json files must include "${entry}"`);
    }
  } else if (files.includes('skills') || files.includes('agent')) {
    errors.push(
      `${dir}: package.json files must not include "skills" or "agent" (only ${HUB} ships agent docs)`,
    );
  }
}

// Only the stub ships a SKILL.md.
for (const dir of published.keys()) {
  for (const path of await walk(join(packagesDir, dir))) {
    if (
      path.endsWith('/SKILL.md') &&
      relative(packagesDir, path) !== STUB_REL
    ) {
      errors.push(
        `packages/${relative(packagesDir, path)}: only packages/${STUB_REL} may ship`,
      );
    }
  }
}

// Opt-in packages the stub description must name. An adapter is named by its
// port ("queue" for queue-redis).
const requiredTokens = new Set();
for (const dir of published.keys()) {
  if (dir === HUB) continue;
  const port = [...published.keys()]
    .filter((other) => other !== dir && dir.startsWith(`${other}-`))
    .sort((a, b) => b.length - a.length)[0];
  requiredTokens.add(port ?? dir);
}

let stubBody;
try {
  stubBody = await readFile(join(packagesDir, STUB_REL), 'utf8');
} catch {
  errors.push(`missing packages/${STUB_REL}`);
}
if (stubBody !== undefined) {
  const frontmatter = parseFrontmatter(stubBody);
  if (!frontmatter) {
    errors.push(`${STUB_REL}: missing YAML frontmatter`);
  } else {
    if (frontmatter.name !== HUB)
      errors.push(`${STUB_REL}: name "${frontmatter.name}" !== "${HUB}"`);
    if (!frontmatter.description)
      errors.push(`${STUB_REL}: missing description`);
    if (frontmatter.needsQuotes) {
      errors.push(
        `${STUB_REL}: description contains ":" and must be a quoted YAML scalar`,
      );
    }
    const haystack = (frontmatter.description ?? '').toLowerCase();
    for (const token of [...requiredTokens].sort()) {
      if (!haystack.includes(token)) {
        errors.push(
          `${STUB_REL}: description must mention "${token}" (opt-in package)`,
        );
      }
    }
  }
  if (!stubBody.includes('node_modules/hexok/agent/hexok.md')) {
    errors.push(
      `${STUB_REL}: body must point at node_modules/hexok/agent/hexok.md`,
    );
  }
  if (stubBody.split('\n').length > 14) {
    errors.push(
      `${STUB_REL}: the stub stays a few lines; put content in the entry file`,
    );
  }
}

// Entry file.
let entry;
try {
  entry = await readFile(join(root, ENTRY_REL), 'utf8');
} catch {
  errors.push(`missing ${ENTRY_REL}`);
}
if (entry !== undefined) {
  const bytes = Buffer.byteLength(entry);
  if (bytes > ENTRY_MAX_BYTES) {
    errors.push(
      `${ENTRY_REL}: ${bytes} bytes exceeds the ${ENTRY_MAX_BYTES} byte ceiling (move detail into agent/hexok/*.md)`,
    );
  }
  const rows = entry.split('\n').filter((line) => /^\|/.test(line));
  for (const dir of published.keys()) {
    const cell = `\`${packageName(dir)}\``;
    if (!rows.some((row) => row.includes(cell))) {
      errors.push(`${ENTRY_REL}: catalog table must have a row naming ${cell}`);
    }
  }
  for (const row of rows) {
    for (const [, name] of row.matchAll(/`((?:@hexok\/)[\w-]+)`/g)) {
      if (!published.has(dirOf(name))) {
        errors.push(
          `${ENTRY_REL}: catalog names ${name}, which is not a published package`,
        );
      }
    }
  }
}

// Agent docs: no frontmatter, links resolve, no stale wording.
const NODE_MODULES_PATH =
  /node_modules\/(@hexok\/[\w-]+|hexok)\/([\w./-]*[\w-])/g;
const MD_LINK = /\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g;
const agentDocs = (await walk(join(packagesDir, HUB, 'agent'))).filter((path) =>
  path.endsWith('.md'),
);
const readmes = [...published.keys()]
  .map((dir) => join(packagesDir, dir, 'README.md'))
  .concat(join(root, 'README.md'));

for (const path of agentDocs.concat(readmes)) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    continue;
  }
  const rel = relative(root, path);
  if (agentDocs.includes(path)) {
    if (/^---\r?\n/.test(text))
      errors.push(`${rel}: agent docs must not have YAML frontmatter`);
    for (const [, target] of text.matchAll(MD_LINK)) {
      if (/^https?:/.test(target)) continue;
      if (!existsSync(resolve(dirname(path), target)))
        errors.push(`${rel}: link ${target} does not resolve`);
    }
    for (const [match, name, file] of text.matchAll(NODE_MODULES_PATH)) {
      const dir = dirOf(name);
      if (!published.has(dir)) {
        errors.push(`${rel}: ${match} names a package that is not published`);
      } else if (!existsSync(join(packagesDir, dir, file))) {
        errors.push(`${rel}: ${match} does not exist in packages/${dir}/`);
      }
    }
  }
  for (const pattern of STALE) {
    if (pattern.test(text))
      errors.push(`${rel}: stale wording matches ${pattern}`);
  }
}
if (
  agentDocs.length > 0 &&
  !(await readFile(join(root, ENTRY_REL), 'utf8').catch(() => '')).startsWith(
    '# hexok\n',
  )
) {
  errors.push(`${ENTRY_REL}: first line must be "# hexok"`);
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`ok: ${published.size} packages, ${agentDocs.length} agent docs`);
