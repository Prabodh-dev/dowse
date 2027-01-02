# Changelog

## 0.1.0

The first published version.

- `dowse index <folder...>` reads text files, PDF files and Word (`.docx`) files into a local SQLite index, skipping what the ignore rules and safety limits exclude, and embeds the text in passages when a model is installed.
- `dowse search` in three modes: keyword (SQLite full-text), semantic (by meaning) and hybrid, which is the default and fuses the two. Results say where they are: a line range, a page or a heading. `--json`, `--path` and `--limit` are supported.
- `dowse watch` keeps the index current while it runs.
- `dowse model download` downloads the embedding model once; it is the only command that uses the network. Everything else works offline.
- A vector cache file next to the index makes semantic and hybrid search faster on large indexes; `DOWSE_VECTOR_CACHE=off` turns it off.
- `dowse status`, `dowse forget`, `dowse doctor` and shell completion.
- Measured up to 500,000 chunks; see `BENCHMARKS.md`.
