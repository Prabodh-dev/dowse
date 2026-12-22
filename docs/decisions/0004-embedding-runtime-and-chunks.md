# 0004: The embedding runtime and the chunk size

Status: accepted. The runtime measurements were repeated on the three GitHub-hosted systems (section "CI measurements"); the `Eval` results from CI are not in yet. The two rules below ("The rule (fixed before any measurement)" in each part) and the text that explains how their words are applied were committed first, in `65d1c40`, before any measurement for them was run, and have not been changed since. The measurements, the decisions and what was not measured are in the sections that follow them. Decisions: keep Option 1 (transformers.js) and cut chunks at 45 to 72 words and at most 560 characters.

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

## Measurements

The numbers marked "sandbox" come from one Linux virtual machine (x86-64, 4 logical cores, Intel Xeon at 2.10 GHz, Node 22.23.5; Node 24.22.3 for the second offline check). The `Runtime` workflow (jobs `Runtime (ubuntu-latest)`, `Runtime (windows-latest)`, `Runtime (macos-latest)`) repeated part A on the three systems; its numbers are in "CI measurements" below. The `Eval` workflow repeats part B; its results are not in this record. Raw sandbox data: `eval/results/linux-sandbox-runtime.json` and `eval/results/linux-sandbox-variants/`.

## Part A results: the runtime

### What was measured

For each option, in a new empty folder (`scripts/runtime/run-option.mjs`): `npm install` of the option's dependencies with plain npm, recording wall time, installed size, install scripts, native addons, GPU-library files, whether `sharp` is there, and every host npm and its install scripts contacted (a preload, `scripts/runtime/trace-hosts.cjs`, wraps `http`, `https` and `fetch`). Then, with the real model files from the pinned manifests (q8): load time, and the embedding of the same 1,000 real chunks (1,000 evenly spaced chunks of the evaluation corpus, Phase 2 chunker, `scripts/runtime/make-chunks.mjs`) with one thread and with the worker pool (3 workers on this machine, one single-thread session each; median of 3 passes after a warm-up), peak resident memory of each run (`process.resourceUsage().maxRSS`), and the vectors and token ids, compared with Option 1 (`scripts/runtime/compare.mjs`). Option 2 and 3 use the same tokenizer (`@huggingface/tokenizers` 0.2.0, pure JavaScript), the same truncation to 256 tokens, the same pooling and the same normalisation code (`scripts/runtime/lib/`, with unit tests against hand-computed values in `tests/runtime-lib.test.mjs`).

### Install (sandbox, Linux x64)

npm served the registry metadata from its cache for the second and third install of the day (it does not ask again for five minutes), so the "hosts" column can miss registry requests; a repeat of Option 3 with an empty cache contacted `registry.npmjs.org` only (39 requests).

| Option                                             | Packages | Install time | node_modules | Contacted                                  | Install scripts that ran                                    | Native addons                               | GPU libraries                                                                                      | sharp |
| -------------------------------------------------- | -------- | ------------ | ------------ | ------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----- |
| 1: transformers.js 4.3.2 (onnxruntime-node 1.30.0) | 34       | 24.2 s       | 732.3 MiB    | registry.npmjs.org (70), api.nuget.org (3) | onnxruntime-node (downloads), protobufjs (prints a message) | 6 (sharp, five onnxruntime for all systems) | CUDA 259.5 MiB and TensorRT 1 MiB downloaded; DirectML and dxcompiler DLLs (74 MiB) in the package | yes   |
| 2: onnxruntime-node 1.31.1                         | 20       | 12.4 s       | 566.8 MiB    | api.nuget.org (3)                          | onnxruntime-node (downloads)                                | 5                                           | CUDA 270.9 MiB and TensorRT 1 MiB downloaded; the same DLLs in the package                         | no    |
| 3: onnxruntime-web 1.31.1                          | 12       | 1.9 s        | 150.7 MiB    | none (registry only, with an empty cache)  | protobufjs (prints a message)                               | 0                                           | none                                                                                               | no    |

The 1.31.1 install script of `onnxruntime-node` still downloads the CUDA 12 libraries from NuGet on Linux x64 by default. The only opt-out is `ONNXRUNTIME_NODE_INSTALL=skip` (or `--onnxruntime-node-install=skip`, or the npm setting `onnxruntime-node-install`), which the person running `npm install` must set; a package cannot set it for its dependencies, because the install script of a dependency reads the environment and command line of the installing process. The package itself is 307 MB unpacked because it carries the prebuilt files for Windows, macOS and Linux (x64 and arm64); `node_modules` is therefore large on every system, with or without the download.

### Vectors and token ids against Option 1 (1,000 chunks, sandbox)

| Option              | Model     | Token ids identical | Mean cosine | Minimum cosine | Chunks below 0.999 |
| ------------------- | --------- | ------------------- | ----------- | -------------- | ------------------ |
| 2: onnxruntime-node | minilm    | 999 of 1,000        | 0.99996     | 0.9900         | 8                  |
| 2: onnxruntime-node | bge-small | 999 of 1,000        | 0.99998     | 0.9921         | 8                  |
| 3: onnxruntime-web  | minilm    | 999 of 1,000        | 0.99769     | 0.9886         | 913                |
| 3: onnxruntime-web  | bge-small | 999 of 1,000        | 0.99774     | 0.9918         | 993                |

The one chunk whose ids differ (number 283) is the same for both options: it is longer than 256 tokens. transformers.js cuts it after adding the special tokens, so its last id is a word piece and the closing `[SEP]` is lost; the tokenizer package cuts the text first, as Hugging Face's `truncation=True` does, so `[SEP]` stays last. For every chunk that fits in 256 tokens the ids are identical.

