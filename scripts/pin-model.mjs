// Prints the manifest entries for src/model/manifest.ts from the Hugging Face file metadata,
// then downloads every file itself and checks the metadata against its own measurements.
//
//   node scripts/pin-model.mjs <repo> <revision> <file>...
//
// For files stored with Git LFS the metadata carries the sha256 of the content. Small files are
// plain Git blobs, whose metadata is a sha1 over "blob <size>\0<content>"; for those the script
// checks that sha1 against the download and records the sha256 it computed itself.
// Needs network access. Not part of the published package.
import { createHash } from 'node:crypto';

const [repo, revision, ...files] = process.argv.slice(2);
if (!repo || !revision || files.length === 0) {
  console.error('usage: node scripts/pin-model.mjs <repo> <revision> <file>...');
  process.exit(2);
}

const treeUrl = `https://huggingface.co/api/models/${repo}/tree/${revision}?recursive=1`;
const tree = await (await fetch(treeUrl)).json();
const byPath = new Map(tree.map((entry) => [entry.path, entry]));

const out = [];
for (const file of files) {
  const meta = byPath.get(file);
  if (!meta) throw new Error(`${file} is not in ${repo}@${revision}`);
  const response = await fetch(`https://huggingface.co/${repo}/resolve/${revision}/${file}`);
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash('sha256').update(data).digest('hex');
  if (meta.size !== data.length) throw new Error(`${file}: size ${meta.size} != ${data.length}`);
  if (meta.lfs) {
    if (meta.lfs.oid !== sha256)
      throw new Error(`${file}: LFS sha256 ${meta.lfs.oid} != ${sha256}`);
  } else {
    const blob = createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
    if (blob !== meta.oid) throw new Error(`${file}: git blob ${meta.oid} != ${blob}`);
  }
  out.push({
    path: file,
    size: data.length,
    sha256,
    source: meta.lfs ? 'lfs-metadata' : 'git-blob',
  });
  console.error(`checked ${file} (${meta.lfs ? 'LFS sha256 matches' : 'git blob sha1 matches'})`);
}
console.log(JSON.stringify({ repo, revision, files: out }, null, 2));
