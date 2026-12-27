# dowse

dowse is meant to be a local-first, fully offline semantic search tool for your own files. You will point it at folders, it will index them on your machine, and you will search by meaning instead of exact words. Nothing leaves your computer.

## Status

What exists: `dowse index`, `dowse search` in three modes (keyword, semantic and hybrid), `dowse watch` to keep the index current, and `dowse model download` for the embedding model. Semantic and hybrid search need a small model that you download once; without it dowse falls back to keyword search.

What does not exist yet:

- PDF, Word and other document formats. Only plain text, markdown and source files are read.
- A published npm package. You run it from source for now.

The measured spike that decided the first choices is in [docs/decisions](docs/decisions). The storage design is in [0002](docs/decisions/0002-phase-1-storage.md), and the embedding design, measurements and the model comparison are in [0003](docs/decisions/0003-embeddings-and-evaluation.md). The choice of the embedding runtime and of the chunk size, with the rules they were chosen by, is in [0004](docs/decisions/0004-embedding-runtime-and-chunks.md). The choice of hybrid search as the default, the cost of a search and the design of the watcher are in [0005](docs/decisions/0005-hybrid-search-and-watch.md).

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
dowse index <folder...> [--max-file-size 1m] [--no-embed] [--model minilm|bge-small]
dowse search <query> [--mode keyword|semantic|hybrid] [--chunks] [--limit N] [--json] [--path <folder>]
dowse watch [<folder...>] [--verbose] [--no-embed] [--debounce ms] [--rescan-every minutes]
dowse model download [--model minilm|bge-small] [--yes]
dowse model status
dowse status
dowse forget <folder>
dowse forget --all [--yes]
```

A real run on four short notes (paths shortened, model already downloaded). Keyword search finds nothing for "automobile" because no note contains the word. Semantic and hybrid search find the note about brakes anyway, and a query with words that do appear gets both rankings in the hybrid line:

```
$ dowse index .
Indexing /home/me/notes
  added 4, updated 0, unchanged 0, removed 0
  done in 0.01 s
Index now holds 4 files in 4 chunks.
Embedding 4 chunks with minilm (q8)
  embedded 4 chunks in 0.0 s (173.9 chunks/s)

$ dowse search --mode keyword automobile
No results for: automobile

$ dowse search --mode semantic my automobile makes a noise when slowing down
Semantic search (model minilm, 4 chunks)
1. car.md:1-3  (score 0.32)
   # Car The brake pads squeal when I stop. I should book the vehicle in at the garage for new rotors before the long trip.
2. garden.md:1-3  (score 0.04)
...

