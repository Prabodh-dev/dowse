# Benchmarks

How fast dowse is, measured on indexes from 1,000 to 500,000 chunks. Every number in this file is written by `node bench/report.mjs` from the JSON files in [bench/results](bench/results); nothing is typed by hand. The question, the plan and the rule that decides what to build are in [docs/decisions/0007-performance-at-scale.md](docs/decisions/0007-performance-at-scale.md).

## What was measured and how

- **Fresh-process search** is the real built command (`node dist/cli.js search --mode <mode> <query>`) timed from spawn to exit, in a new process every time, after 3 discarded runs, with the operating system's file cache warm. At least 30 timed runs per size and mode, rotating through 24 queries (`bench/queries.json`: words for keyword mode, questions of the evaluation for semantic and hybrid). Median, p95, minimum and maximum; a result is marked with * when the interquartile range is above 20 percent of the median. The semantic and hybrid searches load the real model and embed the query.
- **Warm** is the same queries in one process that keeps the model, the store and the vectors loaded (`bench/warm.mjs`).
- **Phases** are the steps of one search timed one by one in a fresh process (`bench/phases.mjs`), median of 5.
- **Memory** is the peak resident set size of the process, from `process.resourceUsage().maxRSS` written at exit (`bench/rss-hook.mjs`), the same on Linux, Windows and macOS.
- **Index speed** is the real corpus (the Django 6.1.4 and Flask 3.1.3 documentation of the evaluation) indexed with the real model.
- **Watcher** latency is the time from writing a file until `dowse search --mode keyword` finds it, polling with a full search every 50 ms.
- **Install** is the packed tarball installed with plain `npm install`, with and without `ONNXRUNTIME_NODE_INSTALL=skip`, then a first run on three small files.

The steps of the phase table do not add up to the wall time of the search table: the phases are timed inside one process that calls the same functions one by one, so they leave out the command line's own start-up and the process exit. The commit in the machine table is the commit the run started from; the benchmark code was added on top of it, and the code of `dowse` itself is the same.

## Real data and derived data

The indexes of 1,000 chunks and up are **derived**. Their text is made of sentences sampled from the real chunks of the corpus, recombined into chunks of 45 to 72 words (no chunk equals a real one or another); the word frequencies are the real ones. Their vectors are the **real MiniLM vectors of the real chunks, sampled with a small seeded perturbation and renormalised to unit length**. The time of an exact scan does not depend on the values in the vectors, so the search times are valid for an index of that size; what would depend on them is the recall of an approximate index, which this file does not measure. Everything is seeded and deterministic. The index speed, the corpus size and the query embedding use real data.

## Not measured

A cold file cache (a search right after a restart), spinning disks, other embedding models, Windows and macOS above the sizes in their files, concurrent searches, searches restricted with `--path`, and PDF and Word files at scale (the indexes hold text files). `ripgrep` as a baseline was left out: its npm packages download a binary in an install script, which rule (b) of [0006](docs/decisions/0006-documents-and-cli.md) does not allow.

## Reproducing

```bash
pnpm install --frozen-lockfile
pnpm build
node bench/run.mjs --profile sandbox --label my-machine     # up to 500,000 chunks; about an hour
node bench/run.mjs --profile ci --label my-machine --sizes 1000,10000   # a short run
node bench/report.mjs                                       # rewrites this file
```

The run downloads the corpus (pinned, hashes checked) and the model (22.6 MiB). `--model-from <folder>` reuses a data folder that already holds the model. `--only search,update` skips blocks. The benchmark code is in [bench](bench) and is not part of the package.

## Machines

| File                 | System                     | CPU                                  | Cores | RAM (MiB) | Node.js  | Commit    |
| -------------------- | -------------------------- | ------------------------------------ | ----- | --------- | -------- | --------- |
| `linux-sandbox.json` | linux x64 6.18.44-fc-v5796 | Intel(R) Xeon(R) Processor @ 2.30GHz | 4     | 16,087    | v22.23.5 | `499092c` |

## The budget

A fresh-process search at most 1.0 s at the median at 100,000 chunks in hybrid and semantic mode and at 250,000 in keyword mode. "Worst median" is the highest median of the repeats of that cell.

