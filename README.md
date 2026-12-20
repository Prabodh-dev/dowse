# dowse

dowse is meant to be a local-first, fully offline semantic search tool for your own files. You will point it at folders, it will index them on your machine, and you will search by meaning instead of exact words. Nothing leaves your computer.

## Status

Keyword search works. `dowse index` reads text files from folders you choose, and `dowse search` ranks the matching passages with BM25 (SQLite FTS5).

What does not exist yet:

- Semantic search (embeddings). The index only knows words, not meaning.
- PDF, Word and other document formats. Only plain text, markdown and source files are read.
- A published npm package. You run it from source for now.

The measured spike that decided the storage and model choices is in [docs/decisions](docs/decisions). The storage design is in [0002](docs/decisions/0002-phase-1-storage.md).

## Run from source

You need Node.js 22.16 or newer and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm build
node dist/cli.js --help
```

Other scripts: `pnpm test`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm verify:pack`.

## Usage

```
dowse index <folder...> [--max-file-size 1m]
dowse search <query> [--limit N] [--json] [--path <folder>]
dowse status
dowse forget <folder>
dowse forget --all [--yes]
```

A real run on a small folder (paths shortened):

```
$ dowse index demo
Indexing /tmp/demo-root/demo
  added 3, updated 0, unchanged 0, removed 0
  done in 0.01 s
Index now holds 3 files in 3 chunks.

$ dowse search budget
1. notes/meeting.md:1-4  (score 0.56)
   # [Budget] The quarterly [budget] review is on Friday. Bring the travel receipts.

$ dowse search nothingmatches
No results for: nothingmatches

$ dowse index demo
Indexing /tmp/demo-root/demo
  added 0, updated 0, unchanged 3, removed 0
  done in 0.01 s
Index now holds 3 files in 3 chunks.

$ dowse forget demo
Removed /tmp/demo-root/demo (3 files, 3 chunks) from the index.
```

Search words are combined with AND. Put words in double quotes to match a phrase, and end a word with `*` to match a prefix. Punctuation never causes a syntax error. There is no stemming, so `budgets` does not match `budget`. Exit codes: 0 on success (including no results), 2 for wrong usage, 1 for any other error. Set `DOWSE_DEBUG=1` to see a stack trace.

## What is indexed and what is never indexed

Indexed: files that decode as UTF-8 text (plain text, markdown, source code), up to 1 MiB each by default (`--max-file-size` changes the cap).

Skipped and counted in the summary: binary files (a NUL byte in the first 8 KiB), known non-text formats such as PDF and images, files over the size cap, files that are not valid UTF-8, unreadable files, and symbolic links (never followed).

Files matched by a `.gitignore` (nested ones too) or a `.dowseignore` (same syntax) are not indexed.

These are never indexed, whatever the ignore files say, and there is no option to include them:

`.git`, `node_modules`, `dist`, `build`, `.venv`, `__pycache__`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.ssh`, `.aws`, `.npmrc`, `credentials*`, `*.kdbx`, `.netrc`.

## Privacy

Everything stays on your machine. dowse makes no network requests in this version, and a lint rule forbids network modules in `src/`. The index is one SQLite file:

- Linux: `$XDG_DATA_HOME/dowse` or `~/.local/share/dowse`
- macOS: `~/Library/Application Support/dowse`
- Windows: `%LOCALAPPDATA%\dowse`
- Anywhere: set `DOWSE_HOME` to choose the folder.

The index contains the text of the files you indexed. To remove a folder run `dowse forget <folder>`. To remove everything run `dowse forget --all`, or delete the data folder.

## Installing from a tarball

`better-sqlite3` is a native module. Its npm package ships prebuilt binaries and has no install script, so `npm install` of the packed tarball downloads nothing extra and compiles nothing. `pnpm verify:pack` checks this by installing the tarball with plain `npm install` and asserting that no `build/` folder appears. Under pnpm, the root `package.json` sets `ignoredBuiltDependencies` so no build step runs either. Platforms without a prebuilt binary are not supported.

## Planned pipeline

1. Walk the chosen folders and read text from supported file types. (done)
2. Split the text into chunks. (done)
3. Store chunks in a local SQLite database with keyword search. (done)
4. Turn each chunk into a vector with a small embedding model running on the CPU.
5. At query time, embed the query and return the closest chunks, combined with keyword search.

## License

MIT, see [LICENSE](LICENSE).
