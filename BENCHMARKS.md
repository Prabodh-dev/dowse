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

| File                 | System                     | CPU                                           | Cores | RAM (MiB) | Node.js  | Commit    |
| -------------------- | -------------------------- | --------------------------------------------- | ----- | --------- | -------- | --------- |
| `ci-macos.json`      | darwin arm64 25.6.0        | Apple M1 (Virtual)                            | 3     | 7,168     | v22.24.0 | `92c4dd8` |
| `ci-ubuntu.json`     | linux x64 7.0.0-1024-azure | AMD EPYC 7763 64-Core Processor               | 4     | 15,983    | v22.24.0 | `92c4dd8` |
| `ci-windows.json`    | win32 x64 10.0.26100       | Intel(R) Xeon(R) Platinum 8370C CPU @ 2.80GHz | 4     | 16,379    | v22.24.0 | `92c4dd8` |
| `linux-sandbox.json` | linux x64 6.18.44-fc-v5796 | Intel(R) Xeon(R) Processor @ 2.30GHz          | 4     | 16,087    | v22.23.5 | `499092c` |

## The budget (cache off, read from SQLite)

The size-by-size tables of this file were measured with the vector cache **off** (`DOWSE_VECTOR_CACHE=off`, vectors read from SQLite), so that they keep one meaning at every size. The cache has its own comparison below. A fresh-process search at most 1.0 s at the median at 100,000 chunks in hybrid and semantic mode and at 250,000 in keyword mode. "Worst median" is the highest median of the repeats of that cell.

| File            | Mode     | Budget size | Worst median at that size | Budget | First size above 1.0 s                  |
| --------------- | -------- | ----------- | ------------------------- | ------ | --------------------------------------- |
| `ci-macos`      | keyword  | 250,000     | 108 ms                    | met    | not reached (largest measured: 250,000) |
| `ci-macos`      | semantic | 100,000     | 629 ms                    | met    | not reached (largest measured: 100,000) |
| `ci-macos`      | hybrid   | 100,000     | 559 ms                    | met    | not reached (largest measured: 100,000) |
| `ci-ubuntu`     | keyword  | 250,000     | 164 ms                    | met    | not reached (largest measured: 250,000) |
| `ci-ubuntu`     | semantic | 100,000     | 1035 ms                   | missed | 100,000                                 |
| `ci-ubuntu`     | hybrid   | 100,000     | 1028 ms                   | missed | 100,000                                 |
| `ci-windows`    | keyword  | 250,000     | 181 ms                    | met    | not reached (largest measured: 250,000) |
| `ci-windows`    | semantic | 100,000     | 1207 ms                   | missed | 100,000                                 |
| `ci-windows`    | hybrid   | 100,000     | 1206 ms                   | missed | 100,000                                 |
| `linux-sandbox` | keyword  | 250,000     | 93.8 ms                   | met    | not reached (largest measured: 500,000) |
| `linux-sandbox` | semantic | 100,000     | 640 ms                    | met    | 250,000                                 |
| `linux-sandbox` | hybrid   | 100,000     | 652 ms                    | met    | 250,000                                 |

## The vector cache, on and off

One index of 100,000 chunks per system. The same fresh-process searches with the cache on and off, interleaved (on, off, on, off, ...), 3 warm-ups per arm and then 60 pairs. Improvement is 1 minus the median with the cache over the median without it. The rule for keeping the cache is in [0008](docs/decisions/0008-vector-cache.md).

