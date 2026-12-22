# 0002: Phase 1 storage and keyword search

> Update, Phase 2: the chunk size below was changed to about 30 to 50 words, because chunks of 150 to 200 words were far over the embedding model's 256-token limit. See [0003](0003-embeddings-and-evaluation.md). Update, Phase 2b: it is now 45 to 72 words with at most 560 characters, chosen by measurement. See [0004](0004-embedding-runtime-and-chunks.md).

## Decision

Index into one SQLite file through `better-sqlite3`, and rank with FTS5 `bm25()`. No vectors yet.

All database code is behind the `Store` interface in `src/store/types.ts`. Only `src/store/sqlite.ts` imports `better-sqlite3`, and it is loaded with a dynamic `import()` after the Node version check in `src/cli.ts`, so an unsupported Node prints a clear message instead of a native-module crash.

## Schema (user_version 1)

- `roots(id, path UNIQUE, last_indexed_at)`: the folders given to `dowse index`.
- `files(id, root_id, rel_path, abs_path, size, mtime_ms, hash, indexed_at)`, unique on `(root_id, rel_path)`.
- `chunks(id, file_id, ordinal, text, start_line, end_line)`.
- `chunks_fts`: an FTS5 external-content table over `chunks.text`, kept in step by insert, update and delete triggers.

Deleting a file or root deletes its chunks and FTS rows in the same transaction. Migrations run in a transaction and set `PRAGMA user_version`. A database written by a newer version is refused. Tests cover a fresh database, an upgrade from version 0, a failing migration rolling back, and the newer-database refusal.

The connection uses WAL, `synchronous = NORMAL`, a 5 s busy timeout and foreign keys. The data folder is created with mode 0700 and the file with 0600 where the OS supports it. A test opens two connections to the same file.

## Tokenizer

`unicode61 remove_diacritics 2`. It splits on anything that is not a letter or digit, folds case, and folds accents, so `cafe` finds `café`. I did not use `porter` stemming: it makes results harder to explain, and it works on English only. I did not use `trigram`: the index is several times larger and ranking is noisier. The cost is that `budgets` does not match `budget`; a trailing `*` gives prefix matching.

User queries are never passed to FTS5 raw. `buildFtsQuery` quotes every word, keeps quoted phrases, turns a trailing `*` into a prefix match, drops tokens with no letter or digit and caps the query length, so quotes, hyphens, colons and parentheses cannot cause syntax errors. The score printed is `-bm25`, so larger is better.

## Chunking

About 150 to 200 words per chunk, closed at paragraph or line boundaries, with 25 words of overlap. Very long lines are split by words, then by characters, and a chunk never exceeds 2,400 characters. Each chunk records its first and last line. The numbers live in `CHUNK_SETTINGS` in `src/chunk/lines.ts`. They were chosen as a reasonable size for later embedding, not tuned against search quality; nothing here was measured for relevance.

## Crawling

Ignore rules use the `ignore` package, which implements gitignore matching. I did not write a gitignore parser because the edge cases (negation, anchoring, trailing slashes) are easy to get wrong. A `.gitignore` and `.dowseignore` are read in every folder, and deeper files override shallower ones.

A built-in list is always applied and cannot be turned off by ignore files or flags: `.git`, `node_modules`, `dist`, `build`, `.venv`, `__pycache__`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.ssh`, `.aws`, `.npmrc`, `credentials*`, `*.kdbx`, `.netrc`.

Symbolic links are never followed, even inside the root. This is stricter than only refusing links that leave the root, and it removes the loop problem.

## Data location

Linux `$XDG_DATA_HOME/dowse` or `~/.local/share/dowse`, macOS `~/Library/Application Support/dowse`, Windows `%LOCALAPPDATA%\dowse`; `DOWSE_HOME` overrides all three. Tests always set `DOWSE_HOME` to a temporary folder.

## Dependencies

- `better-sqlite3` 13.2.0, pinned: native, about 27 MB unpacked of which about 17 MB are prebuilt binaries for all platforms. It has no install script. Phase 0 found it crashes on Node 22.5 to 22.13, hence `engines >=22.16.0`.
- `ignore` 7.x: about 64 KB, pure JavaScript, no install scripts.
- `@types/better-sqlite3` (dev only).

## Network

An ESLint rule bans `http`, `https`, `http2`, `net`, `tls`, `dgram`, `dns`, `fetch`, `WebSocket` and `XMLHttpRequest` in `src/`. The model download in a later phase will need one explicit, documented exception.

## Measured

One run on a Linux container with 4 CPUs and Node 22.23.5: indexing this repository (120 files, 294 chunks, `node_modules` and `dist` excluded by the default list) took 0.12 s in the tool's own timer and 0.18 s wall time including start-up; one search took 0.06 s wall time. This is a single run on a small tree and says nothing about large folders or other machines. Windows and macOS were not measured.