All eight chunks of Option 2 below 0.999 are chunks 280 to 287, which is exactly the batch of eight that contains chunk 283; every other chunk has a cosine of 0.9999 or more. The q8 models quantize their activations per tensor at run time, so one different value in one text changes the scale used for the whole padded batch, and the other seven texts of that batch move a little too (cosine 0.993 to 0.998). The vectors of a text therefore depend slightly on the batch it is embedded in, with any runtime; the same batches are used everywhere here, so the comparison is fair. For Option 3 the same tokenizer gives vectors that are further away on almost every chunk (913 of 1,000 below 0.999 for `minilm`), so that difference comes from the WebAssembly runtime's arithmetic for the quantized model, not from tokenizing. The vectors from the worker pool have the same cosines to Option 1 as those from the single-thread run for every option.

### Speed and memory (sandbox)

Chunks per second, 1,000 real chunks, median of 3 passes for the pool (single thread: one pass). "Ratio" is the option over Option 1 in this table.

| Option | Model     | Load / pool ready | One thread | Peak RSS (one thread) | Pool (3 workers) | Ratio, pool | Peak RSS (pool) |
| ------ | --------- | ----------------- | ---------- | --------------------- | ---------------- | ----------- | --------------- |
| 1      | minilm    | 309 ms / 422 ms   | 39.1       | 326 MiB               | 124.7            | 1.00        | 838 MiB         |
| 1      | bge-small | 309 ms / 521 ms   | 24.0       | 317 MiB               | 67.9             | 1.00        | 852 MiB         |
| 2      | minilm    | 182 ms / 302 ms   | 41.7       | 284 MiB               | 117.5            | 0.94        | 724 MiB         |
| 2      | bge-small | 307 ms / 506 ms   | 19.6       | 302 MiB               | 62.2             | 0.92        | 749 MiB         |
| 3      | minilm    | 359 ms / 752 ms   | 9.6        | 423 MiB               | 28.8             | 0.23        | 846 MiB         |
| 3      | bge-small | 474 ms / 790 ms   | 5.2        | 496 MiB               | 14.5             | 0.21        | 863 MiB         |

Each cell is one run on a shared virtual machine. For scale: the Phase 2 run embedded the 18,681 chunks of the corpus with `minilm` at 162 chunks per second, and the same chunks in the chunk-size run below took 166 seconds, which is 113 per second, with a few other commands running at times. A difference of 10 to 30 percent between two cells is therefore noise. A factor of four is not.

### Works with the network blocked

`scripts/runtime/offline-check.mjs` embeds 24 chunks with one thread and with the pool for each option, with `scripts/block-network.cjs` (every connection attempt throws, also inside worker threads) and unroutable proxy variables. All three options passed on Node 22.23.5 and Node 24.22.3 (sandbox). Node 22.16.0, the oldest supported version, is what the `Runtime` workflow uses for the same check, with a second pass on Node 24; it has not run yet.

### The rule applied

|                                                                  | Option 3 (onnxruntime-web)                                                                  | Option 2 (onnxruntime-node)                                                                               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| (a) vectors match                                                | **no**: mean cosine 0.9977 and 0.9977 (needs 0.999), minimum 0.9886 for minilm (needs 0.99) | yes on the numbers (mean 0.99996, minimum 0.9900 to 0.9921, 999 of 1,000 identical ids)                   |
| (a) retrieval within noise                                       | not run: (a) already fails, and the next conditions fail too                                | not run: (c) fails                                                                                        |
| (b) throughput at least 50 % of Option 1                         | **no**: 0.21 to 0.25 (sandbox; not yet measured on windows and macos)                       | not asked (its test is at least 100 %: 0.82 to 1.07, inside the 0.9 to 1.1 band)                          |
| (c) nothing downloaded, nothing built, no GPU libraries or sharp | yes on Linux (not yet run on windows and macos)                                             | **no**: downloads 271 MiB from api.nuget.org on Linux x64, and the package holds GPU DLLs on every system |
| (d) works with the network blocked, Node 22.16 and 24            | yes on Node 22.23.5 and 24.22.3 (22.16.0 not yet run)                                       | yes on Node 22.23.5 and 24.22.3 (22.16.0 not yet run)                                                     |

The cells marked "not yet" were measured later on the three runners, see "CI measurements" below.

The rule is a conjunction: one failed condition decides the option, whatever the unmeasured ones turn out to be. Option 3 fails (a) and (b) on the one system measured; the arithmetic of a WebAssembly build does not depend on the operating system, so I do not expect the other two systems to change (a), and (b) is missed by a factor of four. Option 2 fails (c) because of what its package contains and what its install script does, which is the same on every system for the package files and on Linux x64 for the download. No condition that could change the outcome is missing, so the outcome is not "between the lines". The `Runtime` workflow will confirm the three-system numbers; if they contradict this, this record has to be revised.

### Decision: keep Option 1

The rule selects Option 1. Nothing in the embedder, `package.json` or the stored vectors changed. The cost is documented in the README, with the variable that skips the download.

What I learned that is worth keeping:

- The download cannot be avoided by choosing another backend inside transformers.js, and `onnxruntime-node` 1.31.1 behaves like 1.30.0 here.
- `onnxruntime-web` is the only option with no download and no addon (150 MiB, installs in 2 seconds), and it works in Node with worker threads. It was rejected because its quantized-model results are not the same vectors (an index built with it would not match the stored ones, and search would be a little different) and because it is four times slower, which makes a first index of a large folder four times longer. A different quantization (fp32 files, about four times larger to download) might fix the first problem; I did not try it.
- Smaller things this work found: transformers.js drops the closing `[SEP]` when it cuts a text at 256 tokens (0.3 percent of chunks); it does not change anything now.

### What changed in verify-pack

Because Option 1 stays, the assertions that would forbid the GPU libraries and `sharp` would fail by construction. `scripts/verify-pack.mjs` now asserts what is true and worth guarding, on all three systems in the `Package` jobs: nothing was compiled; only `onnxruntime-node` and `protobufjs` run an install script (a new dependency with one fails); npm contacted nothing except `registry.npmjs.org`, plus `api.nuget.org` on Linux x64 only (a request whose host the trace cannot read is reported, not failed); on Linux x64 the GPU libraries are present exactly when the NuGet request happened, and `ONNXRUNTIME_NODE_INSTALL=skip` really avoids both; `node_modules` is below 1,000 MiB (measured 760 MiB with the download and 499 MiB without on Linux; Windows and macOS were not measured, the limit only catches accidental growth); keyword-only commands load no ONNX runtime. The NOTE about the download is still printed.