| File            | Mode     | Budget size | Worst median at that size | Budget | First size above 1.0 s                  |
| --------------- | -------- | ----------- | ------------------------- | ------ | --------------------------------------- |
| `linux-sandbox` | keyword  | 250,000     | 93.8 ms                   | met    | not reached (largest measured: 500,000) |
| `linux-sandbox` | semantic | 100,000     | 640 ms                    | met    | 250,000                                 |
| `linux-sandbox` | hybrid   | 100,000     | 652 ms                    | met    | 250,000                                 |

## linux-sandbox

Profile `sandbox`. Values separated by " / " are the repeats of the same block, run one after the other.

### Fresh-process search time

**keyword**

| Chunks  | Median (ms) | p95 (ms) | Min (ms) | Max (ms) | Runs | Warm median (ms) |
| ------- | ----------- | -------- | -------- | -------- | ---- | ---------------- |
| 1,000   | 65.8        | 77.7     | 62.5     | 86.2     | 30   | 0.3              |
| 10,000  | 67.8        | 72.6     | 63.2     | 73.6     | 30   | 1.1              |
| 50,000  | 70.8        | 85.2     | 65.7     | 88.4     | 30   | 2.9              |
| 100,000 | 81.1        | 100      | 70.5     | 107      | 30   | 5.1              |
| 250,000 | 93.8        | 136      | 79.4     | 149      | 30   | 10.5             |
| 500,000 | 103*        | 187      | 79.2     | 204      | 30   | 17.2             |

**semantic**

| Chunks  | Median (ms) | p95 (ms) | Min (ms) | Max (ms) | Runs | Warm median (ms) |
| ------- | ----------- | -------- | -------- | -------- | ---- | ---------------- |
| 1,000   | 286         | 307      | 268      | 314      | 30   | 2.2              |
| 10,000  | 308         | 331      | 296      | 336      | 30   | 6.6              |
| 50,000  | 455         | 470      | 440      | 474      | 30   | 26.6             |
| 100,000 | 640         | 661      | 611      | 675      | 30   | 49.7             |
| 250,000 | 1238        | 1269     | 1192     | 1270     | 30   | 120              |
| 500,000 | 2131        | 2202     | 2006     | 2213     | 30   | 235              |

**hybrid**

| Chunks  | Median (ms) | p95 (ms) | Min (ms) | Max (ms) | Runs | Warm median (ms) |
| ------- | ----------- | -------- | -------- | -------- | ---- | ---------------- |
| 1,000   | 278         | 292      | 263      | 305      | 30   | 2.6              |
| 10,000  | 303         | 331      | 292      | 336      | 30   | 7.5              |
| 50,000  | 472         | 498      | 457      | 531      | 30   | 28.2             |
| 100,000 | 652         | 678      | 625      | 691      | 30   | 53.4             |
| 250,000 | 1217        | 1241     | 1195     | 1282     | 30   | 128              |
| 500,000 | 2208        | 2271     | 2130     | 2337     | 30   | 246              |

### Phases of one search (ms, median)

