# dowse

dowse is a local-first, fully offline search tool for your own files. You point it at folders, it indexes them on your machine, and you search by words, by meaning, or both. It reads text files, PDF files and Word (`.docx`) files, and tells you where each result is: a line range, a page or a heading. Nothing leaves your computer.

## Status

What exists: `dowse index`, `dowse search` in three modes (keyword, semantic and hybrid), `dowse watch` to keep the index current, `dowse model download` for the embedding model, PDF and Word documents, `dowse doctor`, `dowse status --json` and shell completion. Semantic and hybrid search need a small model that you download once; without it dowse falls back to keyword search.

What does not exist yet:

- OCR. A scanned PDF (pages that are pictures) has no text to read and is skipped, and the summary says so.
- The old `.doc` format, PowerPoint, spreadsheets and other formats.

The measured spike that decided the first choices is in [docs/decisions](docs/decisions). The storage design is in [0002](docs/decisions/0002-phase-1-storage.md), and the embedding design, measurements and the model comparison are in [0003](docs/decisions/0003-embeddings-and-evaluation.md). The choice of the embedding runtime and of the chunk size, with the rules they were chosen by, is in [0004](docs/decisions/0004-embedding-runtime-and-chunks.md). The choice of hybrid search as the default, the cost of a search and the design of the watcher are in [0005](docs/decisions/0005-hybrid-search-and-watch.md). The choice of the PDF and Word libraries (by a rule written before the measurements), the safety limits, the schema change and the command line are in [0006](docs/decisions/0006-documents-and-cli.md). The measurements at up to 500,000 chunks and the rule that decided to leave the search path as it is are in [0007](docs/decisions/0007-performance-at-scale.md).

## Install

You need Node.js 22.16 or newer.

On Linux x64, install with the skip flag:

```bash
npm install -g dowse --onnxruntime-node-install=skip
```

On Windows, macOS and Linux arm64:

```bash
npm install -g dowse
```

One of dowse's dependencies, `onnxruntime-node`, downloads about 260 MiB of GPU libraries during `npm install` on Linux x64, and dowse does not use them; the flag (or `onnxruntime-node-install=skip` as a line in `.npmrc`, or `ONNXRUNTIME_NODE_INSTALL=skip` in the environment) avoids the download. Without the flag the install also works, only slower and larger, but if the machine cannot reach `api.nuget.org` the install fails with an error and installs nothing.

Then download the embedding model once, which the semantic and hybrid modes need:

```bash
dowse model download
```

On first use, index a folder and search it: `dowse index ~/notes`, then `dowse search "what I wrote about the move"`. Keyword search works without the model. `dowse doctor` checks the installation.

## Run from source

You need Node.js 22.16 or newer and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm build
node dist/cli.js --help
```

Other scripts: `pnpm test`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm verify:pack`.

## Usage

`dowse --help` lists every command, and `dowse <command> --help` shows its options, their defaults and two examples.

```
dowse index <folder...>      read text, PDF and Word files into the index (and embed them)
dowse search <query>         keyword, semantic or hybrid search
dowse watch [<folder...>]    keep the index current while it runs
dowse model download         download an embedding model (the only command that uses the network)
dowse model status           which models are installed, which one the index uses
dowse status [--json]        what is indexed and where the data lives
dowse doctor [--json]        check the installation and say what to do about a problem
dowse forget <folder>        remove a folder (or --all) from the index
dowse completion <shell>     print a completion script for bash, zsh, fish or powershell
```

**First run, in order.** `dowse model download` (once, optional: without a model only keyword search works), `dowse index ~/notes ~/papers`, `dowse search "quarterly budget"`. Add `dowse watch` in a terminal you leave open if you want the index kept current. If anything looks wrong, `dowse doctor`.

**Completion.** For bash: `dowse completion bash > ~/.local/share/bash-completion/completions/dowse`. The other shells print their script the same way (`zsh`, `fish`, `powershell`); put it where that shell loads completions from, or in its profile.

**Exit codes.** 0 success (also "no results"), 1 failure (a problem the message explains, and `dowse doctor` when it finds a problem), 2 the command line was wrong (unknown command or option, a bad value; the message suggests the closest command or option), 130 stopped with Ctrl+C. Errors are one line, with what to do next. `DOWSE_DEBUG=1` adds a stack trace. Output has no colour unless it is a terminal; `NO_COLOR` or `--no-color` turn colour off.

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

**`--json`** prints an array in all modes with these fields: `rank`, `path`, `root`, `absolutePath`, `startLine`, `endLine`, `location`, `score`, `snippet` and `mode`. Semantic and hybrid hits also carry `model`, and hybrid hits carry `ranks` (`keyword` and `semantic`, `null` when that search did not return the result). `startLine` and `endLine` are the line range for text files, as before, and `null` for PDF and Word files. `location` says where the passage is, by kind:

```
{ "kind": "lines", "startLine": 10, "endLine": 14 }          a text file
{ "kind": "page", "page": 3 }                                 a PDF
{ "kind": "heading", "path": ["Budget", "Q2"] }               a Word file ([] before the first heading)
```