### Installed size before and after

Unchanged by this decision: 760 MiB with the download and 499 MiB without on Linux x64 (verify-pack, sandbox); 732 MiB in the throwaway folder of the measurement; 28 MiB without the embedding runtime. Windows and macOS: not measured; the `Package` jobs print the size.

## Part B results: the chunk size

### Method

`eval/run-variants.mjs` runs `eval/run.mjs` once per setting in `eval/variants.json` on the 353-file corpus, with the 126 queries of `eval/queries.json` (unchanged since they were committed before the first run), and `eval/token-stats.mjs` on the corpus, `src/` and `tests/` of this repository. Token counts use the `minilm` tokenizer with no truncation. The chunk settings are "minimum words, maximum words, overlap words, maximum characters". The first variant is smaller than the current one and the current one already averages 100 tokens, so the means of 64, 128 and 192 tokens the plan asked for are covered by `w20` (67), `w40` and `w45c` (127 and 133) and `w80` (192); `w65c` (162) fills the gap. Calibration used the real tokenizer on the corpus, `src/` and `tests/` for 12 settings in all; the eligible ones are the ones that kept the over-limit share low on source code and tests. `w40` and `w45c` differ only in the character cap (780 against 560), which is the "split dense lines and code more tightly" variant: with it `tests/` goes from 20.4 to 0.8 percent over the limit and the mean grows by 5 percent.

The per-variant results come from one run each, in the sandbox, with a few other commands running at times, so the timings are indicative (embedding the corpus with `minilm` took 153 to 195 seconds across variants, with different numbers of chunks).

### Variants

| variant | settings      | chunks | mean tokens | > 256: corpus / src / tests | index MiB (keyword only) | index MiB (with minilm vectors) | keyword index ms | minilm embed s | bge-small embed s | eligible |
| ------- | ------------- | ------ | ----------- | --------------------------- | ------------------------ | ------------------------------- | ---------------- | -------------- | ----------------- | -------- |
| w20     | 20-32-6-380   | 26852  | 66.9        | 0 / 0 / 0 %                 | 9.6                      | 62.5                            | 1686             | 153.4          | 258.5             | yes      |
| w30     | 30-50-10-600  | 18681  | 100.5       | 0.3 / 0.8 / 1.1 %           | 9.6                      | 46.5                            | 1308             | 166            | 324.6             | yes      |
| w40     | 40-64-12-780  | 14913  | 126.7       | 2.2 / 3 / 20.4 %            | 9.6                      | 39.1                            | 1579             | 194.7          | 338.9             | no       |
| w45c    | 45-72-12-560  | 14178  | 133.4       | 0.6 / 1 / 0.8 %             | 9.6                      | 37.6                            | 1457             | 163.9          | 317.5             | yes      |
| w65c    | 65-105-16-600 | 12418  | 162.3       | 1.2 / 2.7 / 5.9 %           | 10                       | 34.5                            | 1530             | 164.3          | 305.7             | no       |
| w80     | 80-125-18-700 | 10490  | 191.9       | 6.3 / 5.4 / 50.8 %          | 10                       | 30.7                            | 1345             | 172.4          | 318.8             | no       |

"Keyword only" is the size of the SQLite file before any vectors; the next column adds the `minilm` vectors (384 float32 numbers, 1.5 KiB per chunk). The share over 256 tokens is of the chunks of the corpus (353 files), of this repository's `src/` and of its `tests/`.

### Retrieval, all 126 queries (mean, 95 % bootstrap interval)

| variant | system       | Recall@1         | Recall@5         | Recall@10        | MRR@10           |
| ------- | ------------ | ---------------- | ---------------- | ---------------- | ---------------- |
| w20     | bm25-and     | 0.08 (0.04-0.12) | 0.09 (0.05-0.14) | 0.09 (0.05-0.14) | 0.11 (0.06-0.16) |
| w20     | bm25-or      | 0.40 (0.32-0.47) | 0.64 (0.56-0.71) | 0.71 (0.63-0.78) | 0.58 (0.51-0.66) |
| w20     | minilm-q8    | 0.45 (0.37-0.52) | 0.75 (0.68-0.81) | 0.84 (0.79-0.89) | 0.67 (0.60-0.74) |
| w20     | bge-small-q8 | 0.43 (0.35-0.50) | 0.71 (0.64-0.78) | 0.84 (0.78-0.89) | 0.66 (0.59-0.73) |
| w30     | bm25-and     | 0.10 (0.05-0.15) | 0.13 (0.08-0.19) | 0.13 (0.08-0.19) | 0.14 (0.09-0.21) |
| w30     | bm25-or      | 0.37 (0.30-0.45) | 0.67 (0.59-0.74) | 0.74 (0.67-0.81) | 0.56 (0.49-0.64) |
| w30     | minilm-q8    | 0.44 (0.37-0.52) | 0.73 (0.66-0.80) | 0.84 (0.78-0.89) | 0.67 (0.60-0.74) |
| w30     | bge-small-q8 | 0.43 (0.35-0.50) | 0.76 (0.69-0.83) | 0.81 (0.74-0.87) | 0.67 (0.60-0.74) |
| w40     | bm25-and     | 0.13 (0.08-0.19) | 0.17 (0.11-0.23) | 0.17 (0.11-0.23) | 0.19 (0.13-0.26) |
| w40     | bm25-or      | 0.40 (0.32-0.47) | 0.63 (0.55-0.70) | 0.71 (0.63-0.78) | 0.58 (0.50-0.65) |
| w40     | minilm-q8    | 0.40 (0.33-0.48) | 0.75 (0.68-0.81) | 0.82 (0.76-0.88) | 0.66 (0.59-0.72) |
| w40     | bge-small-q8 | 0.44 (0.36-0.52) | 0.73 (0.66-0.80) | 0.80 (0.73-0.86) | 0.66 (0.59-0.73) |
| w45c    | bm25-and     | 0.17 (0.12-0.23) | 0.22 (0.15-0.29) | 0.22 (0.15-0.29) | 0.23 (0.16-0.31) |
| w45c    | bm25-or      | 0.40 (0.32-0.47) | 0.63 (0.55-0.71) | 0.70 (0.63-0.77) | 0.58 (0.50-0.65) |
| w45c    | minilm-q8    | 0.45 (0.37-0.53) | 0.75 (0.68-0.82) | 0.83 (0.78-0.89) | 0.68 (0.61-0.74) |
| w45c    | bge-small-q8 | 0.44 (0.37-0.52) | 0.76 (0.69-0.83) | 0.81 (0.74-0.87) | 0.67 (0.60-0.74) |
| w65c    | bm25-and     | 0.13 (0.08-0.19) | 0.20 (0.14-0.27) | 0.20 (0.14-0.27) | 0.20 (0.14-0.27) |
| w65c    | bm25-or      | 0.38 (0.31-0.46) | 0.65 (0.57-0.73) | 0.71 (0.63-0.78) | 0.57 (0.49-0.64) |
| w65c    | minilm-q8    | 0.51 (0.43-0.58) | 0.77 (0.70-0.83) | 0.82 (0.76-0.88) | 0.72 (0.66-0.78) |
| w65c    | bge-small-q8 | 0.45 (0.37-0.53) | 0.79 (0.72-0.85) | 0.85 (0.79-0.90) | 0.68 (0.61-0.74) |
| w80     | bm25-and     | 0.18 (0.12-0.24) | 0.24 (0.17-0.31) | 0.24 (0.17-0.31) | 0.25 (0.18-0.33) |
| w80     | bm25-or      | 0.36 (0.29-0.44) | 0.64 (0.57-0.72) | 0.73 (0.66-0.80) | 0.57 (0.50-0.64) |
| w80     | minilm-q8    | 0.48 (0.41-0.56) | 0.75 (0.69-0.82) | 0.81 (0.74-0.87) | 0.70 (0.63-0.76) |
| w80     | bge-small-q8 | 0.44 (0.37-0.52) | 0.73 (0.66-0.80) | 0.81 (0.75-0.87) | 0.66 (0.59-0.73) |

