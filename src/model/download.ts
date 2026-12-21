/* eslint-disable no-restricted-globals --
   This is the one file in dowse that uses the network. It runs only for `dowse model download`,
   after the user has seen the host and the file list and confirmed. Search and index never import
   it. The lint rule that forbids the network everywhere else in src/ stays in force. */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CliError } from '../errors.js';
import { MARKER_FILE } from './installed.js';
import { DOWNLOAD_BASE_URL, type ManifestFile, type ModelManifest } from './manifest.js';

const MAX_REDIRECTS = 5;
const FILE_TIMEOUT_MS = 15 * 60 * 1000;

export interface DownloadOptions {
  manifest: ModelManifest;
  destDir: string;
  /** Internal, for tests that run a local server. Users cannot change the host. */
  baseUrl?: string;
  onFile?: (file: ManifestFile, state: 'downloading' | 'verified' | 'present') => void;
}

function fileUrl(base: string, manifest: ModelManifest, file: ManifestFile): URL {
  const encoded = file.path.split('/').map(encodeURIComponent).join('/');
  return new URL(`${base}/${manifest.repo}/resolve/${manifest.revision}/${encoded}`);
}

/** Follows redirects by hand so every hop can be checked. Sends no headers except a client name. */
async function open(url: URL, allowHttp: boolean): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== 'https:' && !(allowHttp && current.protocol === 'http:')) {
      throw new CliError(`refusing to download over ${current.protocol} (${current.host})`);
    }
    const response = await fetch(current, {
      redirect: 'manual',
      headers: { 'user-agent': 'dowse' },
      signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location)
        throw new CliError(`unexpected redirect without a location from ${current.host}`);
      current = new URL(location, current);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new CliError(`download failed: ${current.host} answered HTTP ${response.status}`);
    }
    return response;
  }
  throw new CliError('download failed: too many redirects');
}

async function sha256OfFile(file: string): Promise<string | undefined> {
  try {
    const hash = createHash('sha256');
    await pipeline(createReadStream(file), hash);
    return hash.digest('hex');
  } catch {
    return undefined;
  }
}

async function fetchOne(
  url: URL,
  file: ManifestFile,
  target: string,
  allowHttp: boolean,
): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const partial = `${target}.part-${process.pid}`;
  try {
    const response = await open(url, allowHttp);
    if (!response.body) throw new CliError(`download failed: empty answer for ${file.path}`);
    const hash = createHash('sha256');
    let bytes = 0;
    const source = Readable.fromWeb(response.body);
    source.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      hash.update(chunk);
      // A server that sends more than the manifest allows is stopped early.
      if (bytes > file.size) source.destroy(new CliError(`${file.path} is larger than expected`));
    });
    await pipeline(source, createWriteStream(partial, { mode: 0o600 }));
    if (bytes !== file.size) {
      throw new CliError(`${file.path} has ${bytes} bytes, expected ${file.size}`);
    }
    if (hash.digest('hex') !== file.sha256) {
      throw new CliError(`${file.path} does not match its pinned sha256; the file was discarded`);
    }
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

/**
 * Downloads and verifies every file of a model into destDir. A file is written under a temporary
 * name and renamed only after its size and sha256 match the manifest. If anything fails, the
 * temporary file is deleted and the model stays not installed. The marker file that makes the
 * model count as installed is written last.
 */
export async function downloadModel(options: DownloadOptions): Promise<void> {
  const { manifest, destDir } = options;
  const base = (options.baseUrl ?? DOWNLOAD_BASE_URL).replace(/\/$/, '');
  const allowHttp = options.baseUrl !== undefined;
  await mkdir(destDir, { recursive: true, mode: 0o700 });
  for (const file of manifest.files) {
    const target = path.join(destDir, ...file.path.split('/'));
    // Resume: a file that is already there and still matches is kept.
    if ((await sha256OfFile(target)) === file.sha256) {
      options.onFile?.(file, 'present');
      continue;
    }
    options.onFile?.(file, 'downloading');
    await fetchOne(fileUrl(base, manifest, file), file, target, allowHttp);
    options.onFile?.(file, 'verified');
  }
  const marker = path.join(destDir, MARKER_FILE);
  const body = JSON.stringify({
    repo: manifest.repo,
    revision: manifest.revision,
    dtype: manifest.dtype,
    files: manifest.files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256 })),
  });
  await writeFile(`${marker}.part-${process.pid}`, `${body}\n`);
  await rename(`${marker}.part-${process.pid}`, marker);
}
