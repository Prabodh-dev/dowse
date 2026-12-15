# 0001: Phase 0 spike

Status: proposed. Linux numbers are measured; Windows and macOS numbers are still to come from the `Spike` workflow.

## Correction

The first version of this record said that `better-sqlite3` needs no compiler. That had only been shown on Linux, in a scratch install with install scripts disabled (`pnpm add --ignore-scripts`). It was never shown for the install the spike scripts actually use. The cause was a mistake of mine: `spikes/package.json` still listed `better-sqlite3` in `pnpm.onlyBuiltDependencies`, so a normal `pnpm install --frozen-lockfile` ran `node-gyp rebuild` for it. The edit that was meant to remove it silently did not apply. The first `Spike` workflow run therefore compiled it from source on Ubuntu and macOS and failed on Windows, where no Visual Studio was found.

Fixed since then: no dependency in `spikes/` is allowed to run build scripts (`onnxruntime-node` also works without its install step, which only unpacks extra GPU provider libraries; the CPU binding ships inside the package). The SQLite probe now records which native file was loaded (`loadedFrom`, `loadedFile`, `buildDirPresent`), both for the scratch install and for the frozen install in `spikes/`. The workflow checks that no `build/` folder exists after install, and each run uploads only the files it wrote. Windows and macOS results in this record come from the rerun after this fix, not from the first run. Until those files are added to `spikes/results/`, the Windows and macOS rows are missing and "no compiler needed" holds for Linux only.

## Question

Before building anything, three choices decide the shape of dowse:

1. Which small embedding model should be the default, and can it run fast enough on a plain CPU, fully offline, in Node.js?
2. Is brute-force vector search enough for the first versions, and at what number of vectors does it stop being comfortable (top-10 p50 above 50 ms) so that an approximate index such as HNSW is really needed?
3. Which SQLite binding should store chunks and keyword (FTS5) data: `better-sqlite3` or the built-in `node:sqlite`, on the Node 22 versions we want to support?

## Method

Everything here comes from scripts in `spikes/` and raw JSON files in `spikes/results/`. The tables below are generated from those files by `spikes/report.mjs`; nothing in them was typed by hand.

Why a separate `spikes/package.json` with its own lockfile: the spike needs `@huggingface/transformers` (which pulls in the ONNX runtime) and two native SQLite bindings. Keeping them out of the root package means the root install, `pnpm audit --prod` and the published tarball stay free of them while the decision is open. The cost is a second lockfile that the root lockfile test does not cover. The folder is not a pnpm workspace, so `pnpm install` at the root never touches it.

### A. Embeddings

- Library: `@huggingface/transformers` (transformers.js) rather than raw `onnxruntime-node`. It bundles tokenisation, pooling and normalisation, which would otherwise be code we write and test ourselves, and it runs the same ONNX runtime underneath. A raw runtime would be lighter but only makes sense once the model choice is settled.
- Models: `Xenova/all-MiniLM-L6-v2` (mean pooling) and `Xenova/bge-small-en-v1.5` (CLS pooling), both 384 dimensions, each in `fp32` and `q8` (quantised) form.
- Every case runs in its own process (`spikes/embed-case.mjs`) so peak memory (maxRSS) belongs to that case. The model cache is wiped before each download so the download time is real.
- Download and first load: network on. Everything else: network disabled in the library (`allowRemoteModels = false`), which also shows that a cached model loads offline.
- Cold load is the first load in a fresh process with files on local disk; warm load is a second load of the same model in the same process. The OS page cache is not dropped, so "cold" means cold process, not cold disk.
- Throughput: 96 timed chunks (after 8 warm-up chunks) of synthetic text, 200 words each, truncated at 256 tokens, batch size 8. The text is generated from seeded sentence templates (`spikes/make-corpus.mjs`), so it has realistic length but no meaning. Throughput depends on token count, not meaning.
- Single thread: one ONNX session with one intra-op thread. Workers: four `worker_threads`, each with its own single-threaded session; model load time is excluded and the shards are split evenly.
- Quality: a tiny hand-written check (12 documents, 12 paraphrased queries, `spikes/data/quality.json`). It is only a sanity check. Both models score 12 of 12, so it cannot tell them apart. A second check compares fp32 and q8 vectors for the same 32 chunks by cosine similarity.

### B. Brute-force search

`spikes/vector-search.mjs`: seeded random unit vectors of 384 `Float32Array` dimensions in one flat buffer, dot-product scan (equal to cosine for unit vectors), top-10 kept in a small list. 200 timed queries after 10 warm-up queries per size. The worker variant splits the same shared buffer across four `worker_threads` and merges the partial top-10s; the script checks that it returns the same top-10 as the single scan. Sizes: 10k, 25k, 50k, 75k, 100k and 500k (the extra sizes pin down the 50 ms threshold).

