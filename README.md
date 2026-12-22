# dowse

dowse is meant to be a local-first, fully offline semantic search tool for your own files. You will point it at folders, it will index them on your machine, and you will search by meaning instead of exact words. Nothing leaves your computer.

## Status

Keyword search and semantic search both work. Semantic search needs a small embedding model that you download once with `dowse model download`; without it dowse is a keyword search tool.

What does not exist yet:

- Hybrid ranking (keyword and semantic combined into one list). The two modes are separate.
- A file watcher. You run `dowse index` again to pick up changes.
- PDF, Word and other document formats. Only plain text, markdown and source files are read.
- A published npm package. You run it from source for now.

The measured spike that decided the first choices is in [docs/decisions](docs/decisions). The storage design is in [0002](docs/decisions/0002-phase-1-storage.md), and the embedding design, measurements and the model comparison are in [0003](docs/decisions/0003-embeddings-and-evaluation.md). The choice of the embedding runtime and of the chunk size, with the rules they were chosen by, is in [0004](docs/decisions/0004-embedding-runtime-and-chunks.md).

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
dowse search <query> [--mode keyword|semantic] [--limit N] [--json] [--path <folder>]
dowse model download [--model minilm|bge-small] [--yes]
dowse model status
dowse status
dowse forget <folder>
dowse forget --all [--yes]
```

A real run on four short notes (paths shortened, model already downloaded). The first search uses keyword mode, which is the default, and finds nothing because no note contains the word. The semantic search finds the note about brakes anyway:

```
$ dowse index .
Indexing /home/me/notes
  added 4, updated 0, unchanged 0, removed 0
  done in 0.01 s
Index now holds 4 files in 4 chunks.
Embedding 4 chunks with minilm (q8)
  embedded 4 chunks in 0.0 s (210.5 chunks/s)

$ dowse search automobile
No results for: automobile

$ dowse search --mode semantic my automobile makes a noise when slowing down
Semantic search (model minilm, 4 chunks)
1. car.md:1-3  (score 0.33)
   # Car The brake pads squeal when I stop. I should book the vehicle in at the garage for new rotors before the long trip.
2. garden.md:1-3  (score 0.04)
   # Garden The tomatoes need watering every morning, and the basil should be moved into partial shade before the heatwave arrives.
...
```

In keyword mode the words are combined with AND. Put words in double quotes to match a phrase, and end a word with `*` to match a prefix. There is no stemming, so `budgets` does not match `budget`. In semantic mode the score is the cosine similarity between the query and the passage (it can be negative), and every indexed passage is compared, so there is always an answer; a low score means a weak match. Exit codes: 0 on success (including no results), 2 for wrong usage, 1 for any other error. Set `DOWSE_DEBUG=1` to see a stack trace.

`--json` prints an array in both modes. Semantic hits carry two extra fields, `mode` and `model`.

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

**Cost of one search.** Every `dowse search --mode semantic` is a new process. It has to load the model and read all the vectors from SQLite before it can answer. On the test machine (4 cores, Linux, Node 22.23.5) a search took 0.29 s with 1,000 chunks, 0.33 s with 10,000 and 0.50 s with 50,000, measured with random stand-in vectors and the real model; about 0.19 s of that is loading the model, and at 50,000 chunks reading the vectors takes about 0.2 s. Keyword search does not load any of this. Windows and macOS were not measured. See [0003](docs/decisions/0003-embeddings-and-evaluation.md).

## What is indexed and what is never indexed

Indexed: files that decode as UTF-8 text (plain text, markdown, source code), up to 1 MiB each by default (`--max-file-size` changes the cap).

Skipped and counted in the summary: binary files (a NUL byte in the first 8 KiB), known non-text formats such as PDF and images, files over the size cap, files that are not valid UTF-8, unreadable files, and symbolic links (never followed).

Files matched by a `.gitignore` (nested ones too) or a `.dowseignore` (same syntax) are not indexed.

These are never indexed, whatever the ignore files say, and there is no option to include them:

`.git`, `node_modules`, `dist`, `build`, `.venv`, `__pycache__`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.ssh`, `.aws`, `.npmrc`, `credentials*`, `*.kdbx`, `.netrc`.

## Privacy

Everything stays on your machine. The only network requests dowse ever makes happen when you run `dowse model download`, and they go to one host, `huggingface.co` (the file may be served from its download network after a redirect; each hop must be https). `dowse index` and `dowse search` never make a network request: the embedding model is loaded only from the local models folder, and remote loading is switched off in the library. A lint rule forbids network modules and `fetch` everywhere in `src/` except the one file that downloads the model. (`npm install` of dowse itself downloads GPU libraries on Linux x64 through a dependency's install script; see the section on installing.) The `Model` workflow is built to run index and search with every network call blocked on Linux, Windows and macOS; so far that check has only been run on Linux.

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
6. Combine keyword and semantic ranking into one list, and keep the index current with a watcher. (not started)

## License

MIT, see [LICENSE](LICENSE).
