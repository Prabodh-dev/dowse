import ignore from 'ignore';

/**
 * Names that are never indexed, in any folder, and that no ignore file can switch back on.
 * The second half is secrets and credentials. There is deliberately no option to include them.
 */
export const DEFAULT_IGNORES: readonly string[] = [
  // Tooling and build output
  '.git',
  'node_modules',
  'dist',
  'build',
  '.venv',
  '__pycache__',
  // Secrets and credentials
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  'id_rsa*',
  'id_ed25519*',
  '.ssh',
  '.aws',
  '.npmrc',
  'credentials*',
  '*.kdbx',
  '.netrc',
];

export type PathFilter = (relPath: string, isDir: boolean) => boolean;

/** Returns a function that says whether a root-relative path ("a/b.txt") is always ignored. */
export function createDefaultFilter(): PathFilter {
  const ig = ignore().add([...DEFAULT_IGNORES]);
  return (relPath, isDir) => ig.ignores(isDir ? `${relPath}/` : relPath);
}