### C. SQLite

`spikes/sqlite-install-probe.mjs` installs `better-sqlite3` into a scratch folder with install scripts disabled (so only the prebuilt binary shipped in the package can work, with no compiler), opens a database and checks FTS5. It records which native file was loaded (`prebuilds/` or `build/`), and repeats the check for the frozen install in `spikes/`. It also checks `node:sqlite` with and without `--experimental-sqlite`. On Linux it was run against every Node 22 minor from 22.4.1 to 22.23.5. `spikes/sqlite.mjs` then runs identical work through both bindings: 100,000 rows (id, path, 30-word text and a 1536-byte BLOB) inserted in one transaction into a plain table and into an FTS5 table, then 300 FTS5 `MATCH` queries (`ORDER BY rank LIMIT 10`).

## Results

Produced by `node spikes/report.mjs --write`. Do not edit by hand.

<!-- prettier-ignore-start -->
<!-- results:start -->

Result files read: `spikes/results/linux-embeddings.json`, `spikes/results/linux-sqlite-install-node22.10.0.json`, `spikes/results/linux-sqlite-install-node22.11.0.json`, `spikes/results/linux-sqlite-install-node22.12.0.json`, `spikes/results/linux-sqlite-install-node22.13.1.json`, `spikes/results/linux-sqlite-install-node22.14.0.json`, `spikes/results/linux-sqlite-install-node22.15.1.json`, `spikes/results/linux-sqlite-install-node22.16.0.json`, `spikes/results/linux-sqlite-install-node22.17.1.json`, `spikes/results/linux-sqlite-install-node22.18.0.json`, `spikes/results/linux-sqlite-install-node22.19.0.json`, `spikes/results/linux-sqlite-install-node22.20.0.json`, `spikes/results/linux-sqlite-install-node22.21.1.json`, `spikes/results/linux-sqlite-install-node22.22.3.json`, `spikes/results/linux-sqlite-install-node22.23.5.json`, `spikes/results/linux-sqlite-install-node22.4.1.json`, `spikes/results/linux-sqlite-install-node22.5.1.json`, `spikes/results/linux-sqlite-install-node22.6.0.json`, `spikes/results/linux-sqlite-install-node22.7.0.json`, `spikes/results/linux-sqlite-install-node22.8.0.json`, `spikes/results/linux-sqlite-install-node22.9.0.json`, `spikes/results/linux-sqlite-node22.23.5.json`, `spikes/results/linux-vector-search.json`.

#### A. Embeddings on CPU: linux

Machine: linux/x64, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 logical cores, 16087 MiB RAM, Node v22.23.5.

| Model | dtype | Disk (MiB) | Download + first load (ms) | Cold load (ms) | Warm load (ms) | 1 thread (chunks/s) | Workers (chunks/s) | Peak RSS 1 thread (MiB) | Peak RSS workers (MiB) | Offline load | Tiny check (top-1 of 12) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all-MiniLM-L6-v2 | fp32 | 86.9 | 4645 | 224 | 186 | 15.46 | 51.5 (4 workers) | 499.4 | 1467 | works | 12/12 |
| all-MiniLM-L6-v2 | q8 | 22.6 | 2300 | 142 | 117 | 32.33 | 98.29 (4 workers) | 357 | 970.8 | works | 12/12 |
| bge-small-en-v1.5 | fp32 | 127.6 | 6366 | 467 | 372 | 7.28 | 22.96 (4 workers) | 591.8 | 1667.7 | works | 12/12 |
| bge-small-en-v1.5 | q8 | 33.1 | 2506 | 252 | 255 | 15.89 | 47.47 (4 workers) | 358.8 | 1051.7 | works | 12/12 |

Corpus: 96 timed synthetic chunks of 200 words, mean 261.4 tokens over 104 chunks, 92 of them above the 256-token cap and therefore truncated. Batch size 8.

Quantised (q8) versus full precision (fp32) vectors for the same 32 chunks:

| Model | Mean cosine fp32 vs q8 | Min cosine fp32 vs q8 |
| --- | --- | --- |
| all-MiniLM-L6-v2 | 0.992 | 0.9897 |
| bge-small-en-v1.5 | 0.9971 | 0.9964 |

#### B. Brute-force top-10 search: linux

Machine: linux/x64, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 logical cores, 16087 MiB RAM, Node v22.23.5.

