// Downloads the evaluation corpus: the documentation of two pinned releases, from the source
// distributions on PyPI (the sha256 of each archive pins it exactly).
//
//   node eval/fetch-corpus.mjs <target-folder>
//
// Django 6.1.4  docs/**/*.txt           -> <target>/django/...   License: BSD-3-Clause (LICENSE)
// Flask 3.1.3   docs/**/*.rst           -> <target>/flask/...    License: BSD-3-Clause (LICENSE.txt)
//
// Left out: Django's docs/releases/ and docs/_theme/, Flask's changes.rst, license.rst and
// contributing.rst. Release notes repeat each other and describe one version, which makes poor
// retrieval targets, and a licence text is not documentation. The corpus itself is never committed;
// the licence file of each project is copied to <target>.licenses/ so it is not part of the corpus.
// Needs network access.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { SOURCES } from './sources.mjs';

const target = process.argv[2];
if (!target) {
  console.error('usage: node eval/fetch-corpus.mjs <target-folder>');
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), 'dowse-corpus-'));
try {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  rmSync(`${target}.licenses`, { recursive: true, force: true });
  mkdirSync(`${target}.licenses`, { recursive: true });
  let total = 0;
  for (const source of SOURCES) {
    const response = await fetch(source.url);
    if (!response.ok) throw new Error(`${source.name}: download failed, HTTP ${response.status}`);
    const data = Buffer.from(await response.arrayBuffer());
    const sha = createHash('sha256').update(data).digest('hex');
    if (sha !== source.sha256) {
      throw new Error(`${source.name}: archive hash ${sha} does not match ${source.sha256}`);
    }
    const archive = join(work, `${source.name}.tar.gz`);
    writeFileSync(archive, data);
    // Relative names and a working folder: GNU tar reads "D:" in a Windows path as a remote host.
    execFileSync('tar', ['xzf', `${source.name}.tar.gz`], { cwd: work });
    const root = join(work, source.folder);
    const docs = join(root, 'docs');
    let count = 0;
    for (const entry of readdirSync(docs, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(source.extension)) continue;
      const rel = relative(docs, join(entry.parentPath, entry.name)).split('\\').join('/');
      if (source.skip.some((s) => rel === s || rel.startsWith(s))) continue;
      const out = join(target, source.name, ...rel.split('/'));
      mkdirSync(join(out, '..'), { recursive: true });
      cpSync(join(docs, rel), out);
      count++;
    }
    cpSync(join(root, source.licenseFile), join(`${target}.licenses`, `${source.name}-LICENSE`));
    console.log(`${source.title} ${source.version}: ${count} files (${source.license})`);
    total += count;
  }
  console.log(`${total} files in ${target}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