### Retrieval, lexical queries (66)

| variant | system       | Recall@1         | Recall@5         | Recall@10        | MRR@10           |
| ------- | ------------ | ---------------- | ---------------- | ---------------- | ---------------- |
| w20     | bm25-and     | 0.14 (0.08-0.23) | 0.17 (0.10-0.27) | 0.17 (0.10-0.27) | 0.20 (0.11-0.30) |
| w20     | bm25-or      | 0.63 (0.53-0.73) | 0.94 (0.89-0.98) | 0.99 (0.98-1.00) | 0.84 (0.76-0.90) |
| w20     | minilm-q8    | 0.65 (0.54-0.74) | 0.94 (0.89-0.98) | 0.97 (0.93-1.00) | 0.85 (0.79-0.92) |
| w20     | bge-small-q8 | 0.62 (0.52-0.72) | 0.95 (0.90-0.99) | 0.98 (0.95-1.00) | 0.84 (0.77-0.91) |
| w30     | bm25-and     | 0.19 (0.11-0.28) | 0.26 (0.16-0.36) | 0.26 (0.16-0.36) | 0.28 (0.18-0.39) |
| w30     | bm25-or      | 0.59 (0.48-0.70) | 0.97 (0.94-0.99) | 0.99 (0.98-1.00) | 0.81 (0.74-0.88) |
| w30     | minilm-q8    | 0.64 (0.54-0.74) | 0.95 (0.90-0.99) | 0.98 (0.95-1.00) | 0.85 (0.78-0.91) |
| w30     | bge-small-q8 | 0.61 (0.51-0.71) | 0.98 (0.94-1.00) | 0.98 (0.95-1.00) | 0.85 (0.78-0.91) |
| w40     | bm25-and     | 0.26 (0.17-0.35) | 0.32 (0.22-0.43) | 0.32 (0.22-0.43) | 0.37 (0.26-0.48) |
| w40     | bm25-or      | 0.65 (0.54-0.75) | 0.96 (0.92-0.99) | 1.00 (1.00-1.00) | 0.86 (0.80-0.92) |
| w40     | minilm-q8    | 0.61 (0.51-0.71) | 0.95 (0.90-0.99) | 0.97 (0.92-1.00) | 0.84 (0.78-0.90) |
| w40     | bge-small-q8 | 0.67 (0.57-0.77) | 0.97 (0.93-1.00) | 0.98 (0.95-1.00) | 0.87 (0.81-0.93) |
| w45c    | bm25-and     | 0.33 (0.23-0.43) | 0.42 (0.31-0.53) | 0.42 (0.31-0.53) | 0.45 (0.33-0.57) |
| w45c    | bm25-or      | 0.62 (0.52-0.72) | 0.96 (0.92-0.99) | 0.99 (0.98-1.00) | 0.85 (0.78-0.91) |
| w45c    | minilm-q8    | 0.67 (0.57-0.77) | 0.96 (0.92-0.99) | 0.98 (0.94-1.00) | 0.86 (0.80-0.92) |
| w45c    | bge-small-q8 | 0.66 (0.56-0.76) | 0.98 (0.95-1.00) | 0.98 (0.95-1.00) | 0.88 (0.82-0.93) |
| w65c    | bm25-and     | 0.25 (0.16-0.35) | 0.39 (0.29-0.51) | 0.39 (0.29-0.51) | 0.39 (0.28-0.51) |
| w65c    | bm25-or      | 0.60 (0.49-0.70) | 0.98 (0.94-1.00) | 1.00 (1.00-1.00) | 0.84 (0.77-0.90) |
| w65c    | minilm-q8    | 0.73 (0.63-0.82) | 0.97 (0.93-1.00) | 0.98 (0.94-1.00) | 0.90 (0.84-0.95) |
| w65c    | bge-small-q8 | 0.68 (0.58-0.78) | 0.98 (0.95-1.00) | 0.98 (0.95-1.00) | 0.88 (0.82-0.94) |
| w80     | bm25-and     | 0.34 (0.24-0.44) | 0.46 (0.35-0.57) | 0.46 (0.35-0.57) | 0.49 (0.37-0.60) |
| w80     | bm25-or      | 0.58 (0.47-0.68) | 0.96 (0.92-0.99) | 1.00 (1.00-1.00) | 0.83 (0.76-0.89) |
| w80     | minilm-q8    | 0.71 (0.61-0.80) | 0.96 (0.92-0.99) | 0.98 (0.95-1.00) | 0.89 (0.83-0.94) |
| w80     | bge-small-q8 | 0.71 (0.61-0.80) | 0.98 (0.94-1.00) | 0.98 (0.95-1.00) | 0.90 (0.84-0.95) |

