import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ModelManifest } from './manifest.js';

/** DOWSE_HOME/models */
export function modelsRoot(home: string): string {
  return path.join(home, 'models');
}

/** DOWSE_HOME/models/<model>/<dtype>/ */
export function modelDir(home: string, manifest: ModelManifest): string {
  return path.join(modelsRoot(home), manifest.key, manifest.dtype);
}

/** Written after every file has been verified. A folder without it is not an installed model. */
export const MARKER_FILE = 'installed.json';

export interface InstalledModel {
  dir: string;
  bytes: number;
}

/**
 * Returns the model's folder if it is completely installed at the pinned revision, else undefined.
 * Only checks the marker and the file sizes; the hashes were checked when the files were written.
 */
export function findInstalled(home: string, manifest: ModelManifest): InstalledModel | undefined {
  const dir = modelDir(home, manifest);
  try {
    const marker = JSON.parse(readFileSync(path.join(dir, MARKER_FILE), 'utf8')) as {
      repo?: unknown;
      revision?: unknown;
    };
    if (marker.repo !== manifest.repo || marker.revision !== manifest.revision) return undefined;
    let bytes = 0;
    for (const file of manifest.files) {
      const size = statSync(path.join(dir, ...file.path.split('/'))).size;
      if (size !== file.size) return undefined;
      bytes += size;
    }
    return { dir, bytes };
  } catch {
    return undefined;
  }
}
