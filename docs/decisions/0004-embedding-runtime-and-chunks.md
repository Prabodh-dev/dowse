# 0004: The embedding runtime and the chunk size

Status: proposed. This part of the record was written and committed before any measurement for it was run. The rules below are the rules the decision was made by; the measurements and the decision are added in later commits and do not change them.

## Why this record exists

Two things from Phase 2 need to be measured again.

1. **The runtime.** `@huggingface/transformers` pulls in `onnxruntime-node`, `onnxruntime-web` and `sharp` (an image library). dowse needs none of the image or browser parts. On Linux x64 the install script of `onnxruntime-node` downloads about 260 MiB of GPU libraries that dowse never uses, and `node_modules` grows from 28 MiB to about 759 MiB. Choosing another backend inside transformers.js removes none of this, so the options are other ways of running the same model files.
2. **The chunk size.** Phase 2 cut chunks from 150 to 200 words down to 30 to 50 words because 91 percent of the old chunks were over the model's 256-token limit. The evaluation only ran with the new size, so nobody knows what the cut cost, or whether a size in between is better.

## Part A: the runtime

### Options

- **Option 1 (baseline).** Keep `@huggingface/transformers` as it is.
- **Option 2.** Drop transformers.js. Call `onnxruntime-node` directly (latest stable, 1.31.x), with `@huggingface/tokenizers` (pure JavaScript) for tokenization and our own mean or CLS pooling and L2 normalisation.
- **Option 3.** Drop transformers.js. Call `onnxruntime-web` (the WebAssembly build, stable 1.31.x) in Node.js with `worker_threads`, one single-thread session per worker like the current pool, with `@huggingface/tokenizers` and our own pooling and normalisation.

Options 2 and 3 are prototyped behind the existing `Embedder` interface. They use the same model files from the pinned manifests, the same dtype (q8), the same 256-token cap and the same pooling and query prefix as the manifests say.

### The rule (fixed before any measurement)

Choose **Option 3** if ALL are true:

- (a) its vectors match Option 1 (mean cosine at least 0.999 and minimum at least 0.99 over at least 1,000 real chunks) and the retrieval metrics on the evaluation queries are within noise of Option 1;
- (b) indexing throughput with the worker pool is at least 50 percent of Option 1 on ubuntu, windows and macos CI runners;
- (c) a plain `npm install` of the packed tarball downloads nothing at install time and builds no native addon, on all three systems, and no GPU libraries or sharp are in `node_modules`;
- (d) it works with the network blocked, on Node 22.16 and 24.

Otherwise choose **Option 2** if (a), (c) (with the same meaning) and (d) hold and its throughput is at least that of Option 1.

Otherwise keep **Option 1**, document the cost honestly in the README (including the environment variable that skips the download) and tell the maintainer.

If the numbers fall between the lines of this rule, do not pick: report both options and let the maintainer decide.

### How the words of the rule are applied (also fixed before any measurement)

- **Real chunks.** At least 1,000 chunks taken at a fixed stride from the chunks of the evaluation corpus (the same corpus and the same chunker as the retrieval evaluation), so the set is the same on every machine and for every option. Both models (`minilm`, `bge-small`) are compared.
- **Vectors match.** Cosine similarity of the vector an option produces and the vector Option 1 produces for the same chunk and model. Tokenization has to be identical first: the token ids must be identical to Option 1's on at least 1,000 chunks. A token id difference is reported separately and is not hidden inside the cosine.
- **Within noise (retrieval).** The evaluation of 126 queries is run with each option's embeddings. The paired 95 percent bootstrap interval (the same one as in 0003) of the difference option minus Option 1 for Recall@5 and MRR@10 contains 0, for all queries, for lexical and for paraphrase queries, for both models. If the vectors are the same up to rounding this holds trivially; it is still reported.
- **Throughput.** Chunks per second when embedding the fixed chunk set with the default worker count (`min(4, cpus - 1)`), on a GitHub-hosted runner of each of the three systems, median of the repeats the workflow makes. The ratio is Option 3 over Option 1 on the same runner in the same job. A runner that fails to produce a number counts as "not measured", and a rule with a missing number is "between the lines".
- **Nothing downloaded at install time.** In a throwaway directory, `npm install` of the dependencies (and, in `verify:pack`, of the packed tarball) is run with network logging; every request must go to the npm registry. Install scripts that ran are listed. A script that only prints text is allowed; a script that downloads anything, or builds anything, is not.
- **No GPU libraries or sharp.** No file named like `*cuda*`, `*tensorrt*` or `*providers_*`, and no `sharp` or `@img` folder, anywhere in `node_modules`.
- **Network blocked.** The Model workflow's blocked-network check (every network call refused) passes for the option, on Node 22.16.0 and on Node 24.
- **Between the lines.** A measured value counts as between the lines if it is within 10 percent of a threshold (a throughput ratio from 0.45 to 0.55 on any system), if an interval is too wide to say which side of a threshold it is on, or if a number the rule needs was not measured on one of the three systems.
- **Throughput of Option 2 against Option 1.** Same measurement, ratio at least 1.0, with the same "between the lines" band (0.9 to 1.1).

### What the winner replaces

The embedder implementation, `package.json` dependencies (`@huggingface/transformers`, `onnxruntime-*` and `sharp` are removed if nothing needs them), and the NOTE in `scripts/verify-pack.mjs`, which becomes assertions. The model manifests, the downloader, the `Embedder` interface, the CLI and the stored vectors stay unchanged. Existing indexes must keep working without re-embedding. If the vectors differ by more than rule (a) allows, the work stops and the maintainer is told.

## Part B: the chunk size

### Variants

- the current setting, 30 to 50 words (about 100 tokens on average, see 0003);
- at least three other settings, expressed in words or characters (the chunker must work without a tokenizer), calibrated with `eval/token-stats.mjs` and the real tokenizer so that the measured mean chunk length is about 64, 128 and 192 tokens. The current setting already averages about 100 tokens, so the 64-token variant is smaller than the current one, not larger;
- if the numbers show that very long lines or code cause most of the truncation, a variant that splits long lines and code more tightly.

### The rule (fixed before any measurement)

Among the variants that have **at most 2 percent of chunks over 256 tokens on the evaluation corpus and at most 5 percent on this repository's `src/` and on its `tests/`** (each of the two folders on its own), choose the variant with the best **MRR@10 of `minilm` q8 over all 126 queries**. `minilm` decides because it is the default model; `bge-small` and BM25 are reported next to it, and lexical and paraphrase queries are always reported separately. If two variants are within the 95 percent bootstrap interval of each other (the paired interval of the difference in MRR@10 over the same queries contains 0), take the one with fewer chunks. In practice: the variant with the best MRR@10 is found first; then the variant with the fewest chunks among those not distinguishable from it is chosen.

The queries are not added to, changed or removed. For each variant the record reports: chunk count, index size, indexing time, share of chunks over 256 tokens, and for BM25 (any word and all words), `minilm` q8 and `bge-small` q8 Recall@1, @5, @10 and MRR@10 with bootstrap intervals, split by lexical and paraphrase queries. It also checks that keyword search results still show sensible line ranges and snippets.

The winning settings are stored with the index (the chunker id in the `meta` table, as in Phase 2), so an index built with other settings is re-chunked on the next `dowse index`, with a clear message.

## Measurements, decision and what was not measured

Added in later commits of this branch.