In the normal output the same location follows the file name: `notes.md:10-14`, `report.pdf p. 3`, `plan.docx > Budget > Q2`.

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

## PDF and Word documents

`dowse index` and `dowse watch` read `.pdf` and `.docx` files next to the text files, with the same ignore rules. A passage from a PDF is found by its page, one from a Word file by its heading path (`Introduction > Scope`). Passages never cross a page or a heading, and are cut at sentence ends where they can be. A real run on a folder with a note, a PDF, a Word file and a scanned PDF (model already downloaded, paths shortened):

```
$ dowse index --verbose .
Indexing /home/me/papers
  added 4, updated 0, unchanged 0, removed 0
  skipped 1: no text layer (scanned) 1
    scanned.pdf  (no text layer (scanned))
  done in 0.15 s
Index now holds 4 files in 12 chunks.
Embedding 12 chunks with minilm (q8)
  embedded 12 chunks in 0.1 s (150.0 chunks/s)

$ dowse search --mode keyword scaffolding
1. headings.docx > Budget > Q2  (score 2.96)
   Q2 The second quarter needs timber, paint and two days of [scaffolding]. Order seasoned oak planks…

$ dowse search --mode semantic what does the second quarter cost for building work
Semantic search (model minilm, 12 chunks)
1. headings.docx > Budget > Q2  (score 0.41)
2. report.pdf p. 1  (score 0.17)
3. notes.md:1-3  (score 0.05)
...
```

What is skipped, and why you are told:

- **Scanned PDFs.** dowse does not do OCR. A PDF whose pages have no text layer is skipped as "no text layer (scanned)", counted in the summary, and listed with `--verbose`. A PDF that has some text pages and some scanned ones is indexed for the text pages only.
- **Password-protected files** (an encrypted PDF, an encrypted Word file) are skipped as "password protected". dowse never asks for a password.
- **Corrupt or incomplete files** are skipped as "corrupt or incomplete". `dowse watch` tries a file that looks cut short again after the next quiet period (up to 3 times), because it may still be being copied.
- **Limits.** A PDF or Word file bigger than 50 MiB, a PDF with more than 2,000 pages (`--max-pages`), a Word file that unpacks to more than 200 MiB or compresses suspiciously well (a zip bomb), and a file that takes more than 60 seconds to read (`--doc-timeout`) are skipped, as "too large", "too many pages", "too large when unpacked" and "timed out". `--max-file-size` sets one cap for every file when you give it. The reasons for these numbers, and what each was tested with, are in [0006](docs/decisions/0006-documents-and-cli.md).

Documents are read in a separate thread, and nothing in them is run. The PDF and Word libraries load only when there is a document to read, so indexing a folder of text files does not touch them. A change of the reader or of the passage settings in a new version of dowse makes the next `dowse index` read the affected files again, and says so. Text order in PDFs follows the page's content, which for unusual layouts (some two-column pages) may not be reading order.

## What is indexed and what is never indexed

Indexed: files that decode as UTF-8 text (plain text, markdown, source code), up to 1 MiB each by default, and PDF and Word files, up to 50 MiB each by default (`--max-file-size` changes the cap).

Skipped and counted in the summary (`--verbose` lists them): binary files (a NUL byte in the first 8 KiB), known non-text formats such as images and the old `.doc`, files over the size cap, files that are not valid UTF-8, unreadable files, symbolic links (never followed), and the document cases above.

Files matched by a `.gitignore` (nested ones too) or a `.dowseignore` (same syntax) are not indexed.

These are never indexed, whatever the ignore files say, and there is no option to include them:

