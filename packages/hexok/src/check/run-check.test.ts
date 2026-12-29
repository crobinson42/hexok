import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BASELINE_FILE, CONFIG_FILE, runCheck } from './run-check.js';

const typescript = dirname(
  createRequire(import.meta.url).resolve('typescript/package.json'),
);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

async function project(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'hexok-check-'));
  roots.push(root);
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) await write(path, text);
  if (files['node_modules/typescript/index.js'] === undefined) {
    await mkdir(join(root, 'node_modules'), { recursive: true });
    await symlink(typescript, join(root, 'node_modules/typescript'));
  }
  const check = async (...argv: string[]) => {
    let stdout = '';
    let stderr = '';
    const code = await runCheck(argv, {
      cwd: root,
      stdout: {
        write: (chunk) => {
          stdout += chunk;
        },
      },
      stderr: {
        write: (chunk) => {
          stderr += chunk;
        },
      },
    });
    return { code, stdout, stderr };
  };
  return { root, write, check };
}

const feature = 'src/app/features/posts';

/** A clean single-package project. Each test adds what it is about. */
const single = {
  'package.json': '{"name":"blog"}',
  'src/index.ts': 'export function a() {}\nexport function b() {}',
  'src/domain/data/entities/post.ts':
    "export class Post extends Entity('Post', schema) {}",
  'src/domain/data/events/post-published.ts':
    "export class PostPublished extends Event('posts.published', { schema }) {}",
  'src/app/shared/authenticated-use-case.ts':
    'export const AuthenticatedUseCase = UseCase.context<Ctx>().guard(signedIn);',
  'src/app/shared/ports/post-repository.ts':
    "export abstract class PostRepository extends Port('PostRepository') {}\nexport type PostPage = { total: number };",
  [`${feature}/api/commands/publish-post.ts`]: `
    import type { Post } from '#data/entities/post.js';
    import type { PostRepository } from '#shared/ports/post-repository.js';
    import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
    export class PublishPost extends AuthenticatedUseCase('posts.publish') {
      async execute() {}
    }`,
  [`${feature}/compose.ts`]: `
    import type { PostRepository } from '#shared/ports/post-repository.js';
    import { PublishPost } from './api/commands/publish-post.js';
    export function composePosts(posts: PostRepository) {}`,
  'src/infra/adapters/mongo/mongo-post-repository.ts': `
    import { MongoClient } from 'mongodb';
    import { PostRepository } from '#shared/ports/post-repository.js';
    export class MongoPostRepository extends Adapter(PostRepository) {}`,
  'src/servers/composition/http.ts': 'const env = process.env;',
};

/** The rule and path of each reported line. */
function found(stdout: string): string[] {
  return stdout
    .split('\n')
    .flatMap((line) => /^(\S+):\d+ {2}(\S+) {2}/.exec(line)?.slice(1, 3) ?? [])
    .reduce<string[]>((lines, part, index) => {
      if (index % 2 === 0) lines.push(part);
      else lines.push(`${part} ${lines.pop()}`);
      return lines;
    }, []);
}