| System     | Mode     | Chunks  | Median without (ms) | Median with (ms) | Improvement       | p95 without / with (ms) | Reading vectors without / with (ms) |
| ---------- | -------- | ------- | ------------------- | ---------------- | ----------------- | ----------------------- | ----------------------------------- |
| ci-macos   | semantic | 100,000 | 639                 | 413              | 35.3 % (unstable) | 829 / 559               | 196.9 / 32.8                        |
| ci-macos   | hybrid   | 100,000 | 554                 | 370              | 33.1 %            | 683 / 453               | 194.8 / 32.8                        |
| ci-ubuntu  | semantic | 100,000 | 1045                | 710              | 32.1 %            | 1067 / 733              | 430 / 102.8                         |
| ci-ubuntu  | hybrid   | 100,000 | 1043                | 709              | 32.0 %            | 1073 / 735              | 421.1 / 102.4                       |
| ci-windows | semantic | 100,000 | 1222                | 791              | 35.3 %            | 1250 / 810              | 518 / 91.3                          |
| ci-windows | hybrid   | 100,000 | 1225                | 791              | 35.4 %            | 1250 / 819              | 523 / 93.4                          |

### The budget with the cache on

| File         | Mode     | Chunks  | Median with the cache | Budget | Largest step with the cache |
| ------------ | -------- | ------- | --------------------- | ------ | --------------------------- |
| `ci-macos`   | semantic | 100,000 | 413 ms                | met    | modelLoad                   |
| `ci-macos`   | hybrid   | 100,000 | 370 ms                | met    | modelLoad                   |
| `ci-ubuntu`  | semantic | 100,000 | 710 ms                | met    | modelLoad                   |
| `ci-ubuntu`  | hybrid   | 100,000 | 709 ms                | met    | modelLoad                   |
| `ci-windows` | semantic | 100,000 | 791 ms                | met    | modelLoad                   |
| `ci-windows` | hybrid   | 100,000 | 791 ms                | met    | modelLoad                   |

### Cost of the cache

| File         | Chunks  | Cache file (bytes) | Peak memory of a semantic search without / with (MiB) |
| ------------ | ------- | ------------------ | ----------------------------------------------------- |
| `ci-macos`   | 100,000 | 154,400,064        | 462 / 348                                             |
| `ci-ubuntu`  | 100,000 | 154,400,064        | 455 / 455                                             |
| `ci-windows` | 100,000 | 154,400,064        | 326 / 302                                             |

## ci-macos

Profile `ci`. Values separated by " / " are the repeats of the same block, run one after the other.

### Fresh-process search time (cache off)

**keyword**

| Chunks  | Median (ms)   | p95 (ms)   | Min (ms)    | Max (ms)   | Runs | Warm median (ms) |
| ------- | ------------- | ---------- | ----------- | ---------- | ---- | ---------------- |
| 1,000   | 88.4 / 84.4*  | 114 / 105  | 62.8 / 63.2 | 119 / 108  | 30   | 0.5              |
| 10,000  | 93.1* / 76.0* | 123 / 107  | 60.6 / 57.8 | 141 / 115  | 30   | 1.1              |
| 50,000  | 80.8* / 78.7  | 100 / 87.4 | 67.2 / 70.4 | 120 / 92.3 | 30   | 3.8              |
| 100,000 | 103 / 90.8    | 136 / 117  | 74.2 / 77.1 | 143 / 134  | 30   | 6.1              |
| 250,000 | 108* / 87.2*  | 183 / 137  | 76.1 / 69.1 | 206 / 155  | 30   | 12.2             |

**semantic**

| Chunks  | Median (ms) | p95 (ms)  | Min (ms)  | Max (ms)  | Runs | Warm median (ms) |
| ------- | ----------- | --------- | --------- | --------- | ---- | ---------------- |
| 1,000   | 313 / 313   | 339 / 370 | 260 / 260 | 352 / 378 | 30   | 3.1              |
| 10,000  | 352 / 336   | 406 / 380 | 302 / 288 | 455 / 410 | 30   | 7.7              |
| 50,000  | 505 / 500   | 654 / 644 | 448 / 440 | 689 / 721 | 30   | 25.2             |
| 100,000 | 526 / 629   | 732 / 816 | 469 / 518 | 760 / 905 | 30   | 59.1             |

**hybrid**

