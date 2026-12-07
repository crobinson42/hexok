import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { type InitIo, POINTER, runInit, withPointer } from './init.js';

function memoryIo(files: Record<string, string> = {}) {
  const store = new Map(Object.entries(files));
  let stdout = '';
  let stderr = '';
  const io: InitIo = {
    cwd: '/app',
    readFile: async (path) => store.get(path),
    writeFile: async (path, content) => {
      store.set(path, content);
    },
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
  };
  return {
    io,
    store,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
  };
}

describe('hexok init bin', () => {
  it('creates AGENTS.md when no instructions file exists', async () => {
    const box = memoryIo();
    expect(await runInit([], box.io)).toBe(0);
    expect(box.store.get('/app/AGENTS.md')).toBe(`${POINTER}\n`);
    expect(box.stdout).toBe('Created AGENTS.md.\n');
  });

  it('appends to AGENTS.md after a blank line, keeping the content', async () => {
    const box = memoryIo({ '/app/AGENTS.md': '# Rules\n\nBe kind.\n\n\n' });
    await runInit([], box.io);
    expect(box.store.get('/app/AGENTS.md')).toBe(
      `# Rules\n\nBe kind.\n\n${POINTER}\n`,
    );
  });

  it('falls back to CLAUDE.md when only it exists', async () => {
    const box = memoryIo({ '/app/CLAUDE.md': 'Hello' });
    await runInit([], box.io);
    expect(box.store.get('/app/CLAUDE.md')).toBe(`Hello\n\n${POINTER}\n`);
    expect(box.store.has('/app/AGENTS.md')).toBe(false);
  });

  it('prefers AGENTS.md when both exist', async () => {
    const box = memoryIo({ '/app/AGENTS.md': 'a', '/app/CLAUDE.md': 'c' });
    await runInit([], box.io);
    expect(box.store.get('/app/CLAUDE.md')).toBe('c');
    expect(box.store.get('/app/AGENTS.md')).toContain(POINTER);
  });

  it('--file picks the file, even one that does not exist yet', async () => {
    const box = memoryIo({ '/app/AGENTS.md': 'a' });
    await runInit(['--file', 'docs/AI.md'], box.io);
    expect(box.store.get('/app/docs/AI.md')).toBe(`${POINTER}\n`);
    expect(box.store.get('/app/AGENTS.md')).toBe('a');
  });

  it('is idempotent, including a hand-written pointer', async () => {
    const box = memoryIo({
      '/app/AGENTS.md': 'See node_modules/hexok/agent/hexok.md for hexok.\n',
    });
    expect(await runInit([], box.io)).toBe(0);
    expect(box.stdout).toMatch(/already points at/);
    expect(box.store.get('/app/AGENTS.md')).toBe(
      'See node_modules/hexok/agent/hexok.md for hexok.\n',
    );
    const again = memoryIo();
    await runInit([], again.io);
    await runInit([], again.io);
    expect(again.store.get('/app/AGENTS.md')).toBe(`${POINTER}\n`);
  });

  it('--dry-run prints and writes nothing', async () => {
    const box = memoryIo();
    expect(await runInit(['--dry-run'], box.io)).toBe(0);
    expect(box.store.size).toBe(0);
    expect(box.stdout).toContain(POINTER);
  });

  it('--help prints usage; bad arguments exit 1', async () => {
    const help = memoryIo();
    expect(await runInit(['-h'], help.io)).toBe(0);
    expect(help.stdout).toMatch(/^Usage: npx hexok/);
    const bad = memoryIo();
    expect(await runInit(['--nope'], bad.io)).toBe(1);
    expect(bad.stderr).toMatch(/Unknown argument: --nope/);
    const noFile = memoryIo();
    expect(await runInit(['--file'], noFile.io)).toBe(1);
  });

  it('--file accepts an absolute path and rejects a flag as its value', async () => {
    const box = memoryIo();
    expect(await runInit(['--file', '/elsewhere/A.md'], box.io)).toBe(0);
    expect(box.store.get('/elsewhere/A.md')).toBe(`${POINTER}\n`);
    const bad = memoryIo();
    expect(await runInit(['--file', '--dry-run'], bad.io)).toBe(1);
    expect(bad.store.size).toBe(0);
  });

  it('keeps CRLF line endings', () => {
    expect(withPointer('a\r\n')).toBe(`a\r\n\r\n${POINTER}\r\n`);
  });

  it('withPointer leaves a whitespace-only file as just the pointer', () => {
    expect(withPointer('  \n')).toBe(`${POINTER}\n`);
  });

  it('the pointer names a path the package ships', async () => {
    const entry = fileURLToPath(new URL('../agent/hexok.md', import.meta.url));
    expect(POINTER).toContain('node_modules/hexok/agent/hexok.md');
    expect((await readFile(entry, 'utf8')).startsWith('# hexok')).toBe(true);
  });

  it('the root README shows the same line the bin writes', async () => {
    const readme = fileURLToPath(
      new URL('../../../README.md', import.meta.url),
    );
    expect(await readFile(readme, 'utf8')).toContain(POINTER);
  });

  // Needs `npm run build` (turbo's test task depends on it).
  const dist = fileURLToPath(new URL('../dist/init.js', import.meta.url));
  it.skipIf(!existsSync(dist))(
    'the built bin runs from a project directory',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'hexok-init-'));
      try {
        await writeFile(join(dir, 'CLAUDE.md'), '# Mine\n');
        const run = promisify(execFile);
        const { stdout } = await run(process.execPath, [dist], { cwd: dir });
        expect(stdout).toBe('Updated CLAUDE.md.\n');
        expect(await readFile(join(dir, 'CLAUDE.md'), 'utf8')).toBe(
          `# Mine\n\n${POINTER}\n`,
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
