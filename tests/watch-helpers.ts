import { homedir } from 'node:os';
import type { Context } from '../src/context.js';
import type { EmbedderProvider } from '../src/embed/types.js';
import { run } from '../src/main.js';
import type { Clock, Timer } from '../src/watch/clock.js';
import type { WatchHandle, WatchSource } from '../src/watch/source.js';

/** A clock that only moves when a test says so. */
export class FakeClock implements Clock {
  private time = 1_700_000_000_000;
  private nextId = 1;
  private timers: { id: number; at: number; run: () => void }[] = [];

  now(): number {
    return this.time;
  }

  setTimeout(run: () => void, ms: number): Timer {
    const id = this.nextId++;
    this.timers.push({ id, at: this.time + ms, run });
    return { cancel: () => (this.timers = this.timers.filter((t) => t.id !== id)) };
  }

  get pending(): number {
    return this.timers.length;
  }

  /** Moves time forward, running every timer that falls due, in order (timers may add timers). */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id);
      const next = due[0];
      if (!next) break;
      this.timers = this.timers.filter((t) => t.id !== next.id);
      this.time = Math.max(this.time, next.at);
      next.run();
    }
    this.time = end;
  }
}

interface Registration {
  folder: string;
  onHint: (name: string | null) => void;
  onError: (error: Error) => void;
  closed: boolean;
}

/** A watch source whose hints a test sends by hand. */
export class FakeSource implements WatchSource {
  readonly registrations: Registration[] = [];
  /** Folders for which the next watch() call throws. */
  failFor = new Set<string>();

  watch(
    folder: string,
    onHint: (name: string | null) => void,
    onError: (error: Error) => void,
  ): WatchHandle {
    if (this.failFor.has(folder)) {
      this.failFor.delete(folder);
      throw new Error('too many open files');
    }
    const registration: Registration = { folder, onHint, onError, closed: false };
    this.registrations.push(registration);
    return {
      close: () => {
        registration.closed = true;
      },
    };
  }

  /** The registrations of a folder that are still open. */
  open(folder: string): Registration[] {
    return this.registrations.filter((r) => r.folder === folder && !r.closed);
  }

  emit(folder: string, name: string | null): void {
    for (const r of this.open(folder)) r.onHint(name);
  }

  fail(folder: string, message = 'watch failed'): void {
    for (const r of this.open(folder)) r.onError(new Error(message));
  }
}

/** Waits until `check` returns a truthy value, polling, up to `timeoutMs`. No fixed sleeps. */
export async function eventually<T>(
  check: () => T | Promise<T>,
  timeoutMs = 15_000,
  what = 'the condition',
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out after ${timeoutMs} ms waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export interface RunningWatch {
  output(): string;
  errors(): string;
  /** Resolves when the watcher says it is watching. */
  ready(timeoutMs?: number): Promise<void>;
  /** Presses Ctrl+C and waits for the command to end. */
  stop(): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Resolves with the result when the command ends by itself (a refusal, a bad argument). */
  finished: Promise<number>;
}

export interface StartWatchOptions {
  home: string;
  cwd?: string;
  env?: Record<string, string>;
  embedders?: EmbedderProvider;
  watchSource?: WatchSource;
  clock?: Clock;
  signal?: AbortSignal;
}

/** Runs `dowse watch` in this process and gives a handle to read its output and stop it. */
export function startWatch(args: string[], options: StartWatchOptions): RunningWatch {
  const abort = new AbortController();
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
    stdinIsTTY: false,
    confirm: () => Promise.resolve(false),
    signal: options.signal ?? abort.signal,
    ...(options.embedders ? { embedders: options.embedders } : {}),
    ...(options.watchSource ? { watchSource: options.watchSource } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
  };
  const finished = run(['watch', ...args], ctx);
  return {
    output: () => stdout,
    errors: () => stderr,
    ready: (timeoutMs = 15_000) =>
      eventually(
        () => /Watching \d+ folders?/.test(stdout),
        timeoutMs,
        'the watcher to start',
      ).then(() => undefined),
    async stop() {
      abort.abort();
      const code = await finished;
      return { code, stdout, stderr };
    },
    finished,
  };
}