### Retrieval, paraphrase queries (60)

| variant | system       | Recall@1         | Recall@5         | Recall@10        | MRR@10           |
| ------- | ------------ | ---------------- | ---------------- | ---------------- | ---------------- |
| w20     | bm25-and     | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) |
| w20     | bm25-or      | 0.14 (0.07-0.22) | 0.30 (0.20-0.41) | 0.40 (0.29-0.51) | 0.31 (0.21-0.41) |
| w20     | minilm-q8    | 0.23 (0.14-0.32) | 0.54 (0.43-0.65) | 0.71 (0.61-0.80) | 0.47 (0.37-0.57) |
| w20     | bge-small-q8 | 0.21 (0.13-0.29) | 0.45 (0.34-0.56) | 0.68 (0.58-0.77) | 0.46 (0.36-0.57) |
| w30     | bm25-and     | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) |
| w30     | bm25-or      | 0.13 (0.06-0.21) | 0.33 (0.23-0.43) | 0.47 (0.36-0.58) | 0.29 (0.20-0.38) |
| w30     | minilm-q8    | 0.23 (0.14-0.32) | 0.48 (0.37-0.59) | 0.68 (0.58-0.78) | 0.48 (0.38-0.58) |
| w30     | bge-small-q8 | 0.22 (0.14-0.31) | 0.53 (0.42-0.63) | 0.61 (0.51-0.72) | 0.48 (0.38-0.59) |
| w40     | bm25-and     | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) |
| w40     | bm25-or      | 0.12 (0.06-0.19) | 0.26 (0.16-0.36) | 0.39 (0.29-0.50) | 0.27 (0.18-0.36) |
| w40     | minilm-q8    | 0.18 (0.10-0.26) | 0.52 (0.42-0.62) | 0.66 (0.57-0.76) | 0.45 (0.36-0.54) |
| w40     | bge-small-q8 | 0.18 (0.10-0.26) | 0.47 (0.37-0.58) | 0.59 (0.49-0.69) | 0.42 (0.33-0.52) |
| w45c    | bm25-and     | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) |
| w45c    | bm25-or      | 0.14 (0.07-0.23) | 0.26 (0.17-0.36) | 0.39 (0.29-0.49) | 0.28 (0.19-0.38) |
| w45c    | minilm-q8    | 0.20 (0.12-0.29) | 0.52 (0.41-0.63) | 0.68 (0.57-0.78) | 0.47 (0.37-0.57) |
| w45c    | bge-small-q8 | 0.20 (0.12-0.29) | 0.51 (0.40-0.62) | 0.61 (0.50-0.72) | 0.44 (0.34-0.54) |
| w65c    | bm25-and     | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) |
| w65c    | bm25-or      | 0.14 (0.07-0.23) | 0.30 (0.19-0.41) | 0.38 (0.28-0.49) | 0.27 (0.18-0.37) |
| w65c    | minilm-q8    | 0.26 (0.17-0.36) | 0.55 (0.44-0.66) | 0.65 (0.55-0.75) | 0.53 (0.43-0.63) |
| w65c    | bge-small-q8 | 0.20 (0.12-0.29) | 0.57 (0.45-0.67) | 0.69 (0.59-0.79) | 0.45 (0.35-0.55) |
| w80     | bm25-and     | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) |
| w80     | bm25-or      | 0.13 (0.06-0.21) | 0.29 (0.20-0.39) | 0.44 (0.34-0.55) | 0.29 (0.20-0.39) |
| w80     | minilm-q8    | 0.24 (0.15-0.33) | 0.53 (0.42-0.64) | 0.61 (0.51-0.71) | 0.49 (0.39-0.59) |
| w80     | bge-small-q8 | 0.15 (0.08-0.23) | 0.47 (0.36-0.58) | 0.63 (0.52-0.73) | 0.39 (0.30-0.49) |

### Keyword search: lines and snippets

For the top 10 chunks of every query (any-word search, 1,260 hits per variant):

| variant | hits | mean lines | median | p99 | max | mean snippet chars |
| ------- | ---- | ---------- | ------ | --- | --- | ------------------ |
| w20     | 1260 | 6          | 6      | 15  | 22  | 124                |
| w30     | 1260 | 9          | 9      | 19  | 27  | 123                |
| w40     | 1260 | 11.3       | 11     | 25  | 32  | 123                |
| w45c    | 1260 | 12         | 12     | 24  | 34  | 123                |
| w65c    | 1260 | 14.7       | 14     | 27  | 38  | 123                |
| w80     | 1260 | 17.5       | 17     | 31  | 42  | 122                |

A hit covers a few lines to a few dozen lines of the file, the first and last line are real lines of the file, and the snippet (a window of about 120 characters with the matched words marked) does not depend on the chunk size. A real check on the Flask documentation with the chosen setting (1,256 chunks): `dowse search blueprint url prefix` returned `blueprints.rst:123-136`, `blueprints.rst:203-213` and `blueprints.rst:23-29`, each with the matched words marked in the snippet; a semantic search for "how do I stop requests from a different website using my API" returned `web-security.rst:127-133` first.

### The rule applied

