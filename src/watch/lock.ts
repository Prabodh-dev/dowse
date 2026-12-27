import {
  closeSync,
  openSync,
  readFileSync,
  renameSync,
  linkSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

export const LOCK_FILE_NAME = 'watch.lock';

export interface LockInfo {
  pid: number;
  /** When the watcher started, milliseconds since 1970. */
  startedAt: number;
  /** The folders it watches. */
  folders: string[];
}

export type Acquired =
  { ok: true; release(): void } | { ok: false; holder: LockInfo | null; file: string };

/** True when a process with this id exists (we may not be allowed to signal it, which still counts). */
export function processIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function lockPath(home: string): string {
  return path.join(home, LOCK_FILE_NAME);
}

function parse(text: string): LockInfo | null {
  try {
    const value = JSON.parse(text) as Partial<LockInfo>;
    if (typeof value.pid !== 'number' || typeof value.startedAt !== 'number') return null;
    const folders = Array.isArray(value.folders) ? value.folders.map(String) : [];
    return { pid: value.pid, startedAt: value.startedAt, folders };
  } catch {
    return null;
  }
}

/** What the lock file says, or null if there is none or it cannot be read. */
export function readLock(home: string): LockInfo | null {
  try {
    return parse(readFileSync(lockPath(home), 'utf8'));
  } catch {
    return null;
  }
}

/** The watcher that is running now: a lock whose process is alive. A stale lock is not one. */
export function runningWatcher(home: string): LockInfo | null {
  const info = readLock(home);
  return info && processIsAlive(info.pid) ? info : null;
}

function create(file: string, info: LockInfo): boolean {
  let fd: number;
  try {
    fd = openSync(file, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeSync(fd, JSON.stringify(info));
  } finally {
    closeSync(fd);
  }
  return true;
}

/**
 * Takes the lock if nobody holds it. A lock left by a process that is no longer running is
 * replaced; a lock of a live process is never touched. The file is created with the "wx" flag, so
 * two processes starting at the same moment cannot both win.
 *
 * If the lock belongs to a process that is alive, that process is trusted to be a watcher. (A
 * process id can be reused after a crash. The message says which file to delete in that case.)
 */
export function acquireLock(home: string, info: LockInfo): Acquired {
  const file = lockPath(home);
  for (let attempt = 0; attempt < 5; attempt++) {
    if (create(file, info)) {
      return {
        ok: true,
        release() {
          // Only remove a lock that is still ours.
          const current = readLock(home);
          if (current?.pid === info.pid && current.startedAt === info.startedAt) {
            try {
              unlinkSync(file);
            } catch {
              // Already gone.
            }
          }
        },
      };
    }
    const text = readText(file);
    if (text === null) continue; // removed in the meantime: try again
    const holder = parse(text);
    if (holder === null) {
      // Unreadable or half written. A lock that is being written is only a few bytes and very
      // young; one that stays unreadable for a while is garbage.
      if (ageMs(file) < 10_000) {
        sleepMs(50);
        continue;
      }
    } else if (processIsAlive(holder.pid)) {
      return { ok: false, holder, file };
    }
    // Stale. Move it aside instead of deleting it, and check that what was moved is the stale
    // lock we looked at and not a fresh one that someone created in between.
    const aside = `${file}.${process.pid}.stale`;
    try {
      renameSync(file, aside);
    } catch {
      continue;
    }
    const moved = readText(aside);
    const sameStale = moved === text;
    if (!sameStale) {
      // We moved a lock that was not the stale one. Put it back if the name is still free.
      try {
        linkSync(aside, file);
      } catch {
        // Somebody already created a new lock; theirs stands and ours is dropped below.
      }
    }
    try {
      unlinkSync(aside);
    } catch {
      // Not important.
    }
  }
  return { ok: false, holder: readLock(home), file };
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function ageMs(file: string): number {
  try {
    return Date.now() - statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
