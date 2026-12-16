# 0001: Phase 0 spike

Status: proposed. Numbers for Linux, Windows and macOS come from one run of the `Spike` workflow on GitHub-hosted runners (see "Caveats"). Older sandbox Linux files are kept, separately, in `spikes/results/sandbox-linux/`.

## Correction

The first version of this record said that `better-sqlite3` needs no compiler. That had only been shown on Linux, in a scratch install with install scripts disabled (`pnpm add --ignore-scripts`). It was never shown for the install the spike scripts actually use. The cause was a mistake of mine: `spikes/package.json` still listed `better-sqlite3` in `pnpm.onlyBuiltDependencies`, so a normal `pnpm install --frozen-lockfile` ran `node-gyp rebuild` for it. The edit that was meant to remove it silently did not apply. The first `Spike` workflow run therefore compiled it from source on Ubuntu and macOS and failed on Windows, where no Visual Studio was found.

Fixed since then: no dependency in `spikes/` is allowed to run build scripts (`onnxruntime-node` also works without its install step, which only unpacks extra GPU provider libraries; the CPU binding ships inside the package). The SQLite probe records which native file was loaded (`loadedFrom`, `loadedFile`, `buildDirPresent`), both for a scratch install and for the frozen install in `spikes/`, and the workflow fails if a `build/` folder exists after install. The results below come from the rerun after this fix. In every probe file where `better-sqlite3` loads, on Linux, Windows and macOS, `loadedFrom` is `prebuilds` and `buildDirPresent` is false, for both the scratch and the frozen install. So "no compiler needed" now holds on all three systems for the Node versions where it loads at all.

A second correction: the macOS peak-memory values in the first CI run are invalid. `process.resourceUsage().maxRSS` is in KiB on every platform, and the script wrongly treated the macOS value as bytes, so the macOS numbers came out about 1024 times too small (0.1 to 1.2 MiB). The script is fixed. The old macOS files were not edited, and the tables show those cells as "not measured (unit bug)". They need another macOS run. Linux and Windows values were never affected.

## Question

Before building anything, three choices decide the shape of dowse:

1. Which small embedding model should be the default, and can it run fast enough on a plain CPU, fully offline, in Node.js?
2. Is brute-force vector search enough for the first versions, and at what number of vectors does it stop being comfortable (top-10 p50 above 50 ms) so that an approximate index such as HNSW is really needed?
3. Which SQLite binding should store chunks and keyword (FTS5) data: `better-sqlite3` or the built-in `node:sqlite`, on the Node 22 versions we want to support?

## Method

Everything here comes from scripts in `spikes/` and raw JSON files in `spikes/results/`. The tables below are generated from those files by `spikes/report.mjs`; nothing in them was typed by hand.

Why a separate `spikes/package.json` with its own lockfile: the spike needs `@huggingface/transformers` (which pulls in the ONNX runtime) and two native SQLite bindings. Keeping them out of the root package means the root install, `pnpm audit --prod` and the published tarball stay free of them while the decision is open. The cost is a second lockfile that the root lockfile test does not cover. The folder is not a pnpm workspace, so `pnpm install` at the root never touches it.

Where the numbers come from: the `Spike` workflow ran every script on `ubuntu-latest`, `windows-latest` and `macos-latest` with Node 22 (latest 22.x, v22.23.5), and ran the SQLite probe on Node 22.5.1, 22.12.0, 22.13.1, 22.14.0 and 22.16.0 on each system. The raw files are in `spikes/results/`. So that the three systems are comparable, the earlier Linux results from the sandbox VM were moved to `spikes/results/sandbox-linux/` and are not used in the tables, except for the Node version scan (the last table), where the sandbox covers every 22.x minor from 22.4.1 to 22.23.5 on Linux and so fills the gaps between the CI versions.

### A. Embeddings