| Chunks  | Median (ms) | p95 (ms)  | Min (ms)  | Max (ms)  | Runs | Warm median (ms) |
| ------- | ----------- | --------- | --------- | --------- | ---- | ---------------- |
| 1,000   | 326 / 343*  | 382 / 460 | 264 / 274 | 406 / 554 | 30   | 4.7              |
| 10,000  | 410 / 336   | 482 / 402 | 317 / 288 | 551 / 603 | 30   | 7.2              |
| 50,000  | 439 / 453   | 501 / 568 | 373 / 388 | 528 / 714 | 30   | 25.7             |
| 100,000 | 559 / 523   | 668 / 576 | 494 / 473 | 697 / 653 | 30   | 47.7             |

### Phases of one search (ms, median, cache off)

| Chunks  | Mode     | Process start | Imports | Model load | Query embedding | Open store | Keyword query | Read vectors | Scan | Fetch chunks | Largest          |
| ------- | -------- | ------------- | ------- | ---------- | --------------- | ---------- | ------------- | ------------ | ---- | ------------ | ---------------- |
| 1,000   | keyword  | 26.3          | 4.8     | -          | -               | 16.2       | 2.3           | -            | -    | -            | **openStore**    |
| 1,000   | semantic | 19.9          | 4.0     | 192        | 7.5             | 6.4        | -             | 4.2          | 6.5  | 0.8          | **modelLoad**    |
| 1,000   | hybrid   | 19.0          | 4.1     | 228        | 7.1             | 9.1        | 1.1           | 4.2          | 8.8  | 0.9          | **modelLoad**    |
| 10,000  | keyword  | 21.3          | 4.4     | -          | -               | 12.9       | 5.5           | -            | -    | -            | **openStore**    |
| 10,000  | semantic | 21.9          | 4.6     | 193        | 6.7             | 6.4        | -             | 28.5         | 15.8 | 0.9          | **modelLoad**    |
| 10,000  | hybrid   | 18.6          | 3.3     | 166        | 6.6             | 6.2        | 1.1           | 24.5         | 10.2 | 0.9          | **modelLoad**    |
| 50,000  | keyword  | 20.0          | 4.0     | -          | -               | 11.1       | 8.3           | -            | -    | -            | **openStore**    |
| 50,000  | semantic | 20.0          | 4.3     | 171        | 6.3             | 5.7        | -             | 103          | 29.0 | 1.0          | **modelLoad**    |
| 50,000  | hybrid   | 19.5          | 3.8     | 179        | 6.6             | 7.1        | 1.8           | 111          | 31.9 | 0.8          | **modelLoad**    |
| 100,000 | keyword  | 20.4          | 4.1     | -          | -               | 12.2       | 14.1          | -            | -    | -            | **keywordQuery** |
| 100,000 | semantic | 24.9          | 5.4     | 215        | 8.1             | 14.4       | -             | 305          | 66.2 | 1.3          | **readVectors**  |
| 100,000 | hybrid   | 17.4          | 3.2     | 161        | 6.2             | 5.9        | 5.4           | 187          | 49.3 | 1.0          | **readVectors**  |
| 250,000 | keyword  | 19.2          | 4.1     | -          | -               | 11.6       | 28.7          | -            | -    | -            | **keywordQuery** |

### Memory (cache off) and disk

| Chunks  | Database (MiB) | Bytes per chunk | Without vectors | Vector bytes per chunk | Keyword search peak (MiB) | Semantic search peak (MiB) | Hybrid search peak (MiB) | Idle watcher peak (MiB) |
| ------- | -------------- | --------------- | --------------- | ---------------------- | ------------------------- | -------------------------- | ------------------------ | ----------------------- |
| 1,000   | 2.9            | 3080            | 1028            | 1536                   | 59.6                      | 201                        | 202                      | 183                     |
| 10,000  | 27.9           | 2927            | 875             | 1536                   | 63.0                      | 232                        | 232                      | 184                     |
| 50,000  | 139            | 2913            | 860             | 1536                   | 78.2                      | 333                        | 335                      | 188                     |
| 100,000 | 278            | 2911            | 858             | 1536                   | 78.2                      | 466                        | 416                      | 196                     |
| 250,000 | 694            | 2909            | 856             | 1536                   | 78.1                      | -                          | -                        | 216                     |

