import { watch } from 'node:fs';

export interface WatchHandle {
  close(): void;
}

/**
 * Where change hints come from. The real one is fs.watch; tests supply one they can drive.
 * A hint is only "something may have changed at this path": it can be repeated, merged with
 * others, or named differently from the file (an editor's temporary file, another spelling of
 * the same name). `name` is relative to the folder, or null when the system does not say.
 */
export interface WatchSource {
  /** Starts watching a folder and everything below it. May throw if that is not possible. */
  watch(
    folder: string,
    onHint: (name: string | null) => void,
    onError: (error: Error) => void,
  ): WatchHandle;
}

export const fsWatchSource: WatchSource = {
  watch(folder, onHint, onError) {
    const watcher = watch(folder, { recursive: true, persistent: true }, (_type, name) => {
      onHint(name === null || name === undefined ? null : String(name));
    });
    watcher.on('error', (error) => onError(error));
    return { close: () => watcher.close() };
  },
};