- Library: `@huggingface/transformers` (transformers.js) rather than raw `onnxruntime-node`. It bundles tokenisation, pooling and normalisation, which would otherwise be code we write and test ourselves, and it runs the same ONNX runtime underneath. A raw runtime would be lighter but only makes sense once the model choice is settled.
- Models: `Xenova/all-MiniLM-L6-v2` (mean pooling) and `Xenova/bge-small-en-v1.5` (CLS pooling), both 384 dimensions, each in `fp32` and `q8` (quantised) form.
- Every case runs in its own process (`spikes/embed-case.mjs`) so peak memory (maxRSS) belongs to that case. The model cache is wiped before each download so the download time is real.
- Download and first load: network on. Everything else: network disabled in the library (`allowRemoteModels = false`), which also shows that a cached model loads offline.
- Cold load is the first load in a fresh process with files on local disk; warm load is a second load of the same model in the same process. The OS page cache is not dropped, so "cold" means cold process, not cold disk.
- Throughput: 96 timed chunks (after 8 warm-up chunks) of synthetic text, 200 words each, truncated at 256 tokens, batch size 8. The text is generated from seeded sentence templates (`spikes/make-corpus.mjs`), so it has realistic length but no meaning. Throughput depends on token count, not meaning.
- Single thread: one ONNX session with one intra-op thread. Workers: one `worker_threads` worker per logical core up to four (four on Linux and Windows, three on macOS), each with its own single-threaded session; model load time is excluded and the shards are split evenly.
- Quality: a tiny hand-written check (12 documents, 12 paraphrased queries, `spikes/data/quality.json`). A second check compares fp32 and q8 vectors for the same 32 chunks by cosine similarity.

### B. Brute-force search

`spikes/vector-search.mjs`: seeded random unit vectors of 384 `Float32Array` dimensions in one flat buffer, dot-product scan (equal to cosine for unit vectors), top-10 kept in a small list. 200 timed queries after 10 warm-up queries per size. The worker variant splits the same shared buffer across the same number of `worker_threads` as above and merges the partial top-10s; the script checks that it returns the same top-10 as the single scan. Sizes: 10k, 25k, 50k, 75k, 100k and 500k.

### C. SQLite

`spikes/sqlite-install-probe.mjs` installs `better-sqlite3` into a scratch folder with install scripts disabled, opens a database and checks FTS5. It records which native file was loaded (`prebuilds/` or `build/`), and repeats the check for the frozen install in `spikes/`. It also checks `node:sqlite` with and without `--experimental-sqlite`. `spikes/sqlite.mjs` then runs identical work through both bindings: 100,000 rows (id, path, 30-word text and a 1536-byte BLOB) inserted in one transaction into a plain table and into an FTS5 table, then 300 FTS5 `MATCH` queries (`ORDER BY rank LIMIT 10`). Each of these runs once per system.

## Results

Generated by `node spikes/report.mjs --scan-dir spikes/results/sandbox-linux --write`. Do not edit by hand.

<!-- prettier-ignore-start -->
<!-- results:start -->

Result files read: 46 (26 from `spikes/results`, 20 from `spikes/results/sandbox-linux`).

#### A. Embeddings on CPU: darwin

Machine: darwin/arm64, Apple M1 (Virtual), 3 logical cores, 7168 MiB RAM, Node v22.23.5 (GitHub-hosted runner).

| Model | dtype | Disk (MiB) | Download + first load (ms) | Cold load (ms) | Warm load (ms) | 1 thread (chunks/s) | Workers (chunks/s) | Peak RSS 1 thread (MiB) | Peak RSS workers (MiB) | Offline load | Tiny check (top-1 of 12) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all-MiniLM-L6-v2 | fp32 | 86.9 | 2016 | 273 | 155 | 7.51 | 21.57 (3 workers) | not measured (unit bug) | not measured (unit bug) | works | 12/12 |
| all-MiniLM-L6-v2 | q8 | 22.6 | 1130 | 137 | 80 | 17.79 | 39.56 (3 workers) | not measured (unit bug) | not measured (unit bug) | works | 12/12 |
| bge-small-en-v1.5 | fp32 | 127.6 | 2218 | 295 | 217 | 3.64 | 11.18 (3 workers) | not measured (unit bug) | not measured (unit bug) | works | 12/12 |
| bge-small-en-v1.5 | q8 | 33.1 | 1254 | 236 | 144 | 8.53 | 24.3 (3 workers) | not measured (unit bug) | not measured (unit bug) | works | 12/12 |

Corpus: 96 timed synthetic chunks of 200 words, mean 261.4 tokens over 104 chunks, 92 of them above the 256-token cap and therefore truncated. Batch size 8.

Quantised (q8) versus full precision (fp32) vectors for the same 32 chunks:

