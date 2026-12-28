#!/usr/bin/env node
// `hexok` bin: add the one-line pointer to the entry agent doc to a project's
// AGENTS.md (or CLAUDE.md), or run `hexok check` (`check/`). This is the
// package's `bin`, not an export: nothing in the library imports it, so it never
// reaches a browser bundle. Only it and `check/` import `node:` modules, on
// purpose.
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { stderr as nodeStderr, stdout as nodeStdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { runCheck } from './check/run-check.js';

/** The path an agent reads first; also how an existing pointer is recognised. */
const ENTRY_PATH = 'node_modules/hexok/agent/hexok.md';

export const POINTER = `This project uses hexok. Before you add, move, or review backend code, or use a \`@hexok/*\` package, read \`${ENTRY_PATH}\`.`;

const USAGE =
  'Usage: npx hexok [--file <AGENTS.md|CLAUDE.md|path>] [--dry-run]   (--file takes a separate argument, not --file=path)\n' +
  '  Adds a one-line pointer to the hexok agent docs to the project instructions file.\n' +
  '  Default file: AGENTS.md if present, else CLAUDE.md if present, else a new AGENTS.md.\n' +
  '  Claude Code reads CLAUDE.md, so use --file CLAUDE.md when you keep both.\n' +
  '  Safe to re-run: nothing changes when the pointer is already there.\n' +
  '  npx hexok check checks the project against the architecture rules. See npx hexok check --help.\n';

export type InitIo = {
  cwd: string;
  /** File text, or `undefined` when the file does not exist. */
  readFile: (path: string) => Promise<string | undefined>;
  writeFile: (path: string, content: string) => Promise<void>;
  stdout: { write: (chunk: string) => void };
  stderr: { write: (chunk: string) => void };
};

/** The file text with the pointer added (`text` is `''` for a new file). */
export function withPointer(text: string): string {
  if (text.trim() === '') return `${POINTER}\n`;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return `${text.replace(/(?:\r?\n)*$/, '')}${eol}${eol}${POINTER}${eol}`;
}

export async function runInit(argv: string[], io: InitIo): Promise<number> {
  let file: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      io.stdout.write(USAGE);
      return 0;
    }
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--file') {
      file = argv[++i];
      if (!file || file.startsWith('-')) {
        io.stderr.write(`--file needs a path\n${USAGE}`);
        return 1;
      }
    } else {
      io.stderr.write(`Unknown argument: ${arg}\n${USAGE}`);
      return 1;
    }
  }

  let name = file;
  let text =
    name === undefined ? undefined : await io.readFile(resolve(io.cwd, name));
  if (name === undefined) {
    for (const candidate of ['AGENTS.md', 'CLAUDE.md']) {
      text = await io.readFile(resolve(io.cwd, candidate));
      if (text !== undefined) {
        name = candidate;
        break;
      }
    }
    name ??= 'AGENTS.md';
  }

  if (text?.includes(ENTRY_PATH)) {
    io.stdout.write(
      `${name} already points at ${ENTRY_PATH}; nothing to do.\n`,
    );
    return 0;
  }
  const next = withPointer(text ?? '');
  if (dryRun) {
    io.stdout.write(
      `Would ${text === undefined ? 'create' : 'update'} ${name}:\n\n${next}`,
    );
    return 0;
  }
  await io.writeFile(resolve(io.cwd, name), next);
  io.stdout.write(`${text === undefined ? 'Created' : 'Updated'} ${name}.\n`);
  return 0;
}

function isMain(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const io: InitIo = {
    cwd: process.cwd(),
    readFile: async (path) => {
      try {
        return await readFile(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          return undefined;
        throw error;
      }
    },
    writeFile: (path, content) => writeFile(path, content, 'utf8'),
    stdout: { write: (chunk) => nodeStdout.write(chunk) },
    stderr: { write: (chunk) => nodeStderr.write(chunk) },
  };
  const [command, ...rest] = process.argv.slice(2);
  const isCheck = command === 'check';
  try {
    process.exitCode = isCheck
      ? await runCheck(rest, io)
      : await runInit(process.argv.slice(2), io);
  } catch (error) {
    nodeStderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    // For the check, 1 means violations.
    process.exitCode = isCheck ? 2 : 1;
  }
}

if (isMain()) {
  void main();
}
