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
// the licence file of each project is copied next to its documents.
// Needs network access.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

export const SOURCES = [
  {
    name: 'django',
    title: 'Django documentation',
    version: '6.1.4',
    url: 'https://files.pythonhosted.org/packages/24/ee/343918ea09635e6971a2ade48e3d5faf44a2fc26d5b2afc83aa818b66ecd/django-6.1.4.tar.gz',
    sha256: '15426d60693e8d1cdeb73cbbb776a2222a6953cf9e16de32e303bd9581e3cbef',
    license: 'BSD-3-Clause',
    licenseFile: 'LICENSE',
    folder: 'django-6.1.4',
    extension: '.txt',
    skip: ['releases/', '_theme/'],
  },
  {
    name: 'flask',
    title: 'Flask documentation',
    version: '3.1.3',
    url: 'https://files.pythonhosted.org/packages/26/00/35d85dcce6c57fdc871f3867d465d780f302a175ea360f62533f12b27e2b/flask-3.1.3.tar.gz',
    sha256: '0ef0e52b8a9cd932855379197dd8f94047b359ca0a78695144304cb45f87c9eb',
    license: 'BSD-3-Clause',
    licenseFile: 'LICENSE.txt',
    folder: 'flask-3.1.3',
    extension: '.rst',
    skip: ['changes.rst', 'license.rst', 'contributing.rst', '_static/'],
  },
];

const target = process.argv[2];
if (!target) {
  console.error('usage: node eval/fetch-corpus.mjs <target-folder>');
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), 'dowse-corpus-'));
try {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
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
    execFileSync('tar', ['xzf', archive, '-C', work]);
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
    cpSync(join(root, source.licenseFile), join(target, source.name, 'LICENSE'));
    console.log(`${source.title} ${source.version}: ${count} files (${source.license})`);
    total += count;
  }
  console.log(`${total} files in ${target}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
