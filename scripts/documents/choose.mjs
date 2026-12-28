// Applies the rule of docs/decisions/0006-documents-and-cli.md to the output of compare.mjs.
//
//   node scripts/documents/choose.mjs results.json [more.json ...] [--markdown]
//
// With several files (one per system and Node version) a library is eligible only if it is
// eligible in every file, and its accuracy is the lowest of its accuracies. Prints the tables and
// the choice per format.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--'));
if (files.length === 0)
  throw new Error('usage: choose.mjs results.json [more.json ...] [--markdown]');
const results = files.map((f) => ({
  file: path.basename(f),
  ...JSON.parse(readFileSync(f, 'utf8')),
}));

const REGISTRY_ONLY = new Set(['registry.npmjs.org']);
const mib = (bytes) => `${(bytes / 1048576).toFixed(1)} MiB`;
const pct = (x) => `${(x * 100).toFixed(1)}%`;

/** Why a candidate is not eligible in one results file. Empty when it is. */
function problems(c) {
  const i = c.install;
  const list = [];
  if (i.exitCode !== 0) list.push('npm install failed');
  if (i.licensesNotAllowed.length > 0) list.push(`license (a): ${i.licensesNotAllowed.join('; ')}`);
  if (i.packagesWithInstallScripts.length > 0)
    list.push(`install script (b): ${i.packagesWithInstallScripts.join('; ')}`);
  if (i.packagesWithBindingGyp.length > 0)
    list.push(`binding.gyp (b): ${i.packagesWithBindingGyp.join(', ')}`);
  if (i.hosts.some((h) => !REGISTRY_ONLY.has(h)))
    list.push(`contacted ${i.hosts.filter((h) => !REGISTRY_ONLY.has(h)).join(', ')} (b)`);
  if (i.auditHighOrCritical !== 0) list.push(`audit (e): ${i.auditHighOrCritical ?? 'unknown'}`);
  const failed = Object.entries(c.documents).filter(([, d]) => d.error);
  if (failed.length > 0) list.push(`failed on ${failed.map(([n]) => n).join(', ')} (d)`);
  return list;
}

const names = [...new Set(results.flatMap((r) => Object.keys(r.candidates)))];
const summary = names.map((name) => {
  const per = results.map((r) => ({ run: r, c: r.candidates[name] })).filter((x) => x.c);
  return {
    name,
    format: per[0].c.format,
    problems: [...new Set(per.flatMap((x) => problems(x.c).map((p) => `${p} [${x.run.file}]`)))],
    accuracy: Math.min(...per.map((x) => x.c.accuracy)),
    installedBytes: Math.max(...per.map((x) => x.c.install.installedBytes)),
    packages: Math.max(...per.map((x) => x.c.install.packages)),
    msPerPage: per[0].c.msPerPage,
    peakMiB: per[0].c.longPdfPeakRssMiB,
  };
});

const md = args.includes('--markdown');
const row = (cells) => (md ? `| ${cells.join(' | ')} |` : cells.join('  '));
console.log(
  row([
    'Library',
    'Format',
    'Eligible',
    'Accuracy',
    'Installed size',
    'Packages',
    'ms per page',
    'Peak memory (60 pages)',
  ]),
);
if (md) console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
for (const s of summary) {
  console.log(
    row([
      s.name,
      s.format,
      s.problems.length === 0 ? 'yes' : 'no',
      pct(s.accuracy),
      mib(s.installedBytes),
      String(s.packages),
      s.msPerPage === null ? '-' : s.msPerPage.toFixed(2),
      s.peakMiB === null ? '-' : `${s.peakMiB.toFixed(0)} MiB`,
    ]),
  );
}
console.log('');
for (const s of summary.filter((x) => x.problems.length > 0))
  console.log(`not eligible: ${s.name}: ${s.problems.join(' | ')}`);

for (const format of ['pdf', 'docx']) {
  const eligible = summary.filter((s) => s.format === format && s.problems.length === 0);
  if (eligible.length === 0) {
    console.log(`\n${format}: no eligible library; the rule does not choose`);
    continue;
  }
  const best = Math.max(...eligible.map((s) => s.accuracy));
  const close = eligible.filter((s) => best - s.accuracy <= 0.01 + 1e-9);
  close.sort((a, b) => a.installedBytes - b.installedBytes || a.packages - b.packages);
  const [pick, second] = close;
  const tie =
    second && pick.installedBytes === second.installedBytes && pick.packages === second.packages;
  console.log(
    `\n${format}: best accuracy ${pct(best)}; within one point: ${close.map((s) => s.name).join(', ')}; ` +
      (tie ? 'tied on size and packages: the rule does not choose' : `chosen: ${pick.name}`),
  );
}