| Model | Mean cosine fp32 vs q8 | Min cosine fp32 vs q8 |
| --- | --- | --- |
| all-MiniLM-L6-v2 | 0.9919 | 0.9894 |
| bge-small-en-v1.5 | 0.997 | 0.9961 |

#### A. Embeddings on CPU: linux

Machine: linux/x64, AMD EPYC 9V74 80-Core Processor, 4 logical cores, 15983 MiB RAM, Node v22.23.5 (GitHub-hosted runner).

| Model | dtype | Disk (MiB) | Download + first load (ms) | Cold load (ms) | Warm load (ms) | 1 thread (chunks/s) | Workers (chunks/s) | Peak RSS 1 thread (MiB) | Peak RSS workers (MiB) | Offline load | Tiny check (top-1 of 12) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all-MiniLM-L6-v2 | fp32 | 86.9 | 919 | 213 | 136 | 14.63 | 29.08 (4 workers) | 538.8 | 1349.2 | works | 12/12 |
| all-MiniLM-L6-v2 | q8 | 22.6 | 726 | 127 | 77 | 32.23 | 66.74 (4 workers) | 384 | 978.8 | works | 12/12 |
| bge-small-en-v1.5 | fp32 | 127.6 | 1123 | 295 | 211 | 7.54 | 15.13 (4 workers) | 654.2 | 1580.6 | works | 12/12 |
| bge-small-en-v1.5 | q8 | 33.1 | 767 | 175 | 112 | 16.81 | 34.81 (4 workers) | 385 | 1045.2 | works | 12/12 |

Corpus: 96 timed synthetic chunks of 200 words, mean 261.4 tokens over 104 chunks, 92 of them above the 256-token cap and therefore truncated. Batch size 8.

Quantised (q8) versus full precision (fp32) vectors for the same 32 chunks:

| Model | Mean cosine fp32 vs q8 | Min cosine fp32 vs q8 |
| --- | --- | --- |
| all-MiniLM-L6-v2 | 0.992 | 0.9897 |
| bge-small-en-v1.5 | 0.9971 | 0.9964 |

#### A. Embeddings on CPU: win32

Machine: win32/x64, AMD EPYC 7763 64-Core Processor                , 4 logical cores, 16379 MiB RAM, Node v22.23.5 (GitHub-hosted runner).

| Model | dtype | Disk (MiB) | Download + first load (ms) | Cold load (ms) | Warm load (ms) | 1 thread (chunks/s) | Workers (chunks/s) | Peak RSS 1 thread (MiB) | Peak RSS workers (MiB) | Offline load | Tiny check (top-1 of 12) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all-MiniLM-L6-v2 | fp32 | 86.9 | 29211 | 264 | 184 | 12.68 | 25.76 (4 workers) | 465.9 | 1226.8 | works | 12/12 |
| all-MiniLM-L6-v2 | q8 | 22.6 | 7787 | 203 | 121 | 19.1 | 39.55 (4 workers) | 327.8 | 918.5 | works | 12/12 |
| bge-small-en-v1.5 | fp32 | 127.6 | 1648 | 371 | 311 | 6.54 | 13.39 (4 workers) | 526.3 | 1457.6 | works | 12/12 |
| bge-small-en-v1.5 | q8 | 33.1 | 1033 | 289 | 216 | 9.99 | 21.2 (4 workers) | 312.7 | 947.9 | works | 12/12 |

Corpus: 96 timed synthetic chunks of 200 words, mean 261.4 tokens over 104 chunks, 92 of them above the 256-token cap and therefore truncated. Batch size 8.

Quantised (q8) versus full precision (fp32) vectors for the same 32 chunks:

| Model | Mean cosine fp32 vs q8 | Min cosine fp32 vs q8 |
| --- | --- | --- |
| all-MiniLM-L6-v2 | 0.992 | 0.9898 |
| bge-small-en-v1.5 | 0.9972 | 0.9964 |

#### B. Brute-force top-10 search: darwin

Machine: darwin/arm64, Apple M1 (Virtual), 3 logical cores, 7168 MiB RAM, Node v22.23.5 (GitHub-hosted runner).