describe('hexok check', () => {
  it('passes a project that follows the layout', async () => {
    const { check } = await project(single);

    expect(await check()).toEqual({
      code: 0,
      stdout: 'ok: 9 files in .\n',
      stderr: '',
    });
  });

  it('prints the place, the rule, and where the rules are', async () => {
    const { check } = await project({
      ...single,
      'src/domain/data/entities/author.ts':
        "\nimport { MongoClient } from 'mongodb';",
    });

    const { code, stdout } = await check();

    expect(code).toBe(1);
    expect(stdout).toBe(
      'src/domain/data/entities/author.ts:2  library  mongodb does I/O. Import it in an adapter, behind a port\n' +
        '\n1 violation. The rules are in node_modules/hexok/agent/hexok/architecture.md.\n',
    );
  });

  const internal = (name: string, token: string, imports = '') =>
    `${imports}\nexport class ${name} extends InternalUseCase('${token}') { async execute() {} }`;

  it.each<[string, Record<string, string>, string[]]>([
    [
      'a directory outside the layout',
      { 'src/controllers/posts.ts': '' },
      ['layout src/controllers/posts.ts'],
    ],
    [
      'an unknown directory in data, shared, and a feature',
      {
        'src/domain/data/models/post.ts': '',
        'src/app/shared/hooks/log.ts': '',
        [`${feature}/api/publish.ts`]: '',
        [`${feature}/jobs/publish.ts`]: '',
        'src/infra/adapters/clock.ts': '',
      },
      [
        `layout ${feature}/api/publish.ts`,
        `layout ${feature}/jobs/publish.ts`,
        'layout src/app/shared/hooks/log.ts',
        'layout src/domain/data/models/post.ts',
        'layout src/infra/adapters/clock.ts',
      ],
    ],
    [
      'a feature without compose.ts',
      { 'src/app/features/tags/scheduled/prune-tags.ts': '' },
      ['missing-compose src/app/features/tags/compose.ts'],
    ],
    [
      'vague names and names that are not kebab-case, once per directory',
      {
        'src/infra/adapters/utils/a.ts': '',
        'src/infra/adapters/utils/b.ts': '',
        'src/app/shared/postTitle.ts': '',
      },
      ['name src/app/shared/postTitle.ts', 'name src/infra/adapters/utils'],
    ],
    [
      'two exported declarations, and not overloads or types',
      {
        'src/app/shared/title.ts':
          'export function a() {}\nexport const b = () => {};',
        'src/app/shared/slug.ts':
          'export type S = string;\nexport function slug(a: string): S;\nexport function slug(a: number): S;\nexport function slug(a: unknown): S {}',
      },
      ['one-export src/app/shared/title.ts'],
    ],
    [
      'a function in services/',
      { 'src/app/shared/services/load.ts': 'export function load() {}' },
      ['service-class src/app/shared/services/load.ts'],
    ],
    [
      'a primitive in the wrong directory',
      {
        [`${feature}/tag.ts`]: "export class Tag extends Entity('Tag', s) {}",
        [`${feature}/services/tag-saved.ts`]:
          "export class TagSaved extends Event('tags.saved', s) {}",
        [`${feature}/api/queries/on-saved.ts`]:
          "export class OnSaved extends EventHandler('posts.onSaved', o) {}",
        [`${feature}/api/commands/recount.ts`]: internal(
          'Recount',
          'posts.recount',
        ),
        [`${feature}/api/internal/recount.ts`]: internal(
          'Recount',
          'posts.recount',
        ),
        [`${feature}/api/internal/rename.ts`]:
          "export class Rename extends PublicUseCase('posts.rename') {}",
        // An adapter's own stored record is not domain data.
        'src/infra/adapters/mongo/lease.ts':
          "export class Lease extends Entity('Lease', s) {}",
      },
      [
        `placement ${feature}/api/commands/recount.ts`,
        `placement ${feature}/api/internal/rename.ts`,
        `placement ${feature}/api/queries/on-saved.ts`,
        `placement ${feature}/services/tag-saved.ts`,
        `placement ${feature}/tag.ts`,
      ],
    ],
    [
      'a token that does not start with the feature or is not camelCase',
      {
        [`${feature}/api/internal/a.ts`]: internal('A', 'post.a'),
        [`${feature}/api/internal/b.ts`]: internal('B', 'posts.do-b'),
        [`${feature}/api/internal/c.ts`]: internal('C', 'posts.c.d'),
      },
      [
        `token ${feature}/api/internal/a.ts`,
        `token ${feature}/api/internal/b.ts`,
        `token ${feature}/api/internal/c.ts`,
      ],
    ],
    [
      'execute as a class field',
      {
        [`${feature}/api/internal/a.ts`]:
          "export class A extends InternalUseCase('posts.a') { execute = async () => {}; }",
      },
      [`execute-method ${feature}/api/internal/a.ts`],
    ],
    [
      'an import that points outward',
      {
        'src/domain/data/entities/tag.ts':
          "import type { X } from '#shared/x.js';",
        [`${feature}/a.ts`]: "export * from '#adapters/mongo/client.js';",
        [`${feature}/b.ts`]: "const x = await import('#config/env.js');",
        [`${feature}/c.ts`]: "type X = import('#edge/x.js').X;",
      },
      [
        `import-direction ${feature}/a.ts`,
        `import-direction ${feature}/b.ts`,
        `import-direction ${feature}/c.ts`,
        'import-direction src/domain/data/entities/tag.ts',
      ],
    ],
    [
      'a relative import that leaves its feature or directory',
      {
        [`${feature}/a.ts`]:
          "import type { Post } from '../../../domain/data/entities/post.js';",
        'src/servers/edge/a.ts': "import { env } from '../config/env.js';",
      },
      [
        `relative-import ${feature}/a.ts`,
        'relative-import src/servers/edge/a.ts',
      ],
    ],
    [
      'a technology library in the application, and not a capability or a test',
      {
        [`${feature}/a.ts`]: "import { RedisQueue } from '@hexok/queue-redis';",
        [`${feature}/b.ts`]: "import { readFile } from 'node:fs/promises';",
        [`${feature}/c.ts`]:
          "import type { Logger } from '@hexok/logger';\nimport { randomUUID } from 'node:crypto';",
        [`${feature}/d.test.ts`]: "import { readFile } from 'node:fs';",
      },
      [`library ${feature}/a.ts`, `library ${feature}/b.ts`],
    ],
    [
      'production code that imports testing/',
      {
        'src/servers/edge/a.ts': "import { fake } from '#testing/fake.js';",
        'src/servers/edge/a.test.ts':
          "import { fake } from '#testing/fake.js';",
      },
      ['testing-import src/servers/edge/a.ts'],
    ],
    [
      'process.env outside a process entry and config/',
      {
        'src/infra/adapters/mongo/a.ts': 'const url = process.env.URL;',
        'src/servers/edge/b.ts': 'const { env } = process;',
        'src/servers/config/c.ts': "const url = process['env'].URL;",
      },
      ['env src/infra/adapters/mongo/a.ts', 'env src/servers/edge/b.ts'],
    ],
    [
      'a free function that takes a port, and not one that takes a record',
      {
        [`${feature}/a.ts`]:
          "import type { PostRepository as Posts } from '#shared/ports/post-repository.js';\ntype Deps = { posts: Pick<Posts, 'get'> };\nasync function load(deps: Deps) {}",
        [`${feature}/b.ts`]:
          "import type { PostPage } from '#shared/ports/post-repository.js';\nexport function isLast(page: PostPage) {}",
      },
      [`function-port ${feature}/a.ts`],
    ],
    [
      'another feature, except the type of an internal use case',
      {
        'src/app/features/tags/compose.ts': '',
        'src/app/features/tags/api/internal/add-tag.ts': internal(
          'AddTag',
          'tags.add',
        ),
        'src/app/features/tags/tag-title.ts': '',
        [`${feature}/a.ts`]:
          "import type { AddTag } from '#features/tags/api/internal/add-tag.js';",
        [`${feature}/b.ts`]:
          "import { AddTag } from '#features/tags/api/internal/add-tag.js';",
        [`${feature}/c.ts`]:
          "import type { T } from '#features/tags/tag-title.js';",
      },
      [`feature-import ${feature}/b.ts`, `feature-import ${feature}/c.ts`],
    ],
    [
      'features that import each other',
      {
        'src/app/features/tags/compose.ts': '',
        'src/app/features/tags/api/internal/add-tag.ts': internal(
          'AddTag',
          'tags.add',
          "import type { Count } from '#features/posts/api/internal/count.js';",
        ),
        [`${feature}/api/internal/count.ts`]: internal(
          'Count',
          'posts.count',
          "import type { AddTag } from '#features/tags/api/internal/add-tag.js';",
        ),
      },
      [`feature-cycle ${feature}/api/internal/count.ts`],
    ],
  ])('reports %s', async (_, files, expected) => {
    const { check } = await project({ ...single, ...files });

    const { stdout } = await check();

    expect(found(stdout)).toEqual(expected);
  });

  it('checks a domain package and an infra package together', async () => {
    const { check } = await project({
      'package.json': '{"workspaces":["packages/*"]}',
      'packages/domain/package.json': '{"name":"@blog/domain"}',
      'packages/domain/src/data/entities/post.ts':
        "import { x } from '@blog/infra';",
      'packages/domain/src/features/posts/compose.ts': '',
      'packages/infra/package.json': '{"name":"@blog/infra"}',
      'packages/infra/src/adapters/mongo/posts.ts':
        "import { Post } from '@blog/domain';\nimport { fake } from '@blog/domain/testing';",
      'packages/infra/src/composition/runtime.ts':
        "import { Posts } from '../adapters/mongo/posts.ts';",
    });

    const { stdout } = await check();

    expect(found(stdout)).toEqual([
      'import-direction packages/domain/src/data/entities/post.ts',
      'testing-import packages/infra/src/adapters/mongo/posts.ts',
      'relative-import packages/infra/src/composition/runtime.ts',
    ]);
    expect(found((await check('packages/domain')).stdout)).toEqual([
      'import-direction packages/domain/src/data/entities/post.ts',
    ]);
  });

  it('reads the code with @typescript/typescript6 beside typescript 7', async () => {
    const { check } = await project({
      ...single,
      'node_modules/typescript/index.js': 'module.exports = {};',
      'node_modules/@typescript/typescript6/index.js': `module.exports = require(${JSON.stringify(typescript)});`,
    });

    expect((await check()).code).toBe(0);
  });

  it('refuses what it cannot check', async () => {
    const empty = await project({ 'package.json': '{}', 'src/a.ts': '' });
    // A compiler package without the JavaScript API.
    const bare = await project({
      ...single,
      'node_modules/typescript/index.js': 'module.exports = {};',
    });

    expect(await empty.check()).toMatchObject({
      code: 2,
      stderr: expect.stringContaining('No package here has a hexok layout'),
    });
    expect(await empty.check('src')).toMatchObject({ code: 2 });
    expect(await empty.check('--fix')).toMatchObject({
      code: 2,
      stderr: expect.stringContaining('Unknown argument: --fix'),
    });
    expect(await bare.check()).toMatchObject({
      code: 2,
      stderr: expect.stringContaining('npm i -D @typescript/typescript6'),
    });
  });
});