- Eligible (at most 2 percent over 256 tokens on the corpus, at most 5 percent on `src/` and on `tests/`): `w20`, `w30` (the settings Phase 2 used) and `w45c`. `w40` fails on the corpus (2.2 %) and on `tests/` (20.4 %), `w65c` fails on `tests/` (5.9 %), `w80` fails everywhere.
- Best MRR@10 of `minilm` over all queries among them: `w45c` (0.675).
- `w20` minus `w45c`: -0.0045 (-0.0532 to 0.0463); `w30` minus `w45c`: -0.0024 (-0.0544 to 0.0488). Neither is distinguishable from `w45c`, so the rule takes the one with the fewest chunks among them, and that is `w45c` (14,178 chunks, against 18,681 for `w30` and 26,852 for `w20`).
- For information, the variants the rule left out, minus `w45c`: `w40` -0.020 (-0.069 to 0.028), `w65c` +0.047 (-0.003 to 0.098), `w80` +0.023 (-0.031 to 0.075). None is distinguishable either. `w65c` has the best `minilm` MRR@10 of all (0.72) but 5.9 percent of the chunks of `tests/` are over the model's limit, so it is out by the rule as written.

### Decision: 45 to 72 words, 12 words of overlap, at most 560 characters

`CHUNK_SETTINGS` in `src/chunk/lines.ts` is now 45, 72, 12, 560. It keeps 0.6, 1.0 and 0.8 percent of the chunks over the model's limit on the corpus, `src/` and `tests/`, makes 24 percent fewer chunks than the Phase 2 setting (14,178 against 18,681), and an index with `minilm` vectors 19 percent smaller (37.6 MiB against 46.5), and keyword hits cover 12 lines on average instead of 9. Its retrieval quality is the same as the other two eligible settings within the noise of 126 queries. What the evidence does not show is that the size matters for semantic search: all six variants are within a few points of each other for both models, and every interval of a difference contains zero. What it does show is that dowse's own keyword search, which needs every word of the query in one chunk, gets better with bigger chunks (MRR@10 of all-words matching 0.11, 0.14, 0.23, 0.20, 0.25 for `w20`, `w30`, `w45c`, `w65c`, `w80`; the query set is mostly sentences, so these are low for every variant).

An index built with other settings is re-chunked on the next `dowse index`. The id of the chunker (`lines:45-72-12-560`) is stored in the `meta` table as before; when it differs, every file is read again, the passages are cut again, and their embeddings are made again if a model is installed. The output says so:

```
  the chunk settings changed, so every file was read again
  (its passages are cut anew, so their embeddings are made again)
```

Tests (`tests/semantic.test.ts`, "an index made with the previous chunk settings"): an index of ten files made with the previous settings (30, 50, 10, 600) and embedded is re-chunked and re-embedded to the exact number of chunks the new settings give, the message appears once and not on the run after; a re-embedding stopped after the first group of 64 resumes and embeds exactly the rest, without reading the files again.

## CI measurements

These numbers come from the `Runtime` workflow on GitHub-hosted runners, one run per system, copied from the raw result files (`eval/results/ci-runtime/<system>/`: `compare.json`, `offline-22.json`, `offline-24.json` and one `result.json` per option). Nothing here is estimated. The set is 1,000 evenly spaced chunks of the corpus, cut with the chunker of the branch at that time (45 to 72 words), so it is not the same set as the sandbox measurement above (Phase 2 chunker): it holds five chunks that reach the 256-token limit, the sandbox set one. Each cell is one run; the pool figure is the median of three passes after a warm-up. The macOS runner has 3 logical cores, so its pool has 2 workers; the others have 4 cores and 3 workers.

| Runner         | Machine                                                     | Node (install, speed) | Node (second blocked-network pass) |
| -------------- | ----------------------------------------------------------- | --------------------- | ---------------------------------- |
| ubuntu-latest  | linux x64, INTEL(R) XEON(R) PLATINUM 8573C, 4 logical cores | v22.16.0              | v24.24.0                           |
| windows-latest | win32 x64, AMD EPYC 9V74 80-Core Processor, 4 logical cores | v22.16.0              | v24.24.0                           |
| macos-latest   | darwin arm64, Apple M1 (Virtual), 3 logical cores           | v22.16.0              | v24.24.0                           |

### Install

| Runner         | Option              | Install time | node_modules | Hosts contacted (requests)                  | Downloaded beyond the registry                            | Install scripts that ran     | Native addons | sharp |
| -------------- | ------------------- | ------------ | ------------ | ------------------------------------------- | --------------------------------------------------------- | ---------------------------- | ------------- | ----- |
| ubuntu-latest  | 1: transformers.js  | 11.2 s       | 732.3 MiB    | registry.npmjs.org (116), api.nuget.org (3) | yes: CUDA 259.5 MiB (+ TensorRT 1 MiB) from api.nuget.org | onnxruntime-node, protobufjs | 6             | yes   |
| ubuntu-latest  | 2: onnxruntime-node | 7.2 s        | 566.8 MiB    | registry.npmjs.org (2), api.nuget.org (3)   | yes: CUDA 270.9 MiB (+ TensorRT 1 MiB) from api.nuget.org | onnxruntime-node             | 5             | no    |
| ubuntu-latest  | 3: onnxruntime-web  | 1.8 s        | 150.7 MiB    | registry.npmjs.org (1)                      | no                                                        | protobufjs                   | 0             | no    |
| windows-latest | 1: transformers.js  | 7.8 s        | 472.4 MiB    | registry.npmjs.org (115)                    | no                                                        | onnxruntime-node, protobufjs | 6             | yes   |
| windows-latest | 2: onnxruntime-node | 3.4 s        | 294.9 MiB    | registry.npmjs.org (2)                      | no                                                        | onnxruntime-node             | 5             | no    |
| windows-latest | 3: onnxruntime-web  | 2.6 s        | 150.7 MiB    | registry.npmjs.org (20)                     | no                                                        | protobufjs                   | 0             | no    |
| macos-latest   | 1: transformers.js  | 7.8 s        | 471.2 MiB    | registry.npmjs.org (116)                    | no                                                        | onnxruntime-node, protobufjs | 6             | yes   |
| macos-latest   | 2: onnxruntime-node | 7.5 s        | 294.9 MiB    | registry.npmjs.org (21)                     | no                                                        | onnxruntime-node             | 5             | no    |
| macos-latest   | 3: onnxruntime-web  | 3.8 s        | 150.7 MiB    | registry.npmjs.org (18)                     | no                                                        | protobufjs                   | 0             | no    |

