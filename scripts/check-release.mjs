// Fails unless the tag is exactly "v" plus the version in package.json.
//
//   node scripts/check-release.mjs v0.1.0        (or GITHUB_REF_NAME in the environment)
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Returns null when the tag matches the version, otherwise a message saying why not. */
export function tagProblem(tag, version) {
  if (typeof tag !== 'string' || tag === '') return 'no tag name was given';
  if (typeof version !== 'string' || version === '') return 'package.json has no version';
  const expected = `v${version}`;
  if (tag === expected) return null;
  return `the tag is '${tag}' but package.json says version ${version}, so the tag must be exactly '${expected}'`;
}

function main() {
  const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME;
  const pkg = JSON.parse(
    readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'),
  );
  const problem = tagProblem(tag, pkg.version);
  if (problem) {
    console.error(`check-release: ${problem}`);
    process.exit(1);
  }
  console.log(`check-release: ${tag} matches package.json version ${pkg.version}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) main();