### Index speed, re-indexing and the watcher

| Workers | Files | Chunks | Total (s) | Chunks/s overall | Chunks/s embedding only |
| ------- | ----- | ------ | --------- | ---------------- | ----------------------- |
| 1       | 353   | 14,178 | 521       | 27.2             | 27.3                    |
| 2       | 353   | 14,178 | 272       | 52.1             | 52.4                    |

Re-indexing after one file changed, in an index of 50,000 chunks: 1133 ms at the median of 3 runs (22, 30, 25 chunks embedded). With nothing changed: 449 ms. These runs do not write the vector cache file (`DOWSE_VECTOR_CACHE=off`).

The same with the vector cache file written at the end of the run: 1247 ms at the median of 3 runs; with nothing changed: 529 ms.

Watcher, in an index of 10,000 chunks: from saving a text file until `dowse search --mode keyword` finds it, median 720 ms (658, 720, 721); a PDF, median 758 ms (891, 758, 558). The poll is a full search, so these are good to about its cost. Peak memory of that watcher: 255 MiB.

### Install and first run

| Repeat | ONNXRUNTIME_NODE_INSTALL | npm install (s) | node_modules (MiB) | Model download  | First index (ms) | First search (ms) |
| ------ | ------------------------ | --------------- | ------------------ | --------------- | ---------------- | ----------------- |
| 1      | not set                  | 10.6            | 514                | 1.6 s, 22.6 MiB | 1067             | 506               |
| 1      | skip                     | 7.1             | 514                | (copied)        | 959              | 613               |
| 2      | not set                  | 8.0             | 514                | 1.6 s, 22.6 MiB | 1104             | 521               |
| 2      | skip                     | 7.1             | 514                | (copied)        | 917              | 431               |

Tarball: 128,385 bytes.

## ci-ubuntu

Profile `ci`. Values separated by " / " are the repeats of the same block, run one after the other.

### Fresh-process search time (cache off)

**keyword**

| Chunks  | Median (ms) | p95 (ms)  | Min (ms)    | Max (ms)  | Runs | Warm median (ms) |
| ------- | ----------- | --------- | ----------- | --------- | ---- | ---------------- |
| 1,000   | 99.5 / 100  | 106 / 108 | 95.2 / 96.2 | 106 / 108 | 30   | 0.5              |
| 10,000  | 107 / 102   | 113 / 111 | 99.7 / 97.6 | 115 / 113 | 30   | 1.5              |
| 50,000  | 117 / 118   | 137 / 146 | 105 / 108   | 146 / 148 | 30   | 4.0              |
| 100,000 | 135 / 135   | 164 / 166 | 114 / 115   | 168 / 177 | 30   | 6.6              |
| 250,000 | 159 / 164   | 226 / 227 | 131 / 138   | 244 / 243 | 30   | 14.2             |

**semantic**

| Chunks  | Median (ms) | p95 (ms)    | Min (ms)  | Max (ms)    | Runs | Warm median (ms) |
| ------- | ----------- | ----------- | --------- | ----------- | ---- | ---------------- |
| 1,000   | 535 / 534   | 554 / 596   | 514 / 493 | 558 / 630   | 30   | 4.4              |
| 10,000  | 578 / 578   | 615 / 611   | 551 / 549 | 617 / 624   | 30   | 12.2             |
| 50,000  | 796 / 803   | 821 / 816   | 776 / 781 | 830 / 823   | 30   | 44.9             |
| 100,000 | 1035 / 1020 | 1056 / 1047 | 998 / 995 | 1128 / 1106 | 30   | 70.0             |

