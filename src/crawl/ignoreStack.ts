import ignore, { type Ignore } from 'ignore';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const IGNORE_FILE_NAMES = ['.gitignore', '.dowseignore'] as const;
const MAX_IGNORE_FILE_BYTES = 1024 * 1024;

interface Level {
  /** Folder this ignore file lives in, relative to the root, with "/" separators. "" for the root. */
  base: string;
  ig: Ignore;
}

/**
 * The ignore files that apply to one folder: its own and those of every folder above it, up to
 * the indexed root. A deeper file overrides a higher one, as in git. Both .gitignore and
 * .dowseignore are read, with the same syntax; .dowseignore is applied after .gitignore.
 */
export class IgnoreStack {
  private constructor(private readonly levels: readonly Level[]) {}

  static empty(): IgnoreStack {
    return new IgnoreStack([]);
  }

  /** Reads the ignore files in `absDir` and returns the stack for that folder. */
  async child(absDir: string, relDir: string): Promise<IgnoreStack> {
    let text = '';
    for (const name of IGNORE_FILE_NAMES) {
      try {
        const buf = await readFile(path.join(absDir, name));
        if (buf.length <= MAX_IGNORE_FILE_BYTES) {
          text += `${buf.toString('utf8').replace(/^\uFEFF/, '')}\n`;
        }
      } catch {
        // No such file, or not readable: treat as absent.
      }
    }
    if (text.trim() === '') return this;
    return new IgnoreStack([...this.levels, { base: relDir, ig: ignore().add(text) }]);
  }

  isIgnored(relPath: string, isDir: boolean): boolean {
    let ignored = false;
    for (const { base, ig } of this.levels) {
      const local = base === '' ? relPath : relPath.slice(base.length + 1);
      if (local === '') continue;
      const result = ig.test(isDir ? `${local}/` : local);
      if (result.ignored) ignored = true;
      else if (result.unignored) ignored = false;
    }
    return ignored;
  }
}
