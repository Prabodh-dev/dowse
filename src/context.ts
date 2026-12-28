import type { EmbedderProvider } from './embed/types.js';
import type { ModelManifest } from './model/manifest.js';
import type { Clock } from './watch/clock.js';
import type { WatchSource } from './watch/source.js';

export interface Output {
  write(text: string): unknown;
}

/** Everything a command needs from the outside world, so tests can run commands in-process. */
export interface Context {
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  platform: NodeJS.Platform;
  homedir: string;
  stdout: Output;
  stderr: Output;
  stdoutIsTTY: boolean;
  stdinIsTTY: boolean;
  /** Set when --no-color was on the command line. */
  noColor?: boolean;
  /** Asks a yes/no question on the terminal. Only called when stdinIsTTY is true. */
  confirm(question: string): Promise<boolean>;
  /** Set when the user presses Ctrl+C; long jobs stop at the next safe point. */
  signal?: AbortSignal;
  /** Replaces the real model loader. Tests use it to run without a model. */
  embedders?: EmbedderProvider;
  /** Internal, for tests: where `dowse watch` gets file system hints, and its clock. */
  watchSource?: WatchSource;
  clock?: Clock;
  /** Internal, for tests: where models are downloaded from and what they are. Not a user option. */
  modelSource?: { baseUrl?: string; manifests?: Readonly<Record<string, ModelManifest>> };
}