### Vectors and token ids against option 1

The cosine is between the vector of option 1 and the vector of the option for the same chunk. The pool run gave the same figures as the single-thread run in every row.

| Runner         | Option           | Model     | Token ids identical | Mean cosine | Minimum cosine | Chunks below 0.999 |
| -------------- | ---------------- | --------- | ------------------- | ----------- | -------------- | ------------------ |
| ubuntu-latest  | onnxruntime-node | minilm    | 995 of 1000         | 0.999882    | 0.982993       | 31                 |
| ubuntu-latest  | onnxruntime-node | bge-small | 995 of 1000         | 0.99989     | 0.98631        | 32                 |
| ubuntu-latest  | onnxruntime-web  | minilm    | 995 of 1000         | 0.997543    | 0.983872       | 949                |
| ubuntu-latest  | onnxruntime-web  | bge-small | 995 of 1000         | 0.997767    | 0.985453       | 1000               |
| windows-latest | onnxruntime-node | minilm    | 995 of 1000         | 0.999882    | 0.982993       | 31                 |
| windows-latest | onnxruntime-node | bge-small | 995 of 1000         | 0.99989     | 0.98631        | 32                 |
| windows-latest | onnxruntime-web  | minilm    | 995 of 1000         | 0.997543    | 0.983872       | 949                |
| windows-latest | onnxruntime-web  | bge-small | 995 of 1000         | 0.997767    | 0.985453       | 1000               |
| macos-latest   | onnxruntime-node | minilm    | 995 of 1000         | 0.999889    | 0.985903       | 31                 |
| macos-latest   | onnxruntime-node | bge-small | 995 of 1000         | 0.999883    | 0.984268       | 32                 |
| macos-latest   | onnxruntime-web  | minilm    | 995 of 1000         | 0.998403    | 0.987288       | 727                |
| macos-latest   | onnxruntime-web  | bge-small | 995 of 1000         | 0.998035    | 0.985971       | 986                |

All chunks below 0.999 for option 2 (31 or 32 per model) lie in the four batches of eight that contain the five chunks cut at 256 tokens (checked for `minilm` on all three systems), and the ids differ for exactly those five chunks: the same cause as in the sandbox (transformers.js drops the closing `[SEP]` when it cuts, and the q8 activation scale is shared by the batch).

### Speed, load time and memory

| Runner         | Model     | Option              | Load (one thread) | Pool ready         | One thread, chunks/s | Pool, chunks/s | Pool ratio to option 1 | Peak RSS one thread | Peak RSS pool |
| -------------- | --------- | ------------------- | ----------------- | ------------------ | -------------------- | -------------- | ---------------------- | ------------------- | ------------- |
| ubuntu-latest  | minilm    | 1: transformers.js  | 258 ms            | 453 ms (3 workers) | 53                   | 116.6          | 1.00                   | 345 MiB             | 840 MiB       |
| ubuntu-latest  | minilm    | 2: onnxruntime-node | 137 ms            | 245 ms (3 workers) | 56.3                 | 127.5          | 1.09                   | 294 MiB             | 695 MiB       |
| ubuntu-latest  | minilm    | 3: onnxruntime-web  | 472 ms            | 781 ms (3 workers) | 9.5                  | 19.8           | 0.17                   | 468 MiB             | 776 MiB       |
| ubuntu-latest  | bge-small | 1: transformers.js  | 313 ms            | 521 ms (3 workers) | 28.6                 | 63.9           | 1.00                   | 338 MiB             | 848 MiB       |
| ubuntu-latest  | bge-small | 2: onnxruntime-node | 195 ms            | 338 ms (3 workers) | 29.1                 | 64.6           | 1.01                   | 315 MiB             | 733 MiB       |
| ubuntu-latest  | bge-small | 3: onnxruntime-web  | 583 ms            | 971 ms (3 workers) | 4.8                  | 10.1           | 0.16                   | 518 MiB             | 828 MiB       |
| windows-latest | minilm    | 1: transformers.js  | 491 ms            | 543 ms (3 workers) | 48                   | 99.2           | 1.00                   | 280 MiB             | 753 MiB       |
| windows-latest | minilm    | 2: onnxruntime-node | 299 ms            | 290 ms (3 workers) | 51.2                 | 104.1          | 1.05                   | 258 MiB             | 641 MiB       |
| windows-latest | minilm    | 3: onnxruntime-web  | 441 ms            | 717 ms (3 workers) | 12                   | 23             | 0.23                   | 404 MiB             | 579 MiB       |
| windows-latest | bge-small | 1: transformers.js  | 387 ms            | 637 ms (3 workers) | 25.9                 | 52.2           | 1.00                   | 295 MiB             | 737 MiB       |
| windows-latest | bge-small | 2: onnxruntime-node | 272 ms            | 432 ms (3 workers) | 26                   | 52.6           | 1.01                   | 276 MiB             | 656 MiB       |
| windows-latest | bge-small | 3: onnxruntime-web  | 698 ms            | 893 ms (3 workers) | 6.1                  | 12.5           | 0.24                   | 427 MiB             | 660 MiB       |
| macos-latest   | minilm    | 1: transformers.js  | 423 ms            | 375 ms (2 workers) | 24.6                 | 52.2           | 1.00                   | 360 MiB             | 611 MiB       |
| macos-latest   | minilm    | 2: onnxruntime-node | 327 ms            | 366 ms (2 workers) | 23                   | 51.3           | 0.98                   | 298 MiB             | 526 MiB       |
| macos-latest   | minilm    | 3: onnxruntime-web  | 481 ms            | 585 ms (2 workers) | 6.8                  | 12.2           | 0.23                   | 464 MiB             | 632 MiB       |
| macos-latest   | bge-small | 1: transformers.js  | 370 ms            | 518 ms (2 workers) | 13.9                 | 20.3           | 1.00                   | 328 MiB             | 587 MiB       |
| macos-latest   | bge-small | 2: onnxruntime-node | 430 ms            | 233 ms (2 workers) | 14.6                 | 34.3           | 1.69                   | 320 MiB             | 517 MiB       |
| macos-latest   | bge-small | 3: onnxruntime-web  | 536 ms            | 706 ms (2 workers) | 3.5                  | 6.6            | 0.33                   | 489 MiB             | 667 MiB       |