`.git`, `node_modules`, `dist`, `build`, `.venv`, `__pycache__`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.ssh`, `.aws`, `.npmrc`, `credentials*`, `*.kdbx`, `.netrc`.

## Performance

A new `dowse search` process on an index of 100,000 chunks, median of 60 runs, with the vector cache file (see Troubleshooting) and without it, on the machines of the `Benchmarks` workflow (GitHub-hosted runners with 3 or 4 cores):

| System                                 | Semantic without the cache | Semantic with it | Hybrid without | Hybrid with it |
| -------------------------------------- | -------------------------- | ---------------- | -------------- | -------------- |
| Ubuntu (AMD EPYC 7763, 4 cores)        | 1,045 ms                   | 710 ms           | 1,043 ms       | 709 ms         |
| Windows (Xeon Platinum 8370C, 4 cores) | 1,222 ms                   | 791 ms           | 1,225 ms       | 791 ms         |
| macOS (Apple M1, 3 cores)              | 639 ms                     | 413 ms           | 554 ms         | 370 ms         |

The cache is on by default and made these searches 32 to 35 percent faster; with it, all three are under one second. The cache file is about 154 MB at 100,000 chunks and is rewritten after each index run that changes something. Most of the remaining time is loading the model (about 330 to 400 ms on Ubuntu and Windows, about 170 ms on macOS). Keyword search needs neither the model nor the cache: 135 ms (Ubuntu), 152 to 154 ms (Windows) and 91 to 103 ms (macOS, two repeats that differ) at 100,000 chunks, and 94 ms at 250,000 on the Linux machine below.

On one Linux machine (4 cores, Xeon 2.30 GHz, 16 GiB, Node.js 22.23.5), without the cache, a semantic search took 640 ms with 100,000 chunks and 1.24 s with 250,000, of which reading the vectors from SQLite was 310 ms and 856 ms. Indexing the Django and Flask documentation (14,178 chunks) with the model took 80 s with 4 workers (177 chunks per second) and 246 s with 1. The index takes about 2.9 KiB per chunk on disk.

The numbers come from shared GitHub-hosted runners, which are not identical from one run to the next, so the ratio between the runs with and without the cache is the reliable part, more than the absolute times.

The indexes above 14,178 chunks are built from the text of that corpus and from derived vectors, which is explained in [BENCHMARKS.md](BENCHMARKS.md) together with the tables for every size, the memory use, what was not measured and the commands to reproduce it. The decisions behind the numbers are [0007](docs/decisions/0007-performance-at-scale.md) and [0008](docs/decisions/0008-vector-cache.md).

## Checking the installation: `dowse doctor`

```
$ dowse doctor
OK      node: Node.js 22.23.5 (dowse needs >=22.16.0)
OK      data-folder: /home/me/.local/share/dowse exists and can be written
OK      data-permissions: mode 755; other users cannot change it
OK      disk: 42.67 GiB free next to the data folder
OK      database: opens fine, schema version 3, 4 files, 12 chunks
OK      integrity: SQLite quick check passed
OK      model: installed: minilm, bge-small; the index uses 'minilm'
OK      vectors: all 12 passages are embedded
OK      watcher: no watcher is running
OK      documents: the PDF and Word readers load and read a built-in sample
Everything that matters is fine.
```

One line per check: `OK`, `NOTE` (worth knowing, nothing to fix, for example no model installed) or `PROBLEM` with `->` and what to do. The exit code is 1 when there is a `PROBLEM`, otherwise 0. `--json` prints `{"ok": true, "checks": [{"id", "status", "message", "fix"}]}`. `dowse status --json` prints the facts of `dowse status` (data folder, database, schema version, files, chunks, embeddings, the model, folders, the watcher) as one object.

## Troubleshooting

- **"no embedding model is installed"** for semantic search: run `dowse model download`. Keyword search works without it, and plain `dowse search` falls back to keyword.
- **The index uses a model that is not installed** (`doctor` says so): run the `dowse model download --model <name>` it names, or index with `--model` to switch (everything is embedded again).
- **A PDF is missing from the results.** Run `dowse index --verbose <folder>`: a scanned PDF (no OCR), a password-protected one, a corrupt one or one over a limit is listed with its reason.
- **"a watcher is running"**: only one `dowse watch` runs at a time and `index` and `forget` wait for it to stop (Ctrl+C in its terminal). A lock left by a crashed watcher is replaced automatically; `doctor` reports it.
- **Linux: `npm install` downloads about 260 MiB of GPU libraries** that dowse does not use. Set `ONNXRUNTIME_NODE_INSTALL=skip` before installing (see "Installing from a tarball").
- **The index file is damaged** (`doctor` says the database cannot be opened or fails its check): move `dowse.db` away from the data folder and index again; the files themselves are never changed.
- **The vector cache file (`vectors.cache`, in the data folder).** `dowse index` and `dowse watch` write a copy of the stored vectors there, so a semantic or hybrid search over the whole index does not have to read them out of the database. The database stays the source of truth: a search uses the file only when it matches the database exactly, and otherwise reads the database as before, so a stale, damaged or missing file only costs time. The file is about 154 MB at 100,000 chunks (about 1.5 KB per chunk). `dowse doctor` says whether it is current. Searches limited with `--path` do not use it. Set `DOWSE_VECTOR_CACHE=off` to neither read nor write it (the file can be deleted at any time).

## Privacy

Everything stays on your machine. The only network requests dowse ever makes happen when you run `dowse model download`, and they go to one host, `huggingface.co` (the file may be served from its download network after a redirect; each hop must be https). `dowse index`, `dowse search`, `dowse watch`, `dowse doctor` and the document readers never make a network request: the embedding model is loaded only from the local models folder, and remote loading is switched off in the library. A lint rule forbids network modules and `fetch` everywhere in `src/` except the one file that downloads the model. (`npm install` of dowse itself downloads GPU libraries on Linux x64 through a dependency's install script; see the section on installing.) The `Model` workflow is built to run index and search with every network call blocked on Linux, Windows and macOS; so far that check has only been run on Linux.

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

## Pipeline

1. Walk the chosen folders and read text from supported file types: text, PDF and Word. (done)
2. Split the text into chunks. (done)
3. Store chunks in a local SQLite database with keyword search. (done)
4. Turn each chunk into a vector with a small embedding model running on the CPU. (done, needs the downloaded model)
5. At query time, embed the query and return the closest chunks. (done)
6. Combine keyword and semantic ranking into one list. (done, hybrid is the default)
7. Keep the index current with a watcher. (done)

## License

MIT, see [LICENSE](LICENSE).