**hybrid**

| Chunks  | Median (ms) | p95 (ms)    | Min (ms)  | Max (ms)    | Runs | Warm median (ms) |
| ------- | ----------- | ----------- | --------- | ----------- | ---- | ---------------- |
| 1,000   | 527 / 545   | 552 / 580   | 503 / 503 | 559 / 586   | 30   | 5.9              |
| 10,000  | 588 / 582   | 650 / 604   | 548 / 546 | 672 / 610   | 30   | 13.3             |
| 50,000  | 798 / 800   | 819 / 829   | 765 / 778 | 826 / 873   | 30   | 47.6             |
| 100,000 | 1028 / 1027 | 1058 / 1071 | 996 / 993 | 1066 / 1112 | 30   | 73.1             |

### Phases of one search (ms, median, cache off)

| Chunks  | Mode     | Process start | Imports | Model load | Query embedding | Open store | Keyword query | Read vectors | Scan | Fetch chunks | Largest          |
| ------- | -------- | ------------- | ------- | ---------- | --------------- | ---------- | ------------- | ------------ | ---- | ------------ | ---------------- |
| 1,000   | keyword  | 28.0          | 6.0     | -          | -               | 16.9       | 2.1           | -            | -    | -            | **openStore**    |
| 1,000   | semantic | 27.3          | 6.2     | 336        | 15.2            | 13.0       | -             | 9.0          | 16.8 | 1.6          | **modelLoad**    |
| 1,000   | hybrid   | 28.8          | 6.5     | 346        | 14.1            | 12.7       | 1.8           | 9.1          | 16.8 | 1.4          | **modelLoad**    |
| 10,000  | keyword  | 26.6          | 5.8     | -          | -               | 16.7       | 4.7           | -            | -    | -            | **openStore**    |
| 10,000  | semantic | 29.7          | 6.3     | 354        | 12.9            | 12.7       | -             | 70.2         | 12.2 | 1.1          | **modelLoad**    |
| 10,000  | hybrid   | 28.6          | 6.1     | 331        | 15.5            | 12.3       | 2.2           | 69.1         | 12.0 | 1.0          | **modelLoad**    |
| 50,000  | keyword  | 28.0          | 6.0     | -          | -               | 17.4       | 14.7          | -            | -    | -            | **openStore**    |
| 50,000  | semantic | 28.4          | 6.3     | 342        | 13.9            | 16.2       | -             | 239          | 31.5 | 1.2          | **modelLoad**    |
| 50,000  | hybrid   | 28.4          | 6.2     | 345        | 15.2            | 13.1       | 3.4           | 235          | 31.7 | 1.2          | **modelLoad**    |
| 100,000 | keyword  | 29.0          | 6.2     | -          | -               | 18.0       | 25.0          | -            | -    | -            | **keywordQuery** |
| 100,000 | semantic | 27.3          | 6.1     | 340        | 15.2            | 12.9       | -             | 432          | 54.1 | 1.2          | **readVectors**  |
| 100,000 | hybrid   | 27.1          | 6.1     | 337        | 16.7            | 12.4       | 13.1          | 427          | 54.2 | 1.2          | **readVectors**  |
| 250,000 | keyword  | 27.1          | 5.9     | -          | -               | 16.9       | 44.1          | -            | -    | -            | **keywordQuery** |

### Memory (cache off) and disk

