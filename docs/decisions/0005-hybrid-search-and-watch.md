# 0005: Hybrid search and the folder watcher

Status: accepted. The rule in Part A was written and committed before any hybrid result existed; the commits that follow it (measurements, decision, watcher) do not change it.

## Why this record exists

Phase 3 adds two things to dowse.

1. **Hybrid search.** Keyword search finds exact words, semantic search finds meaning. Both work today as separate modes. Combining their rankings may give one list that is good for both kinds of query, but that is a claim to test, not to assume, and the default mode of `dowse search` changes only if the numbers support it.
2. **A watcher.** `dowse watch` keeps the index current while it runs. This part has no measured decision; it is a design, and the design is written down after it is built.

## Part A: hybrid search

### What is compared

The evaluation of Phase 2 is reused as it is: the 126 queries in `eval/queries.json` (not changed since they were first committed), the same pinned corpus, the selected chunk setting (45, 72, 12, 560, see 0004), and the default model `minilm` (q8). Every system answers every query with a ranked list of files, a file being ranked by its best chunk, and the metrics are Recall@1, @5, @10 and MRR@10 per query, as in 0003.

Systems:

- `keyword (all words)`: BM25, every word of the query must match. This is what `dowse search` does today.
- `keyword (any word)`: BM25, a chunk matches if it has at least one of the words.
- `semantic`: `minilm` q8, cosine similarity.
- the four hybrid variants below.

### Hybrid variants (fixed now, none is added after the results are seen)

All four use reciprocal rank fusion. A chunk that a retriever ranked at position `r` (1 is the best) gets `1 / (k + r)` from that retriever; the scores of the retrievers are added. The inputs are the top 50 chunks of the keyword retriever and the top 50 chunks of the semantic retriever, fused at the chunk level. The fused chunks are then grouped by file (the best fused chunk represents its file, and files are ordered by that chunk), because the labels are per file.

| Label        | Keyword leg | k   |
| ------------ | ----------- | --- |
| `rrf-and-60` | all words   | 60  |
| `rrf-and-20` | all words   | 20  |
| `rrf-or-60`  | any word    | 60  |
| `rrf-or-20`  | any word    | 20  |

The evaluation calls the same code the command line calls (`src/search/hybrid.ts`, built to `dist/`), so that what is measured is what ships.

### The rule (fixed before any hybrid measurement)

Hybrid becomes the default mode of `dowse search` (when a model is installed and embeddings exist) if, for the selected variant, all three of these hold on the 126 queries:

1. hybrid MRR@10 over ALL queries is not worse than the better of keyword and semantic;
2. hybrid is not worse than semantic on the "lexical" queries;
3. hybrid is not worse than keyword on the "paraphrase" queries.

"Not worse" means that the 95 percent paired bootstrap interval of the difference (hybrid minus the other system, same queries, 10,000 resamples, the generator and code of `eval/stats.mjs`) contains zero or lies entirely above zero. In other words, the upper end of the interval is zero or more.

If no variant satisfies the three conditions, the default stays what it is today (keyword), and hybrid is available with `--mode hybrid`. The README and this record then say so plainly.

### How the words of the rule are applied

These are decisions about the wording, taken before the measurement, so that nothing is decided after seeing a number.

- **Which keyword system.** "Keyword" in the three conditions is the BM25 system with the same word mode as the keyword leg of the variant being judged: `keyword (all words)` for the two `and` variants and `keyword (any word)` for the two `or` variants. The comparison with the other keyword mode is printed for information and does not decide.
- **"The better of keyword and semantic"** is the one with the higher mean MRR@10 over all queries, for the whole set of 126.
- **Which variants are eligible.** Only variants that satisfy all three conditions. If there is none, hybrid is not the default.
- **Which eligible variant.** The one with the highest MRR@10 over all queries. Every eligible variant whose paired difference from it has an interval that contains zero is treated as tied with it. Among the tied ones the choice is made by the fewest degrees of freedom: `all words` before `any word`, then `k=60` before `k=20`.
- **Lexical and paraphrase.** The `kind` field of each query, as in 0003 (66 lexical, 60 paraphrase). Their metrics are reported separately for every system, with intervals.
- **Depth.** Candidates are the top 50 chunks of each retriever; the metrics read the top 10 files of the fused and grouped list, as for every other system.
- **One run.** One evaluation run per system on the selected chunk setting. The numbers are from one run; the bootstrap measures the spread over queries, not over repeated runs.