| Chunks  | Mode     | Process start | Imports | Model load | Query embedding | Open store | Keyword query | Read vectors | Scan | Fetch chunks | Largest          |
| ------- | -------- | ------------- | ------- | ---------- | --------------- | ---------- | ------------- | ------------ | ---- | ------------ | ---------------- |
| 1,000   | keyword  | 31.5          | 3.1     | -          | -               | 8.2        | 1.4           | -            | -    | -            | **openStore**    |
| 1,000   | semantic | 32.7          | 3.2     | 161        | 6.9             | 5.8        | -             | 3.7          | 5.7  | 0.7          | **modelLoad**    |
| 1,000   | hybrid   | 32.0          | 3.1     | 171        | 6.8             | 5.5        | 1.0           | 3.7          | 5.5  | 0.7          | **modelLoad**    |
| 10,000  | keyword  | 32.5          | 3.1     | -          | -               | 8.3        | 3.1           | -            | -    | -            | **openStore**    |
| 10,000  | semantic | 31.5          | 3.1     | 163        | 6.5             | 5.6        | -             | 33.1         | 12.9 | 0.7          | **modelLoad**    |
| 10,000  | hybrid   | 33.3          | 3.1     | 157        | 6.3             | 5.4        | 1.3           | 31.4         | 12.9 | 0.8          | **modelLoad**    |
| 50,000  | keyword  | 32.5          | 3.1     | -          | -               | 8.4        | 8.7           | -            | -    | -            | **keywordQuery** |
| 50,000  | semantic | 33.2          | 3.2     | 157        | 6.6             | 5.7        | -             | 157          | 30.3 | 0.9          | **readVectors**  |
| 50,000  | hybrid   | 34.1          | 3.2     | 162        | 6.5             | 5.7        | 1.7           | 164          | 30.4 | 0.9          | **readVectors**  |
| 100,000 | keyword  | 34.0          | 3.2     | -          | -               | 8.5        | 14.9          | -            | -    | -            | **keywordQuery** |
| 100,000 | semantic | 32.2          | 3.1     | 163        | 6.6             | 5.5        | -             | 310          | 53.2 | 1.0          | **readVectors**  |
| 100,000 | hybrid   | 33.5          | 3.2     | 161        | 6.9             | 5.7        | 5.8           | 327          | 55.0 | 0.9          | **readVectors**  |
| 250,000 | keyword  | 31.6          | 3.1     | -          | -               | 8.4        | 29.1          | -            | -    | -            | **keywordQuery** |
| 250,000 | semantic | 32.8          | 3.2     | 159        | 6.8             | 5.6        | -             | 856          | 125  | 1.0          | **readVectors**  |
| 250,000 | hybrid   | 32.7          | 3.2     | 159        | 6.7             | 5.6        | 13.4          | 834          | 126  | 1.0          | **readVectors**  |
| 500,000 | keyword  | 32.5          | 3.1     | -          | -               | 8.3        | 49.7          | -            | -    | -            | **keywordQuery** |
| 500,000 | semantic | 31.3          | 2.9     | 156        | 6.1             | 5.4        | -             | 1621         | 235  | 1.0          | **readVectors**  |
| 500,000 | hybrid   | 33.3          | 3.1     | 158        | 6.2             | 5.4        | 24.6          | 1640         | 240  | 1.0          | **readVectors**  |

### Memory and disk

| Chunks  | Database (MiB) | Bytes per chunk | Without vectors | Vector bytes per chunk | Keyword search peak (MiB) | Semantic search peak (MiB) | Hybrid search peak (MiB) | Idle watcher peak (MiB) |
| ------- | -------------- | --------------- | --------------- | ---------------------- | ------------------------- | -------------------------- | ------------------------ | ----------------------- |
| 1,000   | 2.9            | 3080            | 1028            | 1536                   | 62.2                      | 183                        | 185                      | 175                     |
| 10,000  | 27.9           | 2929            | 876             | 1536                   | 65.1                      | 205                        | 204                      | 175                     |
| 50,000  | 139            | 2914            | 861             | 1536                   | 85.1                      | 307                        | 302                      | 182                     |
| 100,000 | 278            | 2912            | 859             | 1536                   | 126                       | 373                        | 376                      | 184                     |
| 250,000 | 694            | 2910            | 857             | 1536                   | 234                       | 602                        | 601                      | 234                     |
| 500,000 | 1387           | 2910            | 856             | 1536                   | 410                       | 980                        | 979                      | 410                     |

### Index speed, re-indexing and the watcher

| Workers | Files | Chunks | Total (s) | Chunks/s overall | Chunks/s embedding only |
| ------- | ----- | ------ | --------- | ---------------- | ----------------------- |
| 1       | 353   | 14,178 | 246       | 57.6             | 57.8                    |
| 2       | 353   | 14,178 | 133       | 106              | 107                     |
| 4       | 353   | 14,178 | 80.2      | 177              | 180                     |

Re-indexing after one file changed, in an index of 50,000 chunks: 799 ms at the median of 3 runs (22, 30, 25 chunks embedded). With nothing changed: 455 ms.

Watcher, in an index of 10,000 chunks: from saving a text file until `dowse search --mode keyword` finds it, median 538 ms (529, 540, 538); a PDF, median 526 ms (654, 526, 524). The poll is a full search, so these are good to about its cost. Peak memory of that watcher: 288 MiB.

### Install and first run

| Repeat | ONNXRUNTIME_NODE_INSTALL | npm install (s) | node_modules (MiB) | Model download  | First index (ms) | First search (ms) |
| ------ | ------------------------ | --------------- | ------------------ | --------------- | ---------------- | ----------------- |
| 1      | not set                  | 14.4            | 787                | 2.2 s, 22.6 MiB | 357              | 311               |
| 1      | skip                     | 3.6             | 515                | (copied)        | 360              | 292               |

Tarball: 122,543 bytes.