| Chunks  | Database (MiB) | Bytes per chunk | Without vectors | Vector bytes per chunk | Keyword search peak (MiB) | Semantic search peak (MiB) | Hybrid search peak (MiB) | Idle watcher peak (MiB) |
| ------- | -------------- | --------------- | --------------- | ---------------------- | ------------------------- | -------------------------- | ------------------------ | ----------------------- |
| 1,000   | 2.9            | 3080            | 1028            | 1536                   | 66.6                      | 209                        | 207                      | 190                     |
| 10,000  | 27.9           | 2927            | 875             | 1536                   | 89.2                      | 231                        | 232                      | 194                     |
| 50,000  | 139            | 2913            | 860             | 1536                   | 181                       | 307                        | 312                      | 195                     |
| 100,000 | 278            | 2911            | 858             | 1536                   | 298                       | 394                        | 385                      | 298                     |
| 250,000 | 694            | 2909            | 856             | 1536                   | 651                       | -                          | -                        | 651                     |

### Index speed, re-indexing and the watcher

| Workers | Files | Chunks | Total (s) | Chunks/s overall | Chunks/s embedding only |
| ------- | ----- | ------ | --------- | ---------------- | ----------------------- |
| 1       | 353   | 14,178 | 500       | 28.3             | 28.4                    |
| 2       | 353   | 14,178 | 274       | 51.8             | 52.1                    |
| 4       | 353   | 14,178 | 255       | 55.6             | 56.0                    |

Re-indexing after one file changed, in an index of 50,000 chunks: 1569 ms at the median of 3 runs (22, 30, 25 chunks embedded). With nothing changed: 874 ms. These runs do not write the vector cache file (`DOWSE_VECTOR_CACHE=off`).

The same with the vector cache file written at the end of the run: 1785 ms at the median of 3 runs; with nothing changed: 857 ms.

Watcher, in an index of 10,000 chunks: from saving a text file until `dowse search --mode keyword` finds it, median 562 ms (562, 595, 551); a PDF, median 580 ms (731, 580, 573). The poll is a full search, so these are good to about its cost. Peak memory of that watcher: 274 MiB.

### Install and first run

| Repeat | ONNXRUNTIME_NODE_INSTALL | npm install (s) | node_modules (MiB) | Model download  | First index (ms) | First search (ms) |
| ------ | ------------------------ | --------------- | ------------------ | --------------- | ---------------- | ----------------- |
| 1      | not set                  | 10.3            | 787                | 1.1 s, 22.6 MiB | 767              | 577               |
| 1      | skip                     | 4.6             | 515                | (copied)        | 721              | 546               |
| 2      | not set                  | 7.5             | 787                | 1.0 s, 22.6 MiB | 764              | 548               |
| 2      | skip                     | 4.5             | 515                | (copied)        | 760              | 574               |

Tarball: 128,385 bytes.

## ci-windows

Profile `ci`. Values separated by " / " are the repeats of the same block, run one after the other.

### Fresh-process search time (cache off)

**keyword**

| Chunks  | Median (ms) | p95 (ms)  | Min (ms)  | Max (ms)  | Runs | Warm median (ms) |
| ------- | ----------- | --------- | --------- | --------- | ---- | ---------------- |
| 1,000   | 131 / 133   | 144 / 139 | 126 / 127 | 145 / 142 | 30   | 0.5              |
| 10,000  | 137 / 135   | 186 / 144 | 130 / 130 | 198 / 145 | 30   | 1.5              |
| 50,000  | 146 / 149   | 177 / 177 | 133 / 138 | 181 / 186 | 30   | 4.9              |
| 100,000 | 154 / 152   | 198 / 195 | 134 / 134 | 211 / 209 | 30   | 9.9              |
| 250,000 | 181 / 176   | 282 / 282 | 143 / 143 | 301 / 311 | 30   | 24.6             |

**semantic**

| Chunks  | Median (ms) | p95 (ms)    | Min (ms)    | Max (ms)    | Runs | Warm median (ms) |
| ------- | ----------- | ----------- | ----------- | ----------- | ---- | ---------------- |
| 1,000   | 607 / 633   | 643 / 807   | 591 / 615   | 665 / 923   | 30   | 4.0              |
| 10,000  | 677 / 678   | 695 / 691   | 665 / 650   | 725 / 694   | 30   | 9.9              |
| 50,000  | 939 / 940   | 951 / 970   | 911 / 912   | 965 / 980   | 30   | 40.2             |
| 100,000 | 1207 / 1203 | 1229 / 1230 | 1188 / 1185 | 1413 / 1235 | 30   | 74.7             |

