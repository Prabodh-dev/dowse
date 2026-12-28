import path from 'node:path';

const KINDS: Record<string, 'pdf' | 'docx'> = { '.pdf': 'pdf', '.docx': 'docx' };

/** Which document format a file name says it is, if any. Cheap: nothing is loaded for this. */
export function documentKind(relPath: string): 'pdf' | 'docx' | undefined {
  return KINDS[path.posix.extname(relPath).toLowerCase()];
}