describe('hexok check --baseline', () => {
  const old = { ...single, 'src/controllers/a.ts': '', 'src/models/b.ts': '' };

  it('accepts recorded violations and reports a new one', async () => {
    const { check, write } = await project(old);

    expect((await check('--baseline')).code).toBe(0);
    expect((await check()).stdout).toBe(
      `ok: 11 files in ., with 2 known in ${BASELINE_FILE}\n`,
    );
    await write('src/controllers/c.ts', '');
    const { code, stdout } = await check();

    expect(code).toBe(1);
    expect(found(stdout)).toEqual(['layout src/controllers/c.ts']);
  });

  it('removes fixed entries and never adds one', async () => {
    const { root, check, write } = await project(old);
    await check('--baseline');
    await rm(join(root, 'src/models'), { recursive: true });
    await write('src/controllers/c.ts', '');

    const { code } = await check('--baseline');

    expect(code).toBe(1);
    const baseline = await readFile(join(root, BASELINE_FILE), 'utf8');
    expect(baseline).toContain('src/controllers/a.ts');
    expect(baseline).not.toContain('src/models/b.ts');
    expect(baseline).not.toContain('src/controllers/c.ts');
  });

  it('fails until a fixed entry is removed, and deletes an empty file', async () => {
    const { root, check } = await project(old);
    await check('--baseline');
    await rm(join(root, 'src/models'), { recursive: true });
    await rm(join(root, 'src/controllers'), { recursive: true });

    expect(await check()).toMatchObject({
      code: 1,
      stdout: expect.stringContaining('npx hexok check --baseline'),
    });
    expect((await check('--baseline')).code).toBe(0);
    await expect(readFile(join(root, BASELINE_FILE))).rejects.toThrow('ENOENT');
  });

  it('ignores a new line, a reworded message, and a file added before a cycle', async () => {
    const cycle = (from: string) =>
      `import { x } from '#features/${from}/x.js';`;
    const { root, check, write } = await project({
      ...single,
      [`${feature}/b.ts`]: cycle('tags'),
      'src/app/features/tags/a.ts': cycle('posts'),
      'src/app/features/tags/scheduled/prune.ts': '',
    });
    await check('--baseline');
    const text = await readFile(join(root, BASELINE_FILE), 'utf8');

    expect(text).not.toContain('message');
    expect(JSON.parse(text).violations).toContainEqual({
      rule: 'feature-cycle',
      path: `${feature}/b.ts`,
      subject: 'posts tags',
    });
    await write(`${feature}/b.ts`, `\n\n${cycle('tags')}`);
    await write(`${feature}/a.ts`, cycle('tags'));
    await write('src/app/features/tags/api/queries/count.ts', '');
    expect(found((await check()).stdout)).toEqual([
      `feature-import ${feature}/a.ts`,
    ]);
  });
});

