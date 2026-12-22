// Applies the chunk-size rule of docs/decisions/0004-embedding-runtime-and-chunks.md to the
// results of eval/run-variants.mjs, and prints the tables used in that record.
//
//   node eval/choose-chunks.mjs <results-folder> [--markdown]
//
// Rule: among the variants with at most 2 percent of chunks over 256 tokens on the evaluation
// corpus and at most 5 percent on src/ and on tests/, take the best MRR@10 of minilm over all
// queries; then take the variant with the fewest chunks among those whose paired 95 percent
// bootstrap interval of the difference to the best one contains 0.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pairedDifference } from './stats.mjs';

const folder = process.argv[2];
const markdown = process.argv.includes('--markdown');
if (!folder) {
  console.error('usage: node eval/choose-chunks.mjs <results-folder> [--markdown]');
  process.exit(2);
}
const order = JSON.parse(readFileSync(path.join(import.meta.dirname, 'variants.json'), 'utf8')).map(
  (v) => v.label,
);
const labels = order.filter((l) => readdirSync(folder).includes(`${l}.eval.json`));
const read = (name) => JSON.parse(readFileSync(path.join(folder, name), 'utf8'));
const variants = labels.map((label) => {
  const evaluation = read(`${label}.eval.json`);
  const tokens = Object.fromEntries(read(`${label}.tokens.json`).map((t) => [t.folder, t]));
  const folders = Object.keys(tokens);
  return {
    label,
    evaluation,
    tokens,
    corpusOver: tokens[folders[0]].overLimitPercent,
    srcOver: tokens.src.overLimitPercent,
    testsOver: tokens.tests.overLimitPercent,
  };
});

for (const v of variants) {
  v.eligible = v.corpusOver <= 2 && v.srcOver <= 5 && v.testsOver <= 5;
  v.mrr = v.evaluation.perQuery['minilm-q8'].map((q) => q['mrr@10']);
}
const eligible = variants.filter((v) => v.eligible);
const meanOf = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
let chosen = null;
let best = null;
const comparison = [];
if (eligible.length > 0) {
  best = eligible.reduce((a, b) => (meanOf(b.mrr) > meanOf(a.mrr) ? b : a));
  const close = eligible.filter((v) => {
    if (v === best) return true;
    const d = pairedDifference(v.mrr, best.mrr);
    comparison.push({ label: v.label, diff: d.diff, interval: d.interval });
    return d.interval[0] <= 0 && d.interval[1] >= 0;
  });
  chosen = close.reduce((a, b) =>
    b.evaluation.indexing.chunks < a.evaluation.indexing.chunks ? b : a,
  );
}

const f = (x, n = 2) => x.toFixed(n);
const cell = (m) => `${f(m.mean)} (${f(m.ci95[0])}-${f(m.ci95[1])})`;
const rows = [];
rows.push([
  'variant',
  'settings',
  'chunks',
  'mean tokens',
  '> 256: corpus / src / tests',
  'index MiB (keyword only)',
  'index MiB (with minilm vectors)',
  'keyword index ms',
  'minilm embed s',
  'bge-small embed s',
  'eligible',
]);
for (const v of variants) {
  const e = v.evaluation;
  rows.push([
    v.label,
    e.variant.chunkerId.replace('lines:', ''),
    String(e.indexing.chunks),
    String(e.tokens?.mean ?? ''),
    `${v.corpusOver} / ${v.srcOver} / ${v.testsOver} %`,
    String(e.indexing.keywordOnlyMiB),
    String(e.embedTimes['minilm']?.indexMiB ?? ''),
    String(e.indexing.keywordIndexMs),
    String(e.embedTimes['minilm']?.seconds ?? ''),
    String(e.embedTimes['bge-small']?.seconds ?? ''),
    v.eligible ? 'yes' : 'no',
  ]);
}
const table = (rs) =>
  markdown
    ? rs
        .map(
          (r, i) => `| ${r.join(' | ')} |${i === 0 ? `\n|${r.map(() => ' --- |').join('')}` : ''}`,
        )
        .join('\n')
    : rs.map((r) => r.join('\t')).join('\n');
console.log(table(rows));

for (const kind of ['all', 'lexical', 'paraphrase']) {
  console.log(`\n${kind} queries (mean, 95 % interval)\n`);
  const r = [['variant', 'system', 'Recall@1', 'Recall@5', 'Recall@10', 'MRR@10']];
  for (const v of variants) {
    for (const system of ['bm25-and', 'bm25-or', 'minilm-q8', 'bge-small-q8']) {
      const a = v.evaluation.aggregate[system]?.[kind];
      if (!a) continue;
      r.push([
        v.label,
        system,
        cell(a['recall@1']),
        cell(a['recall@5']),
        cell(a['recall@10']),
        cell(a['mrr@10']),
      ]);
    }
  }
  console.log(table(r));
}

console.log('\nKeyword hits: lines covered by a hit (top 10 per query, any-word search)\n');
console.log(
  table([
    ['variant', 'hits', 'mean lines', 'median', 'p99', 'max', 'mean snippet chars'],
    ...variants.map((v) => {
      const s = v.evaluation.lineSpans;
      return [v.label, s.hits, s.mean, s.median, s.p99, s.max, s.meanSnippetChars].map(String);
    }),
  ]),
);

console.log('\nRule applied');
console.log(`eligible: ${eligible.map((v) => v.label).join(', ') || 'none'}`);
if (best) {
  console.log(`best MRR@10 of minilm over all queries: ${best.label} (${f(meanOf(best.mrr), 4)})`);
  for (const c of comparison) {
    console.log(
      `  ${c.label} minus ${best.label}: ${f(c.diff, 4)} (${f(c.interval[0], 4)} to ${f(c.interval[1], 4)})` +
        (c.interval[0] <= 0 && c.interval[1] >= 0 ? ' not distinguishable' : ' different'),
    );
  }
  console.log(`chosen (fewest chunks among the indistinguishable): ${chosen.label}`);
  // For information only: how the variants the rule left out compare with the chosen one.
  console.log(
    '\nNot used by the rule: every other variant minus the chosen one (MRR@10, minilm, all queries)',
  );
  for (const v of variants.filter((x) => x !== chosen)) {
    const d = pairedDifference(v.mrr, chosen.mrr);
    console.log(
      `  ${v.label}${v.eligible ? '' : ' (not eligible)'}: ${f(d.diff, 4)} (${f(d.interval[0], 4)} to ${f(d.interval[1], 4)})` +
        (d.interval[0] <= 0 && d.interval[1] >= 0 ? ' not distinguishable' : ' different'),
    );
  }
} else {
  console.log('no variant is eligible');
}
