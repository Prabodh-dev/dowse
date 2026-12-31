# 0008: A vector cache file

Status: accepted. The design and the rule for keeping it were written and committed before any code. The measurements and the decision are in the Outcome section at the end, which does not change the rule.

## Why

[0007](0007-performance-at-scale.md) set a budget: a fresh-process `dowse search` takes at most 1.0 s at the median in semantic and hybrid mode at 100,000 chunks, on every system measured, and said what to build if it is missed and reading the vectors out of SQLite is the largest step: a vector cache file, kept only if it helps enough. The Benchmarks workflow ran on all three systems. At 100,000 chunks Windows missed the budget in both repeats (semantic 1,156 and 1,157 ms, hybrid 1,163 and 1,159 ms, spread under 2 percent of the median), macOS was inside it but unstable (semantic 788 and 868 ms, hybrid 821 and 1,037 ms), and Ubuntu met it (644 and 647 ms). In-process, reading the vectors took 477 ms on Windows, 258 to 293 ms on macOS and 310 ms on Ubuntu, the largest step on each, ahead of the model load (383 to 391, 201 to 227 and about 160 ms) and the scan (74, about 61 and 53 ms). The scan is far under the 250 ms at which 0007 allows an approximate index, so only the cache is built.

## Design

**One file, next to the database**: `vectors.cache` in the data folder. All numbers are little-endian; a big-endian host ignores the cache. The layout is chosen so that a typed array can be a view over the buffer that was read, with no copy and no unaligned access:

- a header of 64 bytes: the magic `DOWSEVC` and a zero byte (8 bytes), the format version (4), the dimension (4), the count (4) and 4 bytes of zeros, the generation (8, an unsigned integer), the model id (24 bytes, zero padded) and the dtype (8 bytes, zero padded);
- the chunk ids, as 64-bit floats (8 bytes each, exact for every integer up to 2^53, and 8 byte aligned without padding), in ascending order;
- the vectors, as 32-bit floats, `count` times `dimension` of them, in the same order as the ids, starting at an offset that is a multiple of 8.

The size of a valid file is therefore `64 + 8 * count + 4 * count * dimension`.

**The same bytes as SQLite.** The data are the stored vectors, copied as they are: no quantization, no approximation. A search with the cache returns the same ids in the same order with the same scores as a search without it. A test proves it.

**SQLite is the source of truth.** The cache is never read as a fact, only as a copy that is checked against the database. `meta` gets a counter, `vector_generation`, that is increased in the same transaction as every change that can change which vectors exist or what they are: writing vectors, replacing the chunks of a file (which deletes the old ones and, through the foreign key, their vectors), removing a file, removing a root, removing everything, and changing the model. I do not use a trigger: a trigger on `vectors` would run one extra write per vector, which is 100,000 extra updates for an index of that size, and every write path of the store is in one file (`src/store/sqlite.ts`) where the increase sits next to the statement it covers. There is one test for each write path that shows a stale cache is not used afterwards.

**Checking, when reading.** In the same read transaction in which SQLite is asked for the generation, the number of vectors of the current model and that model, the file is opened and checked: the magic, the format version, the dimension, the count, the model id and the dtype and the generation must equal what the database says, and the size of the file must equal the size computed from the header. Anything else (a mismatch, a truncated file, a file that cannot be read) means the cache is not used and the vectors are read from SQLite as before; the only trace is a line with `DOWSE_DEBUG`. The contents are not hashed: a file that was written whole, renamed into place, and has the right size and generation is trusted; a file that was damaged inside without changing its size is not detected, and that is the limit of this check.

**Writing.** A build takes one read transaction (the generation, the count and the vectors come from the same moment), writes a temporary file in the same folder, flushes it to disk, and renames it over the final name. The rename is tried a few times when it fails with `EPERM`, `EBUSY` or `EACCES` (Windows can hold the file open for a moment); then the build is given up without failing the command and the temporary file is removed. Leftover temporary files of earlier builds that died are removed at the next build. A half written file never has the final name. A build that finds the cache already current does nothing.

**Who builds it.** The end of `dowse index`, after everything is committed and embedded; the watcher, after a quiet period following the last batch (debounced, so a burst of changes builds once). Never inside the indexing transaction, and never from `dowse search`, which stays read-only. A failed build is not an error and changes no exit code.

**Who uses it.** Searches over the whole index. A search restricted to a folder (`--path`) reads from SQLite as it does now. `DOWSE_VECTOR_CACHE=off` makes dowse neither read nor write the cache.

**Removal.** `dowse forget` removes the cache with the vectors it removes. Deleting or recreating the database leaves a file whose generation or count cannot match, which is ignored and replaced at the next build. `dowse doctor` reports whether the cache exists, its size, and whether it is current or stale, and does not change anything.

**Imports.** The module that reads and writes the cache is loaded only on the semantic path, with a dynamic import, so the keyword-only path does not import it and its start-up does not change. Every file handle is closed on every path (Windows cannot delete an open file). No dependency is added.

## The rule for keeping it

The cache is **kept only if, at 100,000 chunks, the fresh-process median improves by at least 25 percent for both semantic and hybrid search on Ubuntu, Windows and macOS.** The improvement is `1 - median_with_cache / median_without_cache`.