### Network blocked

Each option embedded 24 chunks with one thread and with the pool, with every network call blocked (`scripts/block-network.cjs` and unroutable proxy variables).

| Runner         | Option           | Node 22.16.0: one thread / pool | Node 24: one thread / pool |
| -------------- | ---------------- | ------------------------------- | -------------------------- |
| ubuntu-latest  | transformers     | ok / ok                         | ok / ok                    |
| ubuntu-latest  | onnxruntime-node | ok / ok                         | ok / ok                    |
| ubuntu-latest  | onnxruntime-web  | ok / ok                         | ok / ok                    |
| windows-latest | transformers     | ok / ok                         | ok / ok                    |
| windows-latest | onnxruntime-node | ok / ok                         | ok / ok                    |
| windows-latest | onnxruntime-web  | ok / ok                         | ok / ok                    |
| macos-latest   | transformers     | ok / ok                         | ok / ok                    |
| macos-latest   | onnxruntime-node | ok / ok                         | ok / ok                    |
| macos-latest   | onnxruntime-web  | ok / ok                         | ok / ok                    |

### Do the CI numbers agree with the sandbox and with the rule?

They agree with the sandbox on every condition that decides the rule, and the outcome (option 1 stays) does not change. Nothing contradicts a condition, so the rules and the decision above are unchanged.

- **Option 3 fails (a) and (b) on all three systems.** Mean cosine 0.9975 to 0.9984 (needs 0.999) and minimum 0.9839 to 0.9873 (needs 0.99). Pool throughput against option 1 is 0.17, 0.23 and 0.23 for `minilm` and 0.16, 0.24 and 0.33 for `bge-small` on ubuntu, windows and macos (needs 0.5); the sandbox gave 0.23 and 0.21. (c) holds on all three (registry only, no addon, no GPU files, no sharp) and (d) holds on all three, so it fails only on vectors and speed.
- **Option 2 fails (c) on Linux and (a) on all three.** On ubuntu the install downloaded 270.9 MiB of CUDA libraries from `api.nuget.org`, as in the sandbox. On windows and macos nothing was downloaded beyond the registry. Its pool throughput is 0.98 to 1.09 of option 1 for `minilm` and 1.01 to 1.69 for `bge-small`, so the second branch of the rule would not have been blocked by speed.
- **Differences from the sandbox to flag.**
  1. Option 2's minimum cosine is 0.983 (`minilm`) and 0.986 (`bge-small`) on ubuntu and windows and 0.986 and 0.984 on macos, under the 0.99 the rule asks for. In the sandbox it was 0.9900 and 0.9921, which passed narrowly. The mean (0.99988) is above 0.999 everywhere. The cause is the larger number of chunks cut at 256 tokens in this set (5 against 1), so (a) does not hold for option 2 on CI, as written. It did not matter for the outcome, because (c) already fails on Linux.
  2. The decision text above says option 2's package "holds GPU DLLs on every system". The DirectML and dxcompiler DLLs are in `node_modules` on all three systems, but they are not among the file name patterns the rule lists for condition (c) (`*cuda*`, `*tensorrt*`, `*providers_*`). By the rule as written, (c) fails for option 2 only on Linux x64, where the CUDA download happens; that is enough, since (c) must hold on all three.
  3. Install sizes differ by system and the sandbox only had Linux: option 1 is 732 MiB on ubuntu (the same as the sandbox) and 472 and 471 MiB on windows and macos, where nothing is downloaded and the CUDA files do not exist. Option 2 is 567, 295 and 295 MiB, option 3 is 151 MiB everywhere. Install times are not comparable with the sandbox (the sandbox installs used a warm npm cache).
  4. Speed on CI is higher than in the sandbox on ubuntu for one thread (option 1 `minilm`: 53.0 against 39.1 chunks per second) and similar for the pool (116.6 against 124.7). Windows is about 15 percent below ubuntu in the pool and macos about half (2 workers).
  5. Unexplained: on macos option 2 with `bge-small` is 1.69 times option 1 in the pool (34.3 against 20.3 chunks per second), while one thread is 14.6 against 13.9 and the passes of option 1 are 20.3, 19.4 and 23.9. The macos pool figures of option 1 also vary between passes (`minilm` 49.5 to 59.4). I read it as noise on a shared virtual machine, but I did not investigate it. It changes no condition.
- **Node versions.** Install, speed and vectors ran on Node 22.16.0, the oldest supported version; the blocked-network check ran on 22.16.0 and again on 24.24.0. All options passed on all systems, one thread and pool.

What the zips did not contain: results of the `Package` jobs (the stricter `verify-pack`), the `Model` workflow and the `Eval` workflow. They are not covered here. No file was missing from the three `Runtime` archives.

## What was not measured

- Windows and macOS for part A are now measured ("CI measurements"). Still not seen: the `Package` jobs (the stricter verify-pack, and the node_modules size ceiling of 1,000 MiB on those systems), and part B on any runner.
- The retrieval evaluation with the vectors of Option 2 or 3 was not run, because the rule decided without it. `eval/run.mjs` can run any provider through `dowse`'s own code, but the prototypes are not wired into it.
- One run per variant and per runtime option, with other work on the machine at times; no repeats, so no spread. The cells of the speed tables differ by 10 to 20 percent from run to run.
- The fp32 `minilm` model, and any other quantization, with `onnxruntime-web`.
- Corpora other than English documentation of two Python projects; 126 queries written by one person; labels at file level (see 0003).
- `src/` and `tests/` percentages are those of this repository at the time of the run.