### What is only measured, not decided

- **The cost of one hybrid search in a fresh process** (`eval/cold-start.mjs`, 1,000, 10,000 and 50,000 chunks, real command, median of runs, with the machine described), reported next to keyword and semantic. No threshold: it is reported as it is.
- **Recall@1, @5, @10 with intervals** for every system, split into all, lexical and paraphrase queries.

## Part B: the watcher

There is no measured rule here. This is the design as built, and what was and was not tested.

### Events are hints

`fs.watch(folder, { recursive: true })` from Node, no new dependency (`src/watch/source.ts`). A change event says that something happened near a name. It does not say what, events can be duplicated, reordered, merged or lost, and the name can be missing. So an event only adds a path to a set. After a quiet period (500 ms by default, and never more than 5 s since the first hint of the batch) the set is handled as one batch, and for every path dowse looks at the file system, from the root down, with `lstat` on each component, and does what is true now:

- the path is not there: remove the file, or every file below it if it was a folder;
- it is a file the rules accept: send it to the incremental indexer (size and mtime first, then the hash), which also decides unchanged, updated or added;
- it is a folder the rules accept: walk that subtree with the crawler (a renamed folder is the delete of the old paths plus the add of the new ones);
- the rules reject it (ignored, secret, too large, binary, a symlink, unreadable): it is not indexed, and if it was indexed before, it is removed.

### One decision for crawler and watcher

`src/crawl/classify.ts` holds `classifyEntry`, the decision for one directory entry (ignored, directory, file, or skipped with a reason). The crawler (`walk`) calls it for every entry. `src/crawl/decide.ts` holds `decidePath`, which takes one path and decides it by calling the same `classifyEntry` for each component of the path with the ignore files of every folder above it. So a path that is inside an ignored folder, below a symlink, or covered by a nested `.dowseignore` gets the same answer as when the crawler reaches it. `tests/decide.test.ts` walks a tree that has a bit of everything (secrets, nested ignore files, negation patterns, a size cap, symlinks, odd and non-ASCII names, a data folder inside the root) and checks that a path is indexed by the watcher's decision exactly when the crawler indexes it. The indexer's per-file code (`ingestFile`) is shared in the same way. On systems with case-insensitive names, a hint with different case or Unicode normalisation is mapped to the real name by looking at the folder listing.

### Changes to ignore files, bursts and errors

