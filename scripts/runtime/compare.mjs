// Compares the vectors and token ids of runtime options with the baseline, from the folders
// run-option.mjs wrote.
//
//   node scripts/runtime/compare.mjs <out-folder> <output.json>
//
// For every option other than `transformers` and every model: how many chunks have identical token
// ids, and the cosine similarity of the two vectors of each chunk (mean, minimum), for the
// single-thread run and the pool run.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [folder, output] = process.argv.slice(2);
if (!folder || !output) {
  console.error('usage: node scripts/runtime/compare.mjs <out-folder> <output.json>');
  process.exit(2);
}
const DIM = 384;
const vectors = (file) => {
  const buffer = readFileSync(file);
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4);
};
const report = {};
for (const option of ['onnxruntime-node', 'onnxruntime-web']) {
  for (const model of ['minilm', 'bge-small']) {
    for (const phase of ['single', 'pool']) {
      const a = path.join(folder, 'transformers', `${model}-${phase}.json.vec`);
      const b = path.join(folder, option, `${model}-${phase}.json.vec`);
      if (!existsSync(a) || !existsSync(b)) continue;
      const va = vectors(a);
      const vb = vectors(b);
      const n = va.length / DIM;
      const cosines = [];
      for (let i = 0; i < n; i++) {
        let dot = 0;
        let na = 0;
        let nb = 0;
        for (let d = 0; d < DIM; d++) {
          dot += va[i * DIM + d] * vb[i * DIM + d];
          na += va[i * DIM + d] ** 2;
          nb += vb[i * DIM + d] ** 2;
        }
        cosines.push(dot / Math.sqrt(na * nb));
      }
      const entry = {
        chunks: n,
        cosineMean: Number((cosines.reduce((x, y) => x + y, 0) / n).toFixed(6)),
        cosineMin: Number(Math.min(...cosines).toFixed(6)),
        cosineBelow0999: cosines.filter((c) => c < 0.999).length,
      };
      if (phase === 'single') {
        const ia = JSON.parse(readFileSync(`${a.replace('.vec', '')}.ids.json`, 'utf8'));
        const ib = JSON.parse(readFileSync(`${b.replace('.vec', '')}.ids.json`, 'utf8'));
        entry.tokenIdsIdentical = ia.filter((ids, i) => ids.join(',') === ib[i].join(',')).length;
        entry.tokenIdsChecked = ia.length;
      }
      (report[option] ??= {})[`${model} ${phase}`] = entry;
    }
  }
}
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
