// Fails if better-sqlite3 was compiled during install (a build/ folder next to its prebuilds).
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, 'node_modules', 'better-sqlite3');
if (!existsSync(dir)) {
  console.error('better-sqlite3 is not installed');
  process.exit(1);
}
if (existsSync(join(dir, 'build'))) {
  console.error('better-sqlite3 has a build/ folder, so it was compiled during install');
  process.exit(1);
}
console.log('ok: better-sqlite3 was not compiled');