| Vectors | Data (MiB) | Main thread p50 (ms) | Main thread p99 (ms) | Workers p50 (ms) | Workers p99 (ms) | Workers | Same top-10 | Peak RSS after run (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10,000 | 14.6 | 6.733 | 10.651 | 3.194 | 5.869 | 4 | yes | 147.9 |
| 25,000 | 36.6 | 17.621 | 32.357 | 8.921 | 11.819 | 4 | yes | 178.9 |
| 50,000 | 73.2 | 36.019 | 63.622 | 15.093 | 24.88 | 4 | yes | 257.8 |
| 75,000 | 109.9 | 52.248 | 79.05 | 23.635 | 29.385 | 4 | yes | 365.5 |
| 100,000 | 146.5 | 69.022 | 106.888 | 24.723 | 39.034 | 4 | yes | 511.3 |
| 500,000 | 732.4 | 363.166 | 553.867 | 143.12 | 186.107 | 4 | yes | 1180.2 |

200 queries per cell after warm-up. Largest tested size with main-thread p50 at or under 50 ms: 50,000.

#### C. SQLite: which Node 22 versions work

Platform linux. "bs3" is better-sqlite3 13.2.0, installed with install scripts disabled (prebuilt binary only, no compiler).

| Node | bs3 installs | bs3 opens a database (scratch install, scripts off) | bs3 native file, frozen install | node:sqlite without flag | node:sqlite with --experimental-sqlite | node:sqlite SQLite / FTS5 |
| --- | --- | --- | --- | --- | --- | --- |
| v22.4.1 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | rejected (unknown option) | not measured |
| v22.5.1 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.6.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.7.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.8.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.9.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.10.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.11.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.12.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.13.1 | yes | no (SIGSEGV) | does not load (SIGSEGV) | loads, but FTS5 missing | accepted | no |
| v22.14.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | loads, but FTS5 missing | accepted | no |
| v22.15.1 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | loads, but FTS5 missing | accepted | no |
| v22.16.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.49.1 / yes |
| v22.17.1 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.50.0 / yes |
| v22.18.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.50.2 / yes |
| v22.19.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.50.4 / yes |
| v22.20.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.50.4 / yes |
| v22.21.1 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.50.4 / yes |
| v22.22.3 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.51.3 / yes |
| v22.23.5 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.54.1 / yes |

#### C. SQLite speed: linux, Node v22.23.5

Machine: linux/x64, Intel(R) Xeon(R) Processor @ 2.10GHz, 4 logical cores, 16087 MiB RAM, Node v22.23.5. 100,000 rows (id, path, 30-word text, 1536-byte BLOB (384 float32)); WAL, synchronous=NORMAL, one transaction per insert batch.

| Binding | SQLite | FTS5 | Insert plain table (ms) | Insert FTS5 table (ms) | FTS5 query p50 (ms) | FTS5 query p99 (ms) | DB file (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| better-sqlite3 | 3.54.1 | yes | 851 | 1502 | 0.27 | 55.719 | 231.1 |
| node:sqlite | 3.54.1 | yes | 918 | 1352 | 0.245 | 65.167 | 231.1 |

Warnings seen in-process: `ExperimentalWarning: SQLite is an experimental feature and might change at any time`.

<!-- results:end -->
<!-- prettier-ignore-end -->

## What could not be measured

- Windows and macOS: nothing. The sandbox is Linux only. The `Spike` workflow runs the same scripts on `ubuntu-latest`, `windows-latest` and `macos-latest`; once it has run, add its JSON files to `spikes/results/` and re-run the report. Until then every claim below about Windows and macOS is open, including whether `better-sqlite3` loads from its prebuilt binary there and whether any compiler is needed.
- All numbers come from one Linux virtual machine with 4 logical cores. GitHub-hosted runners will differ. Compare ratios, not absolute values.
- True cold-disk load time. The page cache cannot be dropped from an unprivileged script.
- Download time is not a property of the models: it was measured through the sandbox's network proxy.
- Real retrieval quality. The 12-document check is too small to separate the two models. Any statement that one model retrieves better than the other would be unmeasured here.
- Offline use was shown by loading from the local cache with remote loading disabled in the library. It was not shown with the network physically cut, and outbound traffic was not inspected.
- Peak memory for the worker case is the maxRSS of the whole process, with all four workers inside it.
- HNSW itself was not built or measured. Neither were SIMD or WebAssembly scans. The "when is an index needed" answer is for the plain JavaScript scan used here.
- `better-sqlite3` built from source (the compiler path) was not measured. `node:sqlite` with FTS5 was not checked on Node 22.5 to 22.12 (the probe only checks the no-flag path, which does not load there).
- Why `better-sqlite3` 13.2.0 crashes on Node 22.13.1 and older was not investigated. The probe only records the signal.
- Earlier Linux runs saw a `build/` folder with a Makefile and no binary inside `better-sqlite3` after a normal install. That was the stale allowlist entry described in the correction above, not an unexplained pnpm behaviour. After the fix, no `build/` folder appears.
- Peak memory and size of the ONNX runtime packages on disk. The install log showed the runtime unpacking extra provider libraries on Linux; I did not measure their size.

## Recommendation for Phase 1

### SQLite binding: `better-sqlite3`

- Both bindings had FTS5 and similar speed on the Linux machine (insert and query numbers in the table are close, with differences small enough that I would not choose on them).
- `node:sqlite` is still experimental: it prints an `ExperimentalWarning` on every run, needs `--experimental-sqlite` before Node 22.13, and its bundled SQLite had no FTS5 on 22.13.1, 22.14.0 and 22.15.1. FTS5 appears from 22.16.0. That would force a higher Node floor for a feature we want from day one, and a CLI that prints a warning on every command is a poor first impression.
- `better-sqlite3` 13.2.0 opened a database from its prebuilt binary, with FTS5, on Linux on 22.14.0 and later, in a scratch install with install scripts disabled. That is the only evidence so far that no compiler is needed, and it covers Linux only (see the correction).
- Its risk is the opposite one: it segfaulted on every Node 22 version below 22.14.0 that I tried. So whichever binding is chosen, `engines` must go above plain `>=22`. For `better-sqlite3` the measured floor on Linux is 22.14.0. Windows and macOS need the workflow before this is final.
- Keep the storage layer behind a small interface so the binding can be swapped if `node:sqlite` becomes stable and cheaper to ship.

### Default embedding model: `all-MiniLM-L6-v2`, quantised (q8)

- It is the smaller and faster option in every row of the table: smaller on disk, faster to load, and roughly twice the single-thread throughput of `bge-small-en-v1.5` in the same dtype. Indexing speed will be the first thing users feel, so this matters.
- q8 is about twice as fast as fp32 and several times smaller on disk. fp32 and q8 vectors were very close by cosine similarity (see the drift table), so q8 looks safe, but this is similarity to fp32, not retrieval quality.
- The honest gap is quality. The tiny check does not separate the models, so the choice rests on size and speed, not on retrieval results. `bge-small-en-v1.5` is a plausible "better quality, slower" option and should stay selectable. Phase 1 should add a real evaluation (a few hundred real queries over real files) before the default is locked.
- Both models are English-oriented. People with non-English files will need a multilingual model later. That is a product question, not a spike result.
- Offline use works after the first download. dowse should download once on an explicit command and never silently.

### Brute force is enough for now

- On the Linux machine the single-thread scan stayed under 50 ms at the median up to 50,000 vectors and went over it by 75,000 (see the table). With four workers it was still well under 50 ms at 100,000 and was over it at 500,000; the crossover lies between and was not pinned down.
- A realistic personal collection (tens of thousands of chunks) sits on the comfortable side. Indexing cost is the bigger problem: at the measured single-thread rate, embedding 100,000 chunks takes the better part of an hour, and with four workers a fraction of that (simple arithmetic from the table).
- Start with a flat `Float32Array` scan, move it to workers when the index grows past roughly the single-thread limit, and plan HNSW only when real collections go past the worker limit. Memory is the second limit: the 500k case held about 730 MiB of vectors alone (the table lists the exact size).
- Re-measure on Windows and macOS runners before treating any threshold as universal.

### Risks found

1. `engines: ">=22"` is too loose for either SQLite option. Pick a floor from the table once Windows and macOS results exist.
2. `better-sqlite3` segfaults on older Node 22.x. A user on an old 22.x would see a crash, not an error message, so the CLI should check the Node version before loading it.
3. The ONNX runtime is a heavy native dependency, and its install step does extra work on Linux. Installing dowse will be noticeably heavier than a pure JavaScript tool.
4. Everything model-related is unproven on Windows and macOS.
5. Quality is unmeasured (see above).

## Reproduce

```bash
cd spikes
pnpm install --frozen-lockfile
pnpm run all              # embeddings, vector search, SQLite probe, SQLite speed
pnpm run report -- --write  # refresh the results block in this file
```

The embeddings step downloads about 270 MiB of model files once into `spikes/.cache/` (ignored by git); it needs access to `huggingface.co`. If your network sends traffic through a proxy that Node's `fetch` ignores, run it with `NODE_USE_ENV_PROXY=1`. To compare Node versions, run `pnpm run sqlite-probe` under each version. To get Windows and macOS numbers, run the `Spike` workflow from the Actions tab and download its artifacts.
