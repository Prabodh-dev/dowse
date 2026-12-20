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
  /** Asks a yes/no question on the terminal. Only called when stdinIsTTY is true. */
  confirm(question: string): Promise<boolean>;
}
