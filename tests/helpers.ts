import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { Context } from '../src/context.js';
import type { EmbedderProvider } from '../src/embed/types.js';
import { run } from '../src/main.js';

const made: string[] = [];

/** A fresh temporary folder, resolved to its real path (macOS temp folders are symlinks). */
export function tempDir(prefix = 'dowse-test-'): string {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

export function cleanupTempDirs(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** Writes files (relative path -> content) under a folder, creating subfolders. */
export function writeTree(root: string, files: Record<string, string | Buffer>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CliOptions {
  home: string;
  cwd?: string;
  env?: Record<string, string>;
  stdinIsTTY?: boolean;
  answer?: boolean;
  embedders?: EmbedderProvider;
  signal?: AbortSignal;
  modelSource?: Context['modelSource'];
}

/** Runs a dowse command in-process, with DOWSE_HOME pointed at a temp folder. */
export async function dowse(args: string[], options: CliOptions): Promise<CliResult> {
  let stdout = '';
  let stderr = '';
  const ctx: Context = {
    env: { DOWSE_HOME: options.home, ...options.env },
    cwd: options.cwd ?? options.home,
    platform: process.platform,
    homedir: homedir(),
    stdout: { write: (t: string) => (stdout += t) },
    stderr: { write: (t: string) => (stderr += t) },
    stdoutIsTTY: false,
    stdinIsTTY: options.stdinIsTTY ?? false,
    confirm: () => Promise.resolve(options.answer ?? false),
    ...(options.embedders ? { embedders: options.embedders } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.modelSource ? { modelSource: options.modelSource } : {}),
  };
  const code = await run(args, ctx);
  return { code, stdout, stderr };
}
