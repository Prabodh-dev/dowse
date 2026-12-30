# 0007: Performance at scale

Status: proposed. This part (the question, the plan and the rule) was written and committed before any benchmark code. The results, the outcome of the rule and what was built are added at the end, in later commits of the same branch, and do not change the rule.

## The question

Earlier records measured one search on small indexes: [0003](0003-embeddings-and-evaluation.md) and [0005](0005-hybrid-search-and-watch.md) report 0.29 s, 0.33 s and 0.50 s for a semantic search at 1,000, 10,000 and 50,000 chunks, measured with random stand-in vectors. They chose a flat (exact) vector index because at those sizes the scan is a small part of the cost. Nothing has been measured above 50,000 chunks, on Windows or macOS, or with text and vectors that look like a real index.

The question of this phase: **how big can an index get before a fresh-process search stops being fast, which part of the search is the cost at that size, and does anything in the search path need to change?**

## What will be measured

All of it with the real built command line, from a documented command, with the raw results committed.

1. **Fresh-process search time** in keyword, semantic and hybrid mode at 1,000, 10,000, 50,000, 100,000, 250,000 and 500,000 chunks (CI runs up to 100,000 for semantic and hybrid and up to 250,000 for keyword). Each size and mode: 3 warm-up runs that are discarded, then at least 30 timed runs, rotating through a fixed list of at least 20 queries. Per cell: median, 95th percentile, minimum, maximum, number of runs, and a flag "unstable" when the interquartile range is above 20 percent of the median. The same queries in one process that keeps the store open (the warm case).
2. **The phases of one search**: process start, imports, model load, query embedding, reading the vectors out of SQLite, the scan, and output, at each size, so the largest phase is visible.
3. **Index speed** with the real model on the real corpus (the Django and Flask documentation of the eval, about 14,000 chunks): total time and chunks per second with 1, 2 and 4 embedding workers (capped at the cores); the cost of re-indexing one changed file in a 50,000 chunk index; the time from saving a file until `dowse search` finds it, for a text file and for a PDF, with the watcher.
4. **Sizes**: database bytes per chunk with and without vectors, bytes per chunk of vector data, peak resident memory of a fresh search and of the watcher at each size.
5. **Install**: installed size and time of `npm install` of the packed tarball, with and without `ONNXRUNTIME_NODE_INSTALL=skip`, the model download size, and the time to the first search.
6. Optionally, `ripgrep` as a baseline for exact-word search over the same files, labelled as a different kind of tool, only if it installs from the package registry with no install script on all three CI systems.

**Data.** The text of the large indexes is made by recombining sentences sampled from the real corpus, so vocabulary and word frequencies stay realistic and no chunk is a copy of another. The vectors are the real MiniLM vectors of the real chunks, and larger sets are made by sampling them with a small seeded perturbation, renormalised to unit length. These vectors are **derived**. The time of an exact scan does not depend on the values; the recall of an approximate index would. Everything is seeded. The results say which numbers come from derived data and which from real data.

## The rule (fixed before any measurement)

**Budget.** A fresh-process `dowse search` (a new process, a warm operating system file cache) takes at most **1.0 s at the median** in the default hybrid mode and in semantic mode, at **100,000 chunks**, on every system measured (Linux, Windows and macOS CI machines). 100,000 chunks is about 7 times the real documentation corpus used in the eval and about a hundred thousand pages of notes: the "large personal folder" target. Keyword mode has the same budget at **250,000 chunks**.

What follows applies in order.

1. **If the budget is met everywhere:** build nothing in the search path. Document the measured numbers and the size at which each mode first crosses 1.0 s.
2. **If it is missed and the largest phase is reading the vectors out of SQLite:** implement a vector cache file: binary vectors next to the database, written by the indexer, validated against the database before use, rebuilt when stale or damaged. SQLite stays the single source of truth. Writes are crash safe (a temporary file, then a rename). A corrupt or mismatched cache is ignored and rebuilt, never trusted. Measure before and after. Keep it only if it improves the median at 100,000 chunks by at least **25 percent on every system**.
3. **If it is still missed and the scan itself is above 250 ms at 100,000 chunks:** evaluate an approximate index (HNSW) as an experiment only. It is eligible only if it is pure JavaScript or WebAssembly (no install script, no native addon, a permissive license, small, and the rule of 0006 for dependencies), reaches **recall@10 of at least 0.98** against the flat index on real embeddings, and its build time and memory are reported. Otherwise it is not added.
4. **If the model load is the largest remaining phase:** no background server is built in this phase. The number is reported and the decision is left to the maintainer.
5. Whatever is built goes in its own commit with the before and after numbers in the commit body, and this record is updated at the end with what the rule chose.

"Median" is the median of at least 30 timed runs after 3 discarded warm-ups. "Every system" means the CI machine of each of the three systems; a system whose result is flagged unstable is reported as such and does not decide a case where the other two agree, unless a second run on it settles it.

## What this record does not decide

The embedding model, the chunk size, the ranking and the file formats are not in question here, and are not changed by it.
