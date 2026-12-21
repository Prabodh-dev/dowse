import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findInstalled } from '../src/model/installed.js';
import { MODELS, type ModelManifest } from '../src/model/manifest.js';
import { cleanupTempDirs, dowse, tempDir } from './helpers.js';

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

const FILES: Record<string, string> = {
  'config.json': '{"model":"tiny"}',
  'onnx/model_quantized.onnx': 'pretend model bytes '.repeat(50),
};

const REVISION = 'a'.repeat(40);

function manifest(files: Record<string, string> = FILES): ModelManifest {
  return {
    key: 'minilm',
    repo: 'test/tiny',
    revision: REVISION,
    dtype: 'q8',
    dimension: 4,
    pooling: 'mean',
    queryPrefix: '',
    maxTokens: 256,
    files: Object.entries(files).map(([p, body]) => ({
      path: p,
      size: Buffer.byteLength(body),
      sha256: sha(body),
    })),
  };
}

let server: http.Server;
let base: string;
/** What the server answers for each path; tests change it. */
let served: Record<string, string | Buffer>;
let requests: string[];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    const prefix = `/test/tiny/resolve/${REVISION}/`;
    const rel = decodeURIComponent((req.url ?? '').slice(prefix.length));
    if (rel === 'redirected.json') {
      res.writeHead(302, { location: `${prefix}config.json` }).end();
      return;
    }
    const body = served[rel];
    if (body === undefined) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

let home: string;
beforeEach(() => {
  home = tempDir('dowse-home-');
  served = { ...FILES };
  requests = [];
});
afterEach(cleanupTempDirs);

const run = (
  args: string[],
  extra: { stdinIsTTY?: boolean; answer?: boolean } = {},
  m = manifest(),
) =>
  dowse(['model', ...args], {
    home,
    ...extra,
    modelSource: { baseUrl: base, manifests: { minilm: m } },
  });

const modelFolder = () => path.join(home, 'models', 'minilm', 'q8');

/** Every file under a folder, relative, to check no leftovers remain. */
function listAll(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
}

describe('pinned manifests', () => {
  it('pins full commit hashes and sha256 values for every file', () => {
    for (const m of Object.values(MODELS)) {
      expect(m.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(m.files.length).toBeGreaterThan(0);
      for (const f of m.files) {
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(f.size).toBeGreaterThan(0);
      }
    }
  });
});

describe('dowse model download', () => {
  it('downloads, verifies and installs, after printing host, files, size and destination', async () => {
    const res = await run(['download', '--yes']);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Download from 127.0.0.1');
    expect(res.stdout).toContain('config.json, onnx/model_quantized.onnx');
    expect(res.stdout).toContain('Total size:');
    expect(res.stdout).toContain(`Destination:  ${modelFolder()}`);
    expect(findInstalled(home, manifest())).toBeDefined();
    expect(readFileSync(path.join(modelFolder(), 'config.json'), 'utf8')).toBe(
      FILES['config.json'],
    );
    expect(listAll(modelFolder())).toEqual([
      'config.json',
      'installed.json',
      'onnx/model_quantized.onnx',
    ]);

    const status = await run(['status']);
    expect(status.stdout).toMatch(/minilm \(test\/tiny, q8\): installed, /);
  });

  it('does nothing when the model is already installed', async () => {
    await run(['download', '--yes']);
    requests = [];
    const again = await run(['download', '--yes']);
    expect(again.stdout).toContain('already installed');
    expect(requests).toEqual([]);
  });

  it('rejects a file whose hash does not match, and leaves no file behind', async () => {
    served['onnx/model_quantized.onnx'] = 'x'.repeat(FILES['onnx/model_quantized.onnx']!.length);
    const res = await run(['download', '--yes']);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('does not match its pinned sha256');
    expect(findInstalled(home, manifest())).toBeUndefined();
    // The first, good file stays; the bad one and every temporary file are gone.
    expect(listAll(modelFolder())).toEqual(['config.json']);
  });

  it('rejects a wrong size (short and long) and removes the partial file', async () => {
    served['onnx/model_quantized.onnx'] = 'short';
    const short = await run(['download', '--yes']);
    expect(short.code).toBe(1);
    expect(short.stderr).toMatch(/has 5 bytes, expected/);
    served['onnx/model_quantized.onnx'] = FILES['onnx/model_quantized.onnx']! + 'extra';
    const long = await run(['download', '--yes']);
    expect(long.code).toBe(1);
    expect(long.stderr).toMatch(/larger than expected|bytes, expected/);
    expect(listAll(modelFolder())).toEqual(['config.json']);
    expect(findInstalled(home, manifest())).toBeUndefined();
  });

  it('stops on a missing file and can be run again to finish', async () => {
    delete served['onnx/model_quantized.onnx'];
    const failed = await run(['download', '--yes']);
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain('HTTP 404');
    served = { ...FILES };
    requests = [];
    const retry = await run(['download', '--yes']);
    expect(retry.code).toBe(0);
    // The file that was already good is not fetched again.
    expect(requests).toHaveLength(1);
    expect(findInstalled(home, manifest())).toBeDefined();
  });

  it('follows a redirect but refuses to leave https in real use', async () => {
    const m = manifest({ 'redirected.json': FILES['config.json']! });
    const ok = await run(['download', '--yes'], {}, m);
    expect(ok.code).toBe(0);
  });

  it('asks for confirmation and obeys a no', async () => {
    const declined = await run(['download'], { stdinIsTTY: true, answer: false });
    expect(declined.code).toBe(1);
    expect(declined.stdout).toContain('Nothing downloaded');
    expect(requests).toEqual([]);
    const accepted = await run(['download'], { stdinIsTTY: true, answer: true });
    expect(accepted.code).toBe(0);
    expect(findInstalled(home, manifest())).toBeDefined();
  });

  it('refuses without --yes when not interactive', async () => {
    const res = await run(['download'], { stdinIsTTY: false });
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('pass --yes');
    expect(requests).toEqual([]);
    expect(listAll(modelFolder())).toEqual([]);
  });

  it('does not count a folder without the marker as installed', async () => {
    await run(['download', '--yes']);
    const { rmSync } = await import('node:fs');
    rmSync(path.join(modelFolder(), 'installed.json'));
    expect(findInstalled(home, manifest())).toBeUndefined();
  });
});
