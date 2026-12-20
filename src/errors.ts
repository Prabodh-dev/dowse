/** Bad command line usage. Exit code 2. */
export class UsageError extends Error {
  override name = 'UsageError';
}

/** A problem the user can act on (missing folder, unknown root, ...). Exit code 1, one line. */
export class CliError extends Error {
  override name = 'CliError';
}
