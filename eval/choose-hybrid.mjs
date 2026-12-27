// Applies the rule of docs/decisions/0005-hybrid-search-and-watch.md to the result of eval/run.mjs.
//
//   node eval/choose-hybrid.mjs <w45c.eval.json> [--markdown]
//
// For every hybrid variant: MRR@10 over all queries is not worse than the better of the keyword
// system with the same word mode and the semantic system, it is not worse than semantic on the
// lexical queries, and not worse than that keyword system on the paraphrase queries. "Not worse"
// is: the upper end of the 95% paired bootstrap interval of the difference is 0 or more. Among the
// variants that pass, the best by MRR@10 over all queries wins; variants not distinguishable from
// it are tied, and the tie goes to "all words" before "any word", then k=60 before k=20 (the order
// of eval/hybrid-variants.json).
import { readFileSync } from 'node:fs';
import { pairedDifference } from './stats.mjs';

const [file, ...rest] = process.argv.slice(2);
if (!file) {
  console.error('usage: node eval/choose-hybrid.mjs <eval.json> [--markdown]');
  process.exit(2);
}
const markdown = rest.includes('--markdown');
const data = JSON.parse(readFileSync(file, 'utf8'));
const model = data.hybrid.model;
const variants = data.hybrid.variants.map((v) => ({ ...v, system: `${v.label}-${model}` }));
const SEMANTIC = `${model}-q8`;
const keywordOf = (v) => (v.words === 'all' ? 'bm25-and' : 'bm25-or');
const mrr = (system, kind) => data.aggregate[system][kind]['mrr@10'].mean;
const diff = (a, b, kind) => data.differences[`${a} minus ${b}`][kind]['mrr@10'];
const notWorse = (d) => d.ci95[1] >= 0;

const verdicts = variants.map((v) => {
  const kw = keywordOf(v);
  const better = mrr(kw, 'all') >= mrr(SEMANTIC, 'all') ? kw : SEMANTIC;
  const c1 = diff(v.system, better, 'all');
  const c2 = diff(v.system, SEMANTIC, 'lexical');
  const c3 = diff(v.system, kw, 'paraphrase');
  return {
    ...v,
    keyword: kw,
    better,
    mrrAll: mrr(v.system, 'all'),
    c1,
    c2,
    c3,
    pass: notWorse(c1) && notWorse(c2) && notWorse(c3),
  };
});
const eligible = verdicts.filter((v) => v.pass);
let selected = null;
let tied = [];
if (eligible.length > 0) {
  const best = eligible.reduce((a, b) => (b.mrrAll > a.mrrAll ? b : a));
  const perQuery = (system) => data.perQuery[system].map((row) => row['mrr@10']);
  tied = eligible.filter((v) => {
    if (v === best) return true;
    const d = pairedDifference(perQuery(v.system), perQuery(best.system));
    return d.interval[0] <= 0 && d.interval[1] >= 0;
  });
  selected = tied[0]; // the order of the variants file is the order of preference
}

const f = (x) => x.toFixed(4);
const ci = (c) => `${c.diff >= 0 ? '+' : ''}${f(c.diff)} (${f(c.ci95[0])} to ${f(c.ci95[1])})`;
if (markdown) {
  const systems = ['bm25-and', 'bm25-or', SEMANTIC, ...variants.map((v) => v.system)].filter(
    (s) => data.aggregate[s],
  );
  for (const kind of ['all', 'lexical', 'paraphrase']) {
    console.log(`\n${kind} queries (${data.aggregate[systems[0]][kind].queries})\n`);
    console.log(
      '| System | Recall@1 | Recall@5 | Recall@10 | MRR@10 |\n| --- | --- | --- | --- | --- |',
    );
    for (const s of systems) {
      const a = data.aggregate[s][kind];
      const cell = (m) => `${f(a[m].mean)} (${f(a[m].ci95[0])} to ${f(a[m].ci95[1])})`;
      console.log(
        `| ${s} | ${cell('recall@1')} | ${cell('recall@5')} | ${cell('recall@10')} | ${cell('mrr@10')} |`,
      );
    }
  }
  console.log(
    '\nThe rule, MRR@10 differences (hybrid minus the other system, paired, 95% interval)\n',
  );
  console.log(
    '| Variant | Better of keyword and semantic | 1: all queries vs better | 2: lexical vs semantic | 3: paraphrase vs keyword | Passes |\n| --- | --- | --- | --- | --- | --- |',
  );
  for (const v of verdicts) {
    console.log(
      `| ${v.label} | ${v.better} | ${ci(v.c1)} | ${ci(v.c2)} | ${ci(v.c3)} | ${v.pass ? 'yes' : 'no'} |`,
    );
  }
}
console.log(
  `\neligible: ${eligible.map((v) => v.label).join(', ') || 'none'}\ntied with the best: ${tied.map((v) => v.label).join(', ') || 'none'}\nselected: ${selected ? selected.label : 'none (hybrid does not become the default)'}`,
);