**hybrid**

| Chunks  | Median (ms) | p95 (ms)    | Min (ms)    | Max (ms)    | Runs | Warm median (ms) |
| ------- | ----------- | ----------- | ----------- | ----------- | ---- | ---------------- |
| 1,000   | 627 / 607   | 638 / 616   | 598 / 585   | 650 / 624   | 30   | 4.1              |
| 10,000  | 678 / 690   | 717 / 705   | 660 / 657   | 724 / 707   | 30   | 11.0             |
| 50,000  | 935 / 919   | 958 / 948   | 914 / 886   | 960 / 956   | 30   | 40.7             |
| 100,000 | 1204 / 1206 | 1249 / 1225 | 1179 / 1185 | 1286 / 1239 | 30   | 78.8             |

### Phases of one search (ms, median, cache off)

| Chunks  | Mode     | Process start | Imports | Model load | Query embedding | Open store | Keyword query | Read vectors | Scan | Fetch chunks | Largest          |
| ------- | -------- | ------------- | ------- | ---------- | --------------- | ---------- | ------------- | ------------ | ---- | ------------ | ---------------- |
| 1,000   | keyword  | 35.2          | 7.3     | -          | -               | 20.5       | 2.2           | -            | -    | -            | **openStore**    |
| 1,000   | semantic | 36.4          | 7.6     | 411        | 10.0            | 12.8       | -             | 7.5          | 10.0 | 1.6          | **modelLoad**    |
| 1,000   | hybrid   | 35.1          | 7.2     | 385        | 9.5             | 12.6       | 1.6           | 7.7          | 9.4  | 1.1          | **modelLoad**    |
| 10,000  | keyword  | 35.0          | 7.1     | -          | -               | 20.0       | 5.8           | -            | -    | -            | **openStore**    |
| 10,000  | semantic | 36.0          | 7.2     | 387        | 10.6            | 13.0       | -             | 63.9         | 16.8 | 1.3          | **modelLoad**    |
| 10,000  | hybrid   | 36.6          | 7.3     | 387        | 10.6            | 13.2       | 2.6           | 74.3         | 16.7 | 1.3          | **modelLoad**    |
| 50,000  | keyword  | 36.1          | 7.5     | -          | -               | 20.8       | 20.6          | -            | -    | -            | **openStore**    |
| 50,000  | semantic | 37.4          | 7.5     | 405        | 10.4            | 12.6       | -             | 277          | 43.7 | 1.7          | **modelLoad**    |
| 50,000  | hybrid   | 36.8          | 7.2     | 388        | 9.6             | 13.4       | 4.6           | 277          | 43.6 | 1.7          | **modelLoad**    |
| 100,000 | keyword  | 35.4          | 7.2     | -          | -               | 20.2       | 33.8          | -            | -    | -            | **keywordQuery** |
| 100,000 | semantic | 35.9          | 7.3     | 397        | 10.3            | 12.2       | -             | 519          | 79.9 | 1.8          | **readVectors**  |
| 100,000 | hybrid   | 35.9          | 7.4     | 388        | 9.7             | 13.1       | 8.9           | 521          | 81.0 | 1.7          | **readVectors**  |
| 250,000 | keyword  | 39.2          | 7.3     | -          | -               | 20.6       | 67.8          | -            | -    | -            | **keywordQuery** |

### Memory (cache off) and disk