- A hint for a `.gitignore` or `.dowseignore` (any depth) reads the whole folder again, because it can change the answer for files nobody touched.
- More than 2,000 distinct paths in one batch, a watch error, or a hint without a path reads the whole folder again (the normal incremental pass), then goes on watching. After an error the watch is closed and opened again.
- `--rescan-every <minutes>` adds a periodic pass. It is off by default.
- If a watched folder is gone or unreadable, dowse says so on stderr, keeps its index and keeps the other folders. If a folder cannot be watched at all (a watch error at start), it says so and goes on with the others.
- A batch that throws (for example a busy database) is reported, and the folder is read again, so a change is not lost.
- Ctrl+C finishes the batch in progress, drops hints that were not yet batched (the next start's catch-up pass finds them), closes the watches, the embedder workers and the database, removes the lock and exits with 0.

### Embeddings

When a model is installed, the watcher embeds the chunks that have no vector after the startup pass and after each batch that added or changed files, with one worker (`DOWSE_WORKERS` overrides). The embedder is opened when needed and closed after 60 s without work, so an idle watcher holds no model in memory.

### The lock, and what `dowse index` and `dowse forget` do

One writer at a time. `dowse watch` creates `watch.lock` in the data folder with `wx` (fails if it exists) holding the process id, the start time and the folders. If a lock exists and its process is alive, the new watcher refuses and names the process. If the process is gone, the lock is stale: it is moved aside, re-checked and replaced. A lock that is not valid JSON is replaced only when it is more than 10 s old, so a lock that is being written is never taken. A lock is only removed by the process that created it (it checks the contents), and a live process's lock is never deleted by anyone else.

Decision: while a live watcher holds the lock, `dowse index` and `dowse forget` **refuse** with a message that says what to do (stop the watcher first), instead of waiting for it. Waiting would never end, because the watcher runs until stopped, and the database's busy timeout is 5 s. The reason to refuse at all, instead of letting SQLite arbitrate: two writers would both embed the same chunks and `forget` could delete chunks the other is in the middle of embedding. `dowse search` and `dowse status` read only and work as usual (the index is in WAL mode, and the vectors of a search are read in one read transaction). `dowse status` shows `Watcher: running (process N, since …)` and the folders. The lock is a convention between dowse processes, not protection against a program that opens the database file directly.

### Testing hooks

`src/context.ts` accepts an injected watch source and clock. Unit tests (`tests/watcher.test.ts`, 24 tests) drive the watcher with a fake source and a fake clock, so debounce, maximum wait, bursts, errors, a vanished folder, ignore-file changes, editor-style saves and shutdown are deterministic. `tests/lock.test.ts` and `tests/watch-command.test.ts` cover the lock and the command (a second watcher refused, `index` and `forget` refused and working again afterwards, status, exit codes, a stop through Ctrl+C). `tests/watch-realfs.test.ts` uses the real `fs.watch` and the real clock in a temporary folder: create, edit, rename, delete, an editor-style save, a secret and an ignored file, a new `.gitignore`, a created and a renamed and a removed folder, and a clean stop. They wait by polling with a 15 s limit and never sleep for a fixed time. They run in the existing `Check` jobs on all three systems. If one of them proves unreliable on a system, it will be moved to the informational `Watch` workflow and this record will say which and why; at the time of writing they have only run on Linux.

`DOWSE_WATCH_STOP_FILE` is an environment variable meant for tests: when the named file exists, `dowse watch` stops the way it does on Ctrl+C. Node cannot send SIGINT to a child process on Windows (`child.kill` ends the process at once), so the end-to-end script uses the file there and SIGINT on Linux and macOS.

### The end-to-end check

`scripts/watch-e2e.mjs` starts the built `dowse watch` as a child process on a temporary folder with its own data folder, creates, edits, renames and deletes files, a folder, a secret file, a `.pem` and an ignored file, asks the index through `dowse search` in other processes (each answer must be right within 15 s), checks that `dowse index` is refused and `dowse status` shows the watcher, stops the child (SIGINT, or the stop file), and checks exit code 0, no lock file, `PRAGMA integrity_check` equal to `ok`, and that the index can still be searched and indexed. The informational workflow `Watch` runs it as `Watch e2e (ubuntu-latest)`, `(windows-latest)` and `(macos-latest)`, on manual start and on pull requests that touch the watcher or the crawler. On Linux it passes with both stop methods (21 checks).

## Measurements, decisions and what was not measured

### Hybrid: results

One run, selected chunk setting (45, 72, 12, 560), model `minilm` (q8), 14,178 chunks, 126 queries, intervals are 95 percent paired bootstrap (the code of `eval/stats.mjs`). The tables are written by `node eval/choose-hybrid.mjs <result file> --markdown` from `eval/results/linux-sandbox-hybrid/w45c.eval.json`. The rows named `-minilm` are hybrid variants. The `bm25-or` row uses the same query builder as the product (`buildFtsQuery(q, 'any')`); in the Phase 2 results it was built by an older word splitter and scored 0.5775 instead of 0.5761 over all queries, a difference from tokenising only.

all queries (126)

| System            | Recall@1                  | Recall@5                  | Recall@10                 | MRR@10                    |
| ----------------- | ------------------------- | ------------------------- | ------------------------- | ------------------------- |
| bm25-and          | 0.1706 (0.1151 to 0.2302) | 0.2183 (0.1548 to 0.2857) | 0.2183 (0.1548 to 0.2857) | 0.2348 (0.1640 to 0.3082) |
| bm25-or           | 0.3836 (0.3069 to 0.4616) | 0.6303 (0.5509 to 0.7083) | 0.7083 (0.6343 to 0.7778) | 0.5761 (0.5002 to 0.6516) |
| minilm-q8         | 0.4471 (0.3664 to 0.5265) | 0.7507 (0.6812 to 0.8161) | 0.8333 (0.7751 to 0.8862) | 0.6753 (0.6082 to 0.7394) |
| rrf-and-60-minilm | 0.4392 (0.3624 to 0.5172) | 0.7467 (0.6766 to 0.8128) | 0.8373 (0.7791 to 0.8902) | 0.6755 (0.6073 to 0.7406) |
| rrf-and-20-minilm | 0.4392 (0.3624 to 0.5172) | 0.7467 (0.6766 to 0.8128) | 0.8373 (0.7791 to 0.8902) | 0.6755 (0.6073 to 0.7406) |
| rrf-or-60-minilm  | 0.4034 (0.3267 to 0.4802) | 0.7354 (0.6627 to 0.8029) | 0.8261 (0.7679 to 0.8796) | 0.6357 (0.5654 to 0.7037) |
| rrf-or-20-minilm  | 0.4193 (0.3413 to 0.4974) | 0.7474 (0.6759 to 0.8135) | 0.8327 (0.7745 to 0.8849) | 0.6479 (0.5785 to 0.7160) |

lexical queries (66)

| System            | Recall@1                  | Recall@5                  | Recall@10                 | MRR@10                    |
| ----------------- | ------------------------- | ------------------------- | ------------------------- | ------------------------- |
| bm25-and          | 0.3258 (0.2273 to 0.4318) | 0.4167 (0.3106 to 0.5303) | 0.4167 (0.3106 to 0.5303) | 0.4482 (0.3346 to 0.5682) |
| bm25-or           | 0.5934 (0.4874 to 0.6970) | 0.9646 (0.9217 to 0.9949) | 0.9924 (0.9773 to 1.0000) | 0.8335 (0.7663 to 0.8961) |
| minilm-q8         | 0.6717 (0.5657 to 0.7727) | 0.9621 (0.9167 to 0.9924) | 0.9773 (0.9394 to 1.0000) | 0.8624 (0.7992 to 0.9205) |
| rrf-and-60-minilm | 0.6566 (0.5530 to 0.7551) | 0.9545 (0.9015 to 0.9924) | 0.9848 (0.9545 to 1.0000) | 0.8629 (0.7962 to 0.9235) |
| rrf-and-20-minilm | 0.6566 (0.5530 to 0.7551) | 0.9545 (0.9015 to 0.9924) | 0.9848 (0.9545 to 1.0000) | 0.8629 (0.7962 to 0.9235) |
| rrf-or-60-minilm  | 0.6465 (0.5404 to 0.7475) | 0.9621 (0.9091 to 1.0000) | 1.0000 (1.0000 to 1.0000) | 0.8674 (0.8049 to 0.9242) |
| rrf-or-20-minilm  | 0.6616 (0.5581 to 0.7626) | 0.9621 (0.9091 to 1.0000) | 1.0000 (1.0000 to 1.0000) | 0.8753 (0.8136 to 0.9283) |

paraphrase queries (60)

| System            | Recall@1                  | Recall@5                  | Recall@10                 | MRR@10                    |
| ----------------- | ------------------------- | ------------------------- | ------------------------- | ------------------------- |
| bm25-and          | 0.0000 (0.0000 to 0.0000) | 0.0000 (0.0000 to 0.0000) | 0.0000 (0.0000 to 0.0000) | 0.0000 (0.0000 to 0.0000) |
| bm25-or           | 0.1528 (0.0778 to 0.2361) | 0.2625 (0.1694 to 0.3611) | 0.3958 (0.2944 to 0.5028) | 0.2931 (0.1987 to 0.3944) |
| minilm-q8         | 0.2000 (0.1194 to 0.2889) | 0.5181 (0.4097 to 0.6264) | 0.6750 (0.5750 to 0.7750) | 0.4694 (0.3731 to 0.5668) |
| rrf-and-60-minilm | 0.2000 (0.1194 to 0.2889) | 0.5181 (0.4097 to 0.6264) | 0.6750 (0.5750 to 0.7750) | 0.4694 (0.3731 to 0.5668) |
| rrf-and-20-minilm | 0.2000 (0.1194 to 0.2889) | 0.5181 (0.4097 to 0.6264) | 0.6750 (0.5750 to 0.7750) | 0.4694 (0.3731 to 0.5668) |
| rrf-or-60-minilm  | 0.1361 (0.0722 to 0.2083) | 0.4861 (0.3750 to 0.5972) | 0.6347 (0.5347 to 0.7333) | 0.3809 (0.2920 to 0.4768) |
| rrf-or-20-minilm  | 0.1528 (0.0861 to 0.2278) | 0.5111 (0.4028 to 0.6194) | 0.6486 (0.5486 to 0.7458) | 0.3978 (0.3088 to 0.4928) |

The rule, MRR@10 differences (hybrid minus the other system, paired, 95% interval)

| Variant    | Better of keyword and semantic | 1: all queries vs better    | 2: lexical vs semantic      | 3: paraphrase vs keyword    | Passes |
| ---------- | ------------------------------ | --------------------------- | --------------------------- | --------------------------- | ------ |
| rrf-and-60 | minilm-q8                      | +0.0003 (-0.0246 to 0.0254) | +0.0005 (-0.0455 to 0.0505) | +0.4694 (0.3731 to 0.5668)  | yes    |
| rrf-and-20 | minilm-q8                      | +0.0003 (-0.0246 to 0.0254) | +0.0005 (-0.0455 to 0.0505) | +0.4694 (0.3731 to 0.5668)  | yes    |
| rrf-or-60  | minilm-q8                      | -0.0395 (-0.0895 to 0.0088) | +0.0051 (-0.0581 to 0.0688) | +0.0878 (-0.0030 to 0.1809) | yes    |
| rrf-or-20  | minilm-q8                      | -0.0274 (-0.0782 to 0.0227) | +0.0129 (-0.0521 to 0.0792) | +0.1047 (0.0139 to 0.2013)  | yes    |

eligible: rrf-and-60, rrf-and-20, rrf-or-60, rrf-or-20
tied with the best: rrf-and-60, rrf-and-20, rrf-or-60, rrf-or-20
selected: rrf-and-60

### Decision

All four variants satisfy the three conditions, all four are tied with the best, so the order of preference selects `rrf-and-60` (all words, k=60). By the rule, **hybrid becomes the default mode** of `dowse search` when a model is installed and every chunk has a vector, and falls back to keyword search otherwise. `DEFAULT_SEARCH_MODE` is in `src/search/mode.ts`.

What this does and does not show, stated plainly:

- Hybrid is **not shown to be better than semantic alone** on these queries. Over all queries `rrf-and-60` and `minilm-q8` are the same to the third decimal (0.6755 against 0.6753, interval of the difference -0.025 to +0.025). It passes because the rule asks for "not worse", and it is not worse than keyword on paraphrase queries because the all-words keyword leg finds nothing there (MRR 0.0), so the fused list is then the semantic list.
- The gain over keyword search is large (0.2348 to 0.6755 over all queries, and from 0 to 0.47 on paraphrase queries). Against the best single system, the gain is that one mode does both jobs, and a query with exact words puts the passage that has them first (`keyword #1, semantic #1` in the output).
- The any-word variants are, on these queries, slightly better on lexical queries (MRR 0.8674 and 0.8753 against 0.8624) and worse over all queries (0.6357 and 0.6479), and none of those differences is outside its interval. They stay available only as evaluated variants.
- `rrf-and-60` and `rrf-and-20` give identical results: with a short keyword list the choice of k does not change the order.
- Only `minilm` was run, locally and in the `Eval` workflow: the hybrid variants use the default model, as the rule says. Hybrid with `bge-small` was not measured anywhere. The `Eval` workflow repeats the measurement on the CI machines (pull requests that touch the search code run one chunk setting).
- These are 126 queries over one corpus, and every interval above is wide (roughly plus or minus 0.07 on all queries). A difference smaller than that cannot be seen.

### Cost of one search in a fresh process

`eval/cold-start.mjs`, the real command line in a new process for each run, median of 7 runs, synthetic random unit vectors (the content of the vectors does not change the cost), the query embedded by the real `minilm` q8 model. Machine: Intel Xeon @ 2.30 GHz, 4 logical cores, Linux 6.18, Node 22.23.5. Results in `eval/results/linux-sandbox-hybrid/cold-start.json`.

| Chunks | keyword | semantic | hybrid |
| ------ | ------- | -------- | ------ |
| 1,000  | 64 ms   | 288 ms   | 291 ms |
| 10,000 | 63 ms   | 334 ms   | 331 ms |
| 50,000 | 66 ms   | 521 ms   | 481 ms |

Hybrid costs what semantic costs, because loading the model and reading the vectors dominate and the keyword half adds a few milliseconds. The hybrid figure at 50,000 being lower than the semantic one is noise between runs, not a speed-up. Windows and macOS were not measured.

### What was not measured, and deviations

- **Windows, macOS and Node 24 were not run locally.** The first real checks are the `Check` jobs (which include the real-file-system tests) and the `Compat (node 24, ubuntu-latest)` job for the code; the `Watch e2e` jobs for the real program on Windows and macOS. Recursive `fs.watch` is implemented differently on each system (inotify through Node's own folder walk on Linux, ReadDirectoryChangesW on Windows, FSEvents on macOS). Behaviours such as the exact events of a rename, delivery delay and the name casing are why events are only hints. Nothing in the design depends on them, but it has only been seen working on Linux.
- **Linux inotify limits** (`fs.inotify.max_user_watches`) were not tested. A recursive watch on a very large tree can run out; the watcher reports the error and falls back to full passes, but does not keep a watch on the folders it could not cover.
- **Network and removable file systems** (NFS, SMB, FUSE, a USB drive) were not tested. Events on them are often not delivered at all; `--rescan-every` is the remedy.
- **Hybrid with `bge-small`** was not measured (see above).
- **The cost table** is Linux only, with random vectors.
- **Memory use** of a long-running watcher was not measured over days. The model is released after 60 s idle.
- **A change made to a file in the instant between the check and the read** is picked up by the next hint for that file (the file's mtime has changed again) but a writer that changes a file without changing its size or mtime stamp inside the timestamp resolution would be missed by any size and mtime check. That limit is the same as for `dowse index`.
- **Deviation from the assignment text:** the unit tests for the watcher, the lock and the command call the command in-process with injected source and clock (as the assignment asks), and the real-fs tests call it in-process too, with the real `fs.watch`. The tests that run the real built binary as a separate process are in the end-to-end script, which is in the informational `Watch` workflow, not in `Check`.