| Vectors | Data (MiB) | Main thread p50 (ms) | Main thread p99 (ms) | Workers p50 (ms) | Workers p99 (ms) | Workers | Same top-10 | Peak RSS after run (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10,000 | 14.6 | 5.361 | 14.657 | 3.744 | 11.872 | 3 | yes | not measured (unit bug) |
| 25,000 | 36.6 | 13.836 | 24.87 | 6.36 | 10.651 | 3 | yes | not measured (unit bug) |
| 50,000 | 73.2 | 28.208 | 40.087 | 12.487 | 32.625 | 3 | yes | not measured (unit bug) |
| 75,000 | 109.9 | 42.196 | 82.066 | 17.183 | 27.461 | 3 | yes | not measured (unit bug) |
| 100,000 | 146.5 | 54.986 | 82.847 | 23.424 | 39.596 | 3 | yes | not measured (unit bug) |
| 500,000 | 732.4 | 282.773 | 422.409 | 128.147 | 207.447 | 3 | yes | not measured (unit bug) |

200 queries per cell after warm-up. Largest tested size with main-thread p50 at or under 50 ms: 75,000.

#### B. Brute-force top-10 search: linux

Machine: linux/x64, AMD EPYC 9V74 80-Core Processor, 4 logical cores, 15983 MiB RAM, Node v22.23.5 (GitHub-hosted runner).

| Vectors | Data (MiB) | Main thread p50 (ms) | Main thread p99 (ms) | Workers p50 (ms) | Workers p99 (ms) | Workers | Same top-10 | Peak RSS after run (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10,000 | 14.6 | 3.618 | 3.825 | 1.975 | 2.882 | 4 | yes | 127.9 |
| 25,000 | 36.6 | 9.018 | 9.491 | 4.661 | 6.562 | 4 | yes | 166.5 |
| 50,000 | 73.2 | 18.044 | 28.915 | 9.183 | 16.458 | 4 | yes | 241.9 |
| 75,000 | 109.9 | 27.054 | 27.982 | 13.646 | 17.336 | 4 | yes | 353 |
| 100,000 | 146.5 | 36.073 | 36.761 | 18.071 | 26.186 | 4 | yes | 499.9 |
| 500,000 | 732.4 | 180.296 | 201.678 | 89.607 | 100.124 | 4 | yes | 1185.8 |

200 queries per cell after warm-up. Largest tested size with main-thread p50 at or under 50 ms: 100,000.

#### B. Brute-force top-10 search: win32

Machine: win32/x64, AMD EPYC 7763 64-Core Processor                , 4 logical cores, 16379 MiB RAM, Node v22.23.5 (GitHub-hosted runner).

| Vectors | Data (MiB) | Main thread p50 (ms) | Main thread p99 (ms) | Workers p50 (ms) | Workers p99 (ms) | Workers | Same top-10 | Peak RSS after run (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10,000 | 14.6 | 4.365 | 5.23 | 2.326 | 4.602 | 4 | yes | 114.3 |
| 25,000 | 36.6 | 10.931 | 12.611 | 5.577 | 9.496 | 4 | yes | 151.5 |
| 50,000 | 73.2 | 21.852 | 29.156 | 10.956 | 16.656 | 4 | yes | 227.2 |
| 75,000 | 109.9 | 32.764 | 38.094 | 16.333 | 24.772 | 4 | yes | 336.7 |
| 100,000 | 146.5 | 43.722 | 54.733 | 21.685 | 33.067 | 4 | yes | 484 |
| 500,000 | 732.4 | 218.817 | 231.82 | 108.129 | 125.117 | 4 | yes | 1166.6 |

200 queries per cell after warm-up. Largest tested size with main-thread p50 at or under 50 ms: 100,000.

#### C. SQLite: which Node 22 versions work

Platform darwin, GitHub-hosted runner. "bs3" is better-sqlite3 13.2.0, installed with install scripts disabled (prebuilt binary only, no compiler).

| Node | bs3 installs | bs3 opens a database (scratch install, scripts off) | bs3 native file, frozen install | node:sqlite without flag | node:sqlite with --experimental-sqlite | node:sqlite SQLite / FTS5 |
| --- | --- | --- | --- | --- | --- | --- |
| v22.5.1 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.12.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.13.1 | yes | no (SIGSEGV) | does not load (SIGSEGV) | loads, but FTS5 missing | accepted | no |
| v22.16.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/darwin-arm64.node | works, prints ExperimentalWarning | accepted | 3.49.1 / yes |
| v22.23.5 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/darwin-arm64.node | works, prints ExperimentalWarning | accepted | 3.54.1 / yes |

Platform linux, GitHub-hosted runner. "bs3" is better-sqlite3 13.2.0, installed with install scripts disabled (prebuilt binary only, no compiler).

| Node | bs3 installs | bs3 opens a database (scratch install, scripts off) | bs3 native file, frozen install | node:sqlite without flag | node:sqlite with --experimental-sqlite | node:sqlite SQLite / FTS5 |
| --- | --- | --- | --- | --- | --- | --- |
| v22.5.1 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.12.0 | yes | no (SIGSEGV) | does not load (SIGSEGV) | module not found | accepted | not measured |
| v22.13.1 | yes | no (SIGSEGV) | does not load (SIGSEGV) | loads, but FTS5 missing | accepted | no |
| v22.14.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | loads, but FTS5 missing | accepted | no |
| v22.16.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.49.1 / yes |
| v22.23.5 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/linux-x64.node | works, prints ExperimentalWarning | accepted | 3.54.1 / yes |

Platform win32, GitHub-hosted runner. "bs3" is better-sqlite3 13.2.0, installed with install scripts disabled (prebuilt binary only, no compiler).

| Node | bs3 installs | bs3 opens a database (scratch install, scripts off) | bs3 native file, frozen install | node:sqlite without flag | node:sqlite with --experimental-sqlite | node:sqlite SQLite / FTS5 |
| --- | --- | --- | --- | --- | --- | --- |
| v22.5.1 | yes | no (crash, exit 0xC0000005) | does not load (crash, exit 0xC0000005) | module not found | accepted | not measured |
| v22.12.0 | yes | no (crash, exit 0xC0000005) | does not load (crash, exit 0xC0000005) | module not found | accepted | not measured |
| v22.13.1 | yes | no (crash, exit 0xC0000005) | does not load (crash, exit 0xC0000005) | loads, but FTS5 missing | accepted | no |
| v22.14.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/win32-x64.node | loads, but FTS5 missing | accepted | no |
| v22.16.0 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/win32-x64.node | works, prints ExperimentalWarning | accepted | 3.49.1 / yes |
| v22.23.5 | yes | yes (SQLite 3.54.1, FTS5 true, from prebuilds) | prebuilds/win32-x64.node | works, prints ExperimentalWarning | accepted | 3.54.1 / yes |

Platform linux, sandbox VM. "bs3" is better-sqlite3 13.2.0, installed with install scripts disabled (prebuilt binary only, no compiler).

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

#### C. SQLite speed: darwin, Node v22.23.5

Machine: darwin/arm64, Apple M1 (Virtual), 3 logical cores, 7168 MiB RAM, Node v22.23.5 (GitHub-hosted runner). 100,000 rows (id, path, 30-word text, 1536-byte BLOB (384 float32)); WAL, synchronous=NORMAL, one transaction per insert batch.

| Binding | SQLite | FTS5 | Insert plain table (ms) | Insert FTS5 table (ms) | FTS5 query p50 (ms) | FTS5 query p99 (ms) | DB file (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| better-sqlite3 | 3.54.1 | yes | 1275 | 1851 | 0.298 | 53.92 | 231.1 |
| node:sqlite | 3.54.1 | yes | 1463 | 1440 | 0.221 | 49.415 | 231.1 |

Warnings seen in-process: `ExperimentalWarning: SQLite is an experimental feature and might change at any time`.

#### C. SQLite speed: linux, Node v22.23.5

Machine: linux/x64, AMD EPYC 9V74 80-Core Processor, 4 logical cores, 15983 MiB RAM, Node v22.23.5 (GitHub-hosted runner). 100,000 rows (id, path, 30-word text, 1536-byte BLOB (384 float32)); WAL, synchronous=NORMAL, one transaction per insert batch.

| Binding | SQLite | FTS5 | Insert plain table (ms) | Insert FTS5 table (ms) | FTS5 query p50 (ms) | FTS5 query p99 (ms) | DB file (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| better-sqlite3 | 3.54.1 | yes | 2632 | 1304 | 0.145 | 36.233 | 231.1 |
| node:sqlite | 3.54.1 | yes | 2241 | 1372 | 0.158 | 41.046 | 231.1 |

Warnings seen in-process: `ExperimentalWarning: SQLite is an experimental feature and might change at any time`.

#### C. SQLite speed: win32, Node v22.23.5

Machine: win32/x64, AMD EPYC 7763 64-Core Processor                , 4 logical cores, 16379 MiB RAM, Node v22.23.5 (GitHub-hosted runner). 100,000 rows (id, path, 30-word text, 1536-byte BLOB (384 float32)); WAL, synchronous=NORMAL, one transaction per insert batch.

| Binding | SQLite | FTS5 | Insert plain table (ms) | Insert FTS5 table (ms) | FTS5 query p50 (ms) | FTS5 query p99 (ms) | DB file (MiB) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| better-sqlite3 | 3.54.1 | yes | 2900 | 4675 | 0.278 | 64.746 | 231.1 |
| node:sqlite | 3.54.1 | yes | 9694 | 2810 | 0.324 | 65.893 | 231.1 |

Warnings seen in-process: `ExperimentalWarning: SQLite is an experimental feature and might change at any time`.

<!-- results:end -->
<!-- prettier-ignore-end -->

## Caveats

- Every CI number comes from a single run on shared GitHub-hosted virtual machines. Neighbours on the same host change the numbers from run to run, so compare ratios and orders of magnitude, not exact values.
- The macOS runner is a virtual Apple M1 with 3 logical cores, so it runs 3 workers where Linux and Windows run 4. Worker numbers are not directly comparable across systems.
- The macOS job for Node 22.14.0 never got a runner, so there is no macOS result for 22.14.0. On macOS, `better-sqlite3` is measured as crashing on 22.5.1, 22.12.0 and 22.13.1 and as working on 22.16.0; 22.14.0 and 22.15 are unmeasured there.
- Insert timings in the SQLite speed tables are noisy. On Linux and Windows the plain-table insert is slower than the FTS5 insert for the same rows in some bindings, which cannot be a real property of SQLite. The Windows `node:sqlite` plain-table insert time looks like noise from a single run. No decision here rests on insert timings.
- The 12-document quality check scored 12 of 12 for both models in every case, so it cannot separate them. It says nothing about retrieval quality on real files.
- The 50 ms crossover for the worker scan lies between 100,000 and 500,000 vectors on all three systems. I did not measure sizes in between.
- Download times depend on each runner's network and one outlier (Windows, all-MiniLM-L6-v2 fp32) is far above its neighbours. They say nothing about the models.

## What could not be measured

- macOS peak memory: the values in the first run are invalid (see "Correction") and are shown as "not measured (unit bug)". They need another macOS run with the fixed script.
- True cold-disk load time. The page cache cannot be dropped from an unprivileged script.
- Real retrieval quality. The 12-document check is too small to separate the two models. Any statement that one model retrieves better than the other would be unmeasured here.
- Offline use was shown by loading from the local cache with remote loading disabled in the library. It was not shown with the network physically cut, and outbound traffic was not inspected.
- Peak memory for the worker case is the maxRSS of the whole process, with all workers inside it.
- HNSW itself was not built or measured. Neither were SIMD or WebAssembly scans. The "when is an index needed" answer is for the plain JavaScript scan used here.
- `better-sqlite3` built from source (the compiler path) was not measured. `node:sqlite` with FTS5 was not checked on Node 22.5 to 22.12 (the probe only checks the no-flag path, which does not load there).
- Why `better-sqlite3` 13.2.0 crashes on Node 22.13.1 and older was not investigated. The probe only records the crash.
- Peak memory and size of the ONNX runtime packages on disk.
- Languages other than English; both models are English-oriented.

## Recommendation for Phase 1

### Node floor: `engines` is `>=22.16.0`

Measured on all three systems with the frozen install (rows are the Node versions in the CI matrix; Linux also has the sandbox scan for every minor, in the last table above):

| Node                     | better-sqlite3 13.2.0 (Linux, Windows, macOS)   | node:sqlite FTS5                                                                                                 |
| ------------------------ | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 22.5.1, 22.12.0, 22.13.1 | crashes on opening a database, on all three     | not available (22.5.1 and 22.12.0 need a flag and fail without it; 22.13.1 loads without a flag but has no FTS5) |
| 22.14.0                  | works on Linux and Windows (macOS not measured) | no FTS5 (Linux, Windows)                                                                                         |
| 22.16.0                  | works on all three                              | FTS5 works on all three                                                                                          |

Below 22.16.0, either `better-sqlite3` crashes outright or `node:sqlite` has no FTS5, so no SQLite option works across the board on every Node 22 release. From 22.16.0 both work with FTS5 on Linux, Windows and macOS. The root `package.json` therefore sets `"node": ">=22.16.0"`. This is a floor based on measured results; it is not a claim that nothing newer is better.

### SQLite binding: `better-sqlite3`

- Both bindings have FTS5 and SQLite 3.54.1 on the latest Node 22, with FTS5 query p50 well under one millisecond on all three systems (see the speed tables). The differences in insert timings are within the noise described above, so speed does not decide this.
- `node:sqlite` is still experimental: it prints an `ExperimentalWarning` on every run (recorded in every speed result). A CLI that prints a warning on every command is a poor first impression and the API may change.
- `better-sqlite3` loads from its prebuilt binary on every system where it loads at all, with no compiler and no `build/` folder (`prebuilds/linux-x64.node`, `prebuilds/win32-x64.node`, `prebuilds/darwin-arm64.node`). Its risk is a native dependency; the matching risk of `node:sqlite` is an experimental API.
- With the floor at 22.16.0, `node:sqlite` is now a viable fallback. Keep the storage layer behind a small interface so the binding can be swapped if `node:sqlite` becomes stable.

### Default embedding model: `all-MiniLM-L6-v2`, quantised (q8)

- It is smaller on disk and faster than `bge-small-en-v1.5` in the same dtype on all three systems: about twice as fast with one thread, and between roughly 1.6 and 2 times as fast with workers (ratios of the table values). Indexing speed is the first thing users will feel.
- q8 is faster than fp32 on all three systems and several times smaller on disk. The cosine similarity between fp32 and q8 vectors was about 0.99 for both models on all three systems (drift table), so q8 looks safe, but this is similarity to fp32, not retrieval quality.
- The honest gap is quality. The tiny check does not separate the models, so the choice rests on size and speed. `bge-small-en-v1.5` stays selectable as a "better quality, slower" option, and Phase 1 should add a real evaluation (a few hundred real queries over real files) before the default is locked.
- Offline use works after the first download on all three systems. dowse should download once on an explicit command and never silently.
- Indexing time is the practical limit. From the single-thread and worker rates in the tables, embedding 100,000 chunks with MiniLM q8 takes tens of minutes with workers and over an hour on Windows and macOS with a single thread (simple arithmetic on the table values).

### Brute force is enough for now

- With one thread, the median stayed under 50 ms up to 100,000 vectors on Linux and Windows and up to 75,000 on macOS. With workers it stayed under 50 ms at 100,000 on all three, and was over 50 ms at 500,000 on all three. The crossover lies in between and was not pinned down.
- A realistic personal collection (tens of thousands of chunks) sits on the comfortable side.
- Start with a flat `Float32Array` scan, move it to workers when the index grows past the single-thread limit, and plan HNSW only when real collections go past the worker limit. Memory is the second limit: the 500,000-vector case held about 730 MiB of vectors alone (the table lists the exact size).

### Risks found

1. `better-sqlite3` 13.2.0 crashes (access violation or segfault) on Node 22.13.1 and older on all three systems. A user on an old 22.x would see a crash, not an error, which is why `engines` is raised. Whether a missing `engines` check is enforced depends on the package manager, so the CLI should also check the Node version itself before loading the binding.
2. The ONNX runtime is a heavy native dependency. Installing dowse will be noticeably heavier than a pure JavaScript tool.
3. Quality is unmeasured (see above).
4. macOS memory use is unmeasured until another run.

## Reproduce

```bash
cd spikes
pnpm install --frozen-lockfile
pnpm run all                # embeddings, vector search, SQLite probe, SQLite speed
pnpm run report -- --scan-dir results/sandbox-linux --write   # refresh the results block in this file
```

By default results are written to `spikes/results/`. Set `DOWSE_SPIKE_RESULTS` to write to another folder, and use `node report.mjs --dir <folder>` to build tables from it. The embeddings step downloads about 270 MiB of model files once into `spikes/.cache/` (ignored by git); it needs access to `huggingface.co`. If your network sends traffic through a proxy that Node's `fetch` ignores, run it with `NODE_USE_ENV_PROXY=1`. To compare Node versions, run `pnpm run sqlite-probe` under each version. To get fresh numbers on all three systems, run the `Spike` workflow from the Actions tab and download its `spike-all` artifact.