| Chunks  | Database (MiB) | Bytes per chunk | Without vectors | Vector bytes per chunk | Keyword search peak (MiB) | Semantic search peak (MiB) | Hybrid search peak (MiB) | Idle watcher peak (MiB) |
| ------- | -------------- | --------------- | --------------- | ---------------------- | ------------------------- | -------------------------- | ------------------------ | ----------------------- |
| 1,000   | 2.9            | 3080            | 1028            | 1536                   | 44.6                      | 156                        | 157                      | 142                     |
| 10,000  | 27.9           | 2926            | 873             | 1536                   | 46.9                      | 179                        | 181                      | 144                     |
| 50,000  | 139            | 2911            | 858             | 1536                   | 60.8                      | 248                        | 260                      | 152                     |
| 100,000 | 277            | 2909            | 856             | 1536                   | 60.7                      | 326                        | 318                      | 155                     |
| 250,000 | 693            | 2908            | 854             | 1536                   | 60.8                      | -                          | -                        | 174                     |

### Index speed, re-indexing and the watcher

| Workers | Files | Chunks | Total (s) | Chunks/s overall | Chunks/s embedding only |
| ------- | ----- | ------ | --------- | ---------------- | ----------------------- |
| 1       | 353   | 14,178 | 349       | 40.7             | 40.9                    |
| 2       | 353   | 14,178 | 209       | 67.9             | 68.6                    |
| 4       | 353   | 14,178 | 155       | 91.7             | 93.1                    |

Re-indexing after one file changed, in an index of 50,000 chunks: 1612 ms at the median of 3 runs (22, 30, 25 chunks embedded). With nothing changed: 1015 ms. These runs do not write the vector cache file (`DOWSE_VECTOR_CACHE=off`).

The same with the vector cache file written at the end of the run: 1952 ms at the median of 3 runs; with nothing changed: 1030 ms.

Watcher, in an index of 10,000 chunks: from saving a text file until `dowse search --mode keyword` finds it, median 687 ms (707, 544, 687); a PDF, median 729 ms (729, 702, 745). The poll is a full search, so these are good to about its cost. Peak memory of that watcher: 215 MiB.

### Install and first run

| Repeat | ONNXRUNTIME_NODE_INSTALL | npm install (s) | node_modules (MiB) | Model download  | First index (ms) | First search (ms) |
| ------ | ------------------------ | --------------- | ------------------ | --------------- | ---------------- | ----------------- |
| 1      | not set                  | 11.2            | 516                | 1.0 s, 22.6 MiB | 859              | 598               |
| 1      | skip                     | 7.2             | 516                | (copied)        | 907              | 595               |
| 2      | not set                  | 7.3             | 516                | 1.0 s, 22.6 MiB | 927              | 597               |
| 2      | skip                     | 7.3             | 516                | (copied)        | 909              | 594               |

Tarball: 128,385 bytes.

## linux-sandbox

Profile `sandbox`. Values separated by " / " are the repeats of the same block, run one after the other.

### Fresh-process search time (cache off)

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

### Phases of one search (ms, median, cache off)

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

### Memory (cache off) and disk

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

Re-indexing after one file changed, in an index of 50,000 chunks: 799 ms at the median of 3 runs (22, 30, 25 chunks embedded). With nothing changed: 455 ms. These runs do not write the vector cache file (`DOWSE_VECTOR_CACHE=off`).

Watcher, in an index of 10,000 chunks: from saving a text file until `dowse search --mode keyword` finds it, median 538 ms (529, 540, 538); a PDF, median 526 ms (654, 526, 524). The poll is a full search, so these are good to about its cost. Peak memory of that watcher: 288 MiB.

### Install and first run

| Repeat | ONNXRUNTIME_NODE_INSTALL | npm install (s) | node_modules (MiB) | Model download  | First index (ms) | First search (ms) |
| ------ | ------------------------ | --------------- | ------------------ | --------------- | ---------------- | ----------------- |
| 1      | not set                  | 14.4            | 787                | 2.2 s, 22.6 MiB | 357              | 311               |
| 1      | skip                     | 3.6             | 515                | (copied)        | 360              | 292               |

Tarball: 122,543 bytes.