It is measured by the Benchmarks workflow, in a block that runs last in the `ci` profile: one index of 100,000 chunks, the cache built by the same function the product uses, and for semantic and hybrid search fresh-process searches with the cache on and off, **interleaved** (on, off, on, off, ...) so that drift of the machine reaches both equally, with 3 warm-up runs per arm and then 60 pairs. For each arm the file records the median, the 95th percentile, the interquartile range and the in-process phases, and the improvement. The budget and the thresholds of 0007 are not changed.

If any of the six numbers (two modes, three systems) is below 25 percent, the cache is removed in a follow-up commit and the negative result is recorded here. A system whose A/B result is flagged unstable (interquartile range above 20 percent of the median in either arm) does not decide by itself: it is measured again, and if it is unstable again the other systems decide if they agree.

Also recorded, for the report and not for the rule: the size of the cache file at 100,000 chunks, the peak memory of a semantic search with and without it, and the time to re-index one file in an index of 50,000 chunks with and without the cost of building the cache.

## What this record does not decide

Whether the model load should be cut (the next largest step on Windows, 383 to 391 ms) is not part of this record; 0007 says that is left to the maintainer.

## Outcome

The interleaved block of the Benchmarks workflow ran on the three systems ([run 52747870547](https://github.com/Prabodh-dev/dowse/actions/runs/52747870547)). One index of 100,000 chunks, 3 warm-ups per arm, then 60 pairs (cache off, cache on) per mode. All numbers below are read from `bench/results/ci-ubuntu.json`, `ci-windows.json` and `ci-macos.json`.

| System  | Mode     | Median without (ms) | Median with (ms) | Improvement | IQR without / with (ms) | Unstable         | p95 without / with (ms) | Reading vectors without / with (ms) |
| ------- | -------- | ------------------- | ---------------- | ----------- | ----------------------- | ---------------- | ----------------------- | ----------------------------------- |
| Ubuntu  | semantic | 1044.8              | 709.7            | 32.1 %      | 14.9 / 17.3             | no               | 1066.9 / 732.5          | 430.0 / 102.8                       |
| Ubuntu  | hybrid   | 1043.0              | 709.3            | 32.0 %      | 20.0 / 20.4             | no               | 1073.1 / 734.6          | 421.1 / 102.4                       |
| Windows | semantic | 1221.9              | 791.0            | 35.3 %      | 23.2 / 18.1             | no               | 1250.0 / 809.6          | 518.0 / 91.3                        |
| Windows | hybrid   | 1225.0              | 791.0            | 35.4 %      | 21.4 / 18.7             | no               | 1250.4 / 818.7          | 523.0 / 93.4                        |
| macOS   | semantic | 639.2               | 413.3            | 35.3 %      | 132.9 / 116.4           | without and with | 828.5 / 559.2           | 196.9 / 32.8                        |
| macOS   | hybrid   | 553.9               | 370.3            | 33.1 %      | 52.9 / 31.8             | no               | 682.9 / 452.6           | 194.8 / 32.8                        |

**The cache is kept.** Every cell is at or above 25 percent: Ubuntu 32.1 and 32.0, Windows 35.3 and 35.4, macOS 35.3 and 33.1.

**macOS was measured twice.** The first attempt of the macOS job in that run gave 34.9 percent for semantic and 30.9 percent for hybrid, with the hybrid cell flagged unstable (this first measurement is not in a result file; the numbers are from the job summary). The rule says an unstable cell is measured again, so the job was run again. The second measurement is the one in `ci-macos.json`: semantic 35.3 percent (flagged unstable in both arms), hybrid 33.1 percent (stable). Both measurements of both modes are above 25 percent, so the unstable flags do not change the outcome; the macOS numbers carry a wide spread (IQR of 117 to 133 ms on semantic) and should be read as about a third, not as 35.3 exactly.

### What it costs

| System  | File (bytes) | Peak RSS semantic without / with (MiB) | Re-index one file, 50,000 chunks, without / with the build (ms) | Nothing changed, without / with (ms) |
| ------- | ------------ | -------------------------------------- | --------------------------------------------------------------- | ------------------------------------ |
| Ubuntu  | 154,400,064  | 455.4 / 455.4                          | 1568.8 / 1785.3                                                 | 873.6 / 856.8                        |
| Windows | 154,400,064  | 325.8 / 302.3                          | 1611.7 / 1951.9                                                 | 1014.9 / 1030.3                      |
| macOS   | 154,400,064  | 461.8 / 347.9                          | 1132.9 / 1246.9                                                 | 449.3 / 528.5                        |

- **Disk:** the file is 154,400,064 bytes at 100,000 chunks (1,544 bytes per chunk: the 1,536 bytes of the vector and the 8-byte id), on top of the database, which already holds the same vectors. It grows in proportion to the number of chunks.
- **Writing:** every `dowse index` run that changes anything (and every watcher batch followed by a quiet period) rewrites the whole file, not the changed part. In the 50,000-chunk index, re-indexing one file took 1.78 s with the build against 1.57 s without on Ubuntu, 1.95 s against 1.61 s on Windows and 1.25 s against 1.13 s on macOS. A run that changes nothing finds the file current and does not write it; the differences in that column are noise of the runs.
- **Memory:** the peak memory of a semantic search was lower with the cache on Windows (302.3 against 325.8 MiB) and macOS (347.9 against 461.8 MiB). On Ubuntu both arms report 455.4 MiB; I did not look into why they are identical.

### What did not change

The model load is now the largest step of a search with the cache on all three systems (see 0007, "After the vector cache"). Nothing was built for it.