$ dowse search brake pads
Hybrid search (keyword and meaning, model minilm, 4 chunks)
1. car.md:1-3  (score 0.0328; keyword #1, semantic #1)
   # Car The [brake] [pads] squeal when I stop. I should book the vehicle in at the…
2. .gitignore:1  (score 0.0161; semantic #2)
...
```

**Modes.** `hybrid` is the default when a model is installed and every chunk has a vector. It runs the keyword search and the semantic search, merges the two rankings by reciprocal rank fusion and shows, for each result, where each search ranked it. If there is no model or the index has no vectors, a plain `dowse search` falls back to keyword search silently, and `--mode hybrid` does the same with a one-line note on stderr (exit code 0). `--mode semantic` still fails with a clear message when it cannot run. The numbers behind the choice, including the fact that hybrid was not shown to be better than semantic alone, are in [0005](docs/decisions/0005-hybrid-search-and-watch.md).

**Results are grouped by file.** All three modes now print one result per file, the best passage of that file, instead of one per passage. This also changes the output of keyword and semantic search compared with earlier versions. `--chunks` prints every passage, as before. `--limit` counts files (or passages with `--chunks`).

In keyword mode the words are combined with AND. Put words in double quotes to match a phrase, and end a word with `*` to match a prefix. There is no stemming, so `budgets` does not match `budget`. In semantic mode the score is the cosine similarity between the query and the passage (it can be negative), and every indexed passage is compared, so there is always an answer; a low score means a weak match. Hybrid scores are sums of `1/(60+rank)` and only mean something compared with each other. Exit codes: 0 on success (including no results), 2 for wrong usage, 1 for any other error. Set `DOWSE_DEBUG=1` to see a stack trace.

`--json` prints an array in all modes with stable fields (`rank`, `path`, `root`, `absolutePath`, `startLine`, `endLine`, `score`, `snippet`) plus `mode`. Semantic and hybrid hits also carry `model`, and hybrid hits carry `ranks` (`keyword` and `semantic`, `null` when that search did not return the result).

### Keeping the index current: `dowse watch`

`dowse watch <folder...>` indexes the folders (the normal incremental pass) and then keeps watching them. `dowse watch` without folders watches every folder already in the index, after a catch-up pass for what changed while nothing was watching. Ctrl+C finishes the batch in progress, closes the database and exits with code 0.

```
$ dowse watch
Indexing /home/me/notes
  added 0, updated 0, unchanged 4, removed 0
All 4 chunks already have embeddings (minilm).
Watching 1 folder (Ctrl+C stops):
  /home/me/notes
2026-12-27T06:20:55Z  added 1, updated 0, removed 0, skipped 0
2026-12-27T06:20:55Z  embedded 1 chunks in 0.0 s
2026-12-27T06:21:05Z  added 0, updated 0, removed 1, skipped 0
```

One line per batch, nothing for a batch that changed nothing, and `--verbose` adds the paths. When a model is installed, new passages are embedded in the background with one worker (`DOWSE_WORKERS` changes that; `--no-embed` turns it off).

How it works, and where it can fail:

- The file system events are only hints. After 500 ms without a new event (`--debounce`; never more than 5 s of waiting) dowse collects the paths, then looks at each one itself and does what the file system says now, not what the event claimed. A file saved through a temporary file and a rename, or deleted again before the batch ran, comes out right. Editors' swap and backup files are treated like any other file: the crawler's rules decide, and one that has vanished is simply not there.
- The rules are the crawler's, from one shared function: the default ignore list, the secret list, `.gitignore` and `.dowseignore` (nested too), binary files, the size cap, symbolic links. A secret file that appears while watching is never indexed. If an ignore file changes, the whole folder is read again. `--max-file-size` must be the same as for `dowse index`.
- Events can be lost, and some systems report a change without a path. A batch with more than 2,000 distinct paths, a watcher error, or an event with no path makes dowse read the whole folder again (the normal incremental pass, so unchanged files cost a stat call and nothing else). `--rescan-every <minutes>` adds a periodic pass as a safety net; it is off by default. On Linux a recursive watch needs one inotify watch per folder, so a very large tree can hit the system limit; dowse then reports the error and falls back to the pass above.
- If a watched folder is removed or becomes unreadable (a drive taken away), dowse says so, keeps what is in the index for it, and goes on with the other folders.
- Only one watcher can run at a time. It holds a lock file in the data folder with its process id; a second `dowse watch` says which process has it and exits. A lock left by a process that is gone is detected and replaced. While a watcher runs, `dowse index` and `dowse forget` refuse with a message that says so, instead of waiting: two writers would embed the same passages twice, and one could delete passages the other is embedding. Searching works as normal. `dowse status` shows whether a watcher runs and which folders it watches.
- Moving a folder is a delete followed by an add.

### Semantic search and the model

The model is downloaded once, on purpose, and never by another command:

```
$ dowse model download
Model:        minilm (Xenova/all-MiniLM-L6-v2, q8, revision 751bff3)
Download from huggingface.co
Files:        config.json, tokenizer.json, tokenizer_config.json, special_tokens_map.json, onnx/model_quantized.onnx
Total size:   22.6 MiB
Destination:  /home/me/.local/share/dowse/models/minilm/q8
```

It prints the host, the files, the size and the destination first and asks for confirmation (pass `--yes` to skip the question; without a terminal it refuses unless you pass `--yes`). Every file is pinned to an exact revision and checked against a sha256 and a size that are written in the source code; a file that does not match is deleted. `bge-small` (33.1 MiB) is the other choice. `minilm` is the default because in the comparison in [0003](docs/decisions/0003-embeddings-and-evaluation.md) the two could not be told apart on retrieval quality, and `minilm` indexes about 1.8 times faster.

- `dowse model status` shows which models are installed (with their size) and which one the index uses.
- Models live in `<data folder>/models/<model>/q8/`. To remove one, delete that folder.
- `dowse index` embeds every chunk when a model is installed, with several worker threads (`DOWSE_WORKERS` sets the number; the default is the smaller of 4 and your cores minus one). `--no-embed` skips that step. Press Ctrl+C to stop: the chunks already embedded are kept and the next `dowse index` does exactly the rest.
- An index uses one model. `dowse index --model bge-small` on an index built with `minilm` says so and embeds everything again for the new model; the old vectors are deleted, never mixed.
- Passages are cut at about 45 to 72 words and at most 560 characters, which keeps about 1 percent or fewer of them over the model's 256-token limit (measured in [0004](docs/decisions/0004-embedding-runtime-and-chunks.md)). The first `dowse index` after a version that changes these numbers re-reads every file, cuts the passages again and says so, and embeds them again if a model is installed.

**Cost of one search.** Every `dowse search --mode semantic` or `--mode hybrid` is a new process. It has to load the model and read all the vectors from SQLite before it can answer. On the test machine (4 cores, Linux, Node 22.23.5) a search took 0.29 s with 1,000 chunks, 0.33 s with 10,000 and 0.50 s with 50,000, measured with random stand-in vectors and the real model; about 0.19 s of that is loading the model, and at 50,000 chunks reading the vectors takes about 0.2 s. Hybrid costs about the same as semantic (0.29 s, 0.33 s and 0.48 s at the same sizes), because the semantic half dominates; keyword search alone takes about 0.065 s and does not load any of this. Windows and macOS were not measured. See [0003](docs/decisions/0003-embeddings-and-evaluation.md).

## What is indexed and what is never indexed

Indexed: files that decode as UTF-8 text (plain text, markdown, source code), up to 1 MiB each by default (`--max-file-size` changes the cap).

Skipped and counted in the summary: binary files (a NUL byte in the first 8 KiB), known non-text formats such as PDF and images, files over the size cap, files that are not valid UTF-8, unreadable files, and symbolic links (never followed).

Files matched by a `.gitignore` (nested ones too) or a `.dowseignore` (same syntax) are not indexed.

These are never indexed, whatever the ignore files say, and there is no option to include them:

`.git`, `node_modules`, `dist`, `build`, `.venv`, `__pycache__`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.ssh`, `.aws`, `.npmrc`, `credentials*`, `*.kdbx`, `.netrc`.

## Privacy

Everything stays on your machine. The only network requests dowse ever makes happen when you run `dowse model download`, and they go to one host, `huggingface.co` (the file may be served from its download network after a redirect; each hop must be https). `dowse index`, `dowse search` and `dowse watch` never make a network request: the embedding model is loaded only from the local models folder, and remote loading is switched off in the library. A lint rule forbids network modules and `fetch` everywhere in `src/` except the one file that downloads the model. (`npm install` of dowse itself downloads GPU libraries on Linux x64 through a dependency's install script; see the section on installing.) The `Model` workflow is built to run index and search with every network call blocked on Linux, Windows and macOS; so far that check has only been run on Linux.

The index is one SQLite file in the data folder:

- Linux: `$XDG_DATA_HOME/dowse` or `~/.local/share/dowse`
- macOS: `~/Library/Application Support/dowse`
- Windows: `%LOCALAPPDATA%\dowse`
- Anywhere: set `DOWSE_HOME` to choose the folder.

The index contains the text of the files you indexed and their vectors. To remove a folder run `dowse forget <folder>`. To remove everything run `dowse forget --all`, or delete the data folder (that also removes the models).

## Installing from a tarball

`better-sqlite3` is a native module. Its npm package ships prebuilt binaries and has no install script, so it downloads nothing extra and compiles nothing. The embedding runtime is `@huggingface/transformers`, which brings `onnxruntime-node` (prebuilt, with an install script) and `sharp` (an image library dowse does not use). What the install does depends on the system:

- On Linux x64 the install script of `onnxruntime-node` downloads GPU libraries (CUDA provider files, about 260 MiB) from `api.nuget.org` during `npm install`. dowse does not use them. Set `ONNXRUNTIME_NODE_INSTALL=skip` in the environment before installing to avoid the download (the package cannot set it for you: an install script of a dependency runs in your environment, not in dowse's). Measured on Linux in a throwaway folder: the install takes about 25 seconds and 730 to 760 MiB, or about 500 MiB with the variable set. Without the embedding runtime it was 28 MiB.
- The `onnxruntime-node` package also carries its prebuilt files for every system (a few DLLs for Windows GPUs among them), so it is large everywhere, but those are part of the package, not downloaded.
- Nothing is downloaded on Windows or macOS beyond the registry packages, according to the install script. That has not been run there yet; the `Package` jobs in CI check it.

Two cheaper runtimes were measured instead and rejected by a rule written before the measurement: `onnxruntime-node` called directly (the same install script and download) and `onnxruntime-web` (no download, 150 MiB, but its vectors differ from the current ones and it embeds about four times slower). The numbers are in [0004](docs/decisions/0004-embedding-runtime-and-chunks.md).

`pnpm verify:pack` installs the tarball with plain `npm install` and checks that nothing was compiled, that only `onnxruntime-node` and `protobufjs` ran an install script, that npm contacted nothing but the registry (and, on Linux x64, `api.nuget.org`), that `ONNXRUNTIME_NODE_INSTALL=skip` really avoids the download, that `node_modules` stays under 1,000 MiB, and that keyword-only commands never load the ONNX runtime. Under pnpm, `ignoredBuiltDependencies` in `package.json` stops pnpm from running any of these scripts. Platforms without a prebuilt binary are not supported.

## Planned pipeline

1. Walk the chosen folders and read text from supported file types. (done)
2. Split the text into chunks. (done)
3. Store chunks in a local SQLite database with keyword search. (done)
4. Turn each chunk into a vector with a small embedding model running on the CPU. (done, needs the downloaded model)
5. At query time, embed the query and return the closest chunks. (done)
6. Combine keyword and semantic ranking into one list. (done, hybrid is the default)
7. Keep the index current with a watcher. (done)

## License

MIT, see [LICENSE](LICENSE).