describe('hexok-check.json', () => {
  const config = (value: unknown) => ({ [CONFIG_FILE]: JSON.stringify(value) });
  const messy = {
    ...single,
    'src/app/shared/postTitle.ts': '',
    'src/infra/adapters/mongo/bigFile.ts': '',
    'src/domain/data/entities/tag.ts': "import 'mongodb';",
  };

  it('prints a warning without failing, and leaves it out of the baseline', async () => {
    const { root, check } = await project({
      ...messy,
      ...config({ warn: ['name'] }),
    });

    await check('--baseline');
    const { code, stdout } = await check();

    expect(code).toBe(0);
    expect(stdout).toBe(
      'src/app/shared/postTitle.ts:1  name  "postTitle" is not kebab-case (warning)\n' +
        'src/infra/adapters/mongo/bigFile.ts:1  name  "bigFile" is not kebab-case (warning)\n' +
        `ok: 12 files in ., with 2 warnings and 1 known in ${BASELINE_FILE}\n`,
    );
    expect(await readFile(join(root, BASELINE_FILE), 'utf8')).not.toContain(
      '"name"',
    );
  });

  it('accepts a rule break in the files of an exception, and nowhere else', async () => {
    const { check } = await project({
      ...messy,
      ...config({
        exceptions: [
          { rule: 'name', files: ['src/infra/**/*.ts'], reason: 'Generated' },
          {
            rule: 'library',
            files: ['src/domain/data/entities/*'],
            reason: 'Uses the ObjectId type',
          },
        ],
      }),
    });

    expect(found((await check()).stdout)).toEqual([
      'name src/app/shared/postTitle.ts',
    ]);
  });

  it('fails for an exception that matches nothing, on a full run', async () => {
    const { check } = await project({
      ...single,
      ...config({
        exceptions: [{ rule: 'env', files: ['src/app/*'], reason: 'Old' }],
      }),
    });

    expect(await check()).toMatchObject({
      code: 1,
      stdout:
        'The env exception for src/app/* in hexok-check.json matches nothing. Remove it.\n',
    });
    expect((await check('.')).code).toBe(0);
  });

  it.each<[string, string, string]>([
    ['text that is not JSON', '{', 'it is not JSON'],
    ['a value that is not an object', '[]', 'it is not an object'],
    ['an unknown key', '{"rules":{}}', 'unknown key "rules"'],
    ['an unknown rule', '{"warn":["names"]}', 'no rule "names"'],
    ['a boundary rule as a warning', '{"warn":["library"]}', 'always fails'],
    [
      'an exception without a reason',
      '{"exceptions":[{"rule":"name","files":["a"],"reason":" "}]}',
      'exceptions[0].reason needs text',
    ],
    [
      'an exception without files',
      '{"exceptions":[{"rule":"name","files":[],"reason":"a"}]}',
      'names no file',
    ],
  ])('refuses %s', async (_, text, message) => {
    const { check } = await project({ ...single, [CONFIG_FILE]: text });

    const { code, stdout, stderr } = await check();

    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain(`${CONFIG_FILE}: `);
    expect(stderr).toContain(message);
  });

  it('refuses a baseline it cannot read', async () => {
    const { check } = await project({ ...single, [BASELINE_FILE]: '{}' });

    expect(await check()).toEqual({
      code: 2,
      stdout: '',
      stderr: `${BASELINE_FILE}: it is not a baseline.\n`,
    });
  });
});
