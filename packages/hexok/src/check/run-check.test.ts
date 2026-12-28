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
import { BASELINE_FILE, runCheck } from './run-check.js';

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
      ['missing-compose src/app/features/tags/scheduled/prune-tags.ts'],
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
        // An adapter's own stored record is not domain data.
        'src/infra/adapters/mongo/lease.ts':
          "export class Lease extends Entity('Lease', s) {}",
      },
      [
        `placement ${feature}/api/queries/on-saved.ts`,
        `placement ${feature}/services/tag-saved.ts`,
        `placement ${feature}/tag.ts`,
      ],
    ],
    [
      'a token that does not start with the feature or is not camelCase',
      {
        [`${feature}/api/commands/a.ts`]: internal('A', 'post.a'),
        [`${feature}/api/commands/b.ts`]: internal('B', 'posts.do-b'),
        [`${feature}/api/commands/c.ts`]: internal('C', 'posts.c.d'),
      },
      [
        `token ${feature}/api/commands/a.ts`,
        `token ${feature}/api/commands/b.ts`,
        `token ${feature}/api/commands/c.ts`,
      ],
    ],
    [
      'execute as a class field',
      {
        [`${feature}/api/commands/a.ts`]:
          "export class A extends InternalUseCase('posts.a') { execute = async () => {}; }",
      },
      [`execute-method ${feature}/api/commands/a.ts`],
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
        'src/app/features/tags/api/commands/add-tag.ts': internal(
          'AddTag',
          'tags.add',
        ),
        'src/app/features/tags/tag-title.ts': '',
        [`${feature}/a.ts`]:
          "import type { AddTag } from '#features/tags/api/commands/add-tag.js';",
        [`${feature}/b.ts`]:
          "import { AddTag } from '#features/tags/api/commands/add-tag.js';",
        [`${feature}/c.ts`]:
          "import type { T } from '#features/tags/tag-title.js';",
      },
      [`feature-import ${feature}/b.ts`, `feature-import ${feature}/c.ts`],
    ],
    [
      'features that import each other',
      {
        'src/app/features/tags/compose.ts': '',
        'src/app/features/tags/api/commands/add-tag.ts': internal(
          'AddTag',
          'tags.add',
          "import type { Count } from '#features/posts/api/queries/count.js';",
        ),
        [`${feature}/api/queries/count.ts`]: internal(
          'Count',
          'posts.count',
          "import type { AddTag } from '#features/tags/api/commands/add-tag.js';",
        ),
      },
      [`feature-cycle ${feature}/api/queries/count.ts`],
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
      stderr: expect.stringContaining('Install typescript'),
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
});
