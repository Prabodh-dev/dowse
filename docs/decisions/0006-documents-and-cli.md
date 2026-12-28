# 0006: PDF and Word documents, and the command line

Status: accepted for Linux and Node 22 on the evidence of the sandbox; Windows, macOS and Node 24 are checked only by the informational `Documents` workflow and the required `Package` jobs (see the end of this record). The rule in Part A was written and committed before any library was installed, run or measured. Everything after it (measurements, the choice, the limits, the schema, what was not measured) was added in later commits of the same branch and does not change the rule.

## Why this record exists

Phase 4 lets dowse read PDF and Word (`.docx`) files and polishes the command line. Reading documents means taking in libraries that parse files written by other people, so the choice of library has to satisfy the install rules learned in earlier phases (no install scripts, no downloads, no system programs) as well as being accurate. The rule below decides it.

## Part A: choosing the libraries

### The rule (fixed before any measurement)

A library is eligible only if:

- (a) its license is MIT, Apache-2.0, BSD or ISC for itself and for everything it pulls in;
- (b) a plain `npm install` of the packed tarball runs no install script, builds no native addon and downloads nothing at install time, on all three systems;
- (c) it needs no network and no system programs (no poppler, no LibreOffice, no Python);
- (d) it works on Node 22.16 and Node 24 on Linux, Windows and macOS;
- (e) it has no known vulnerability at high severity (`pnpm audit --prod --audit-level high`).

Among eligible libraries, pick the one with the best text-extraction accuracy on the fixture set below. If two are within one percentage point, take the smaller one (installed size with its dependencies). If still tied, take the one with fewer dependencies.

### Candidates (fixed now)

- **PDF:** `pdfjs-dist` (its legacy build, the one meant for Node) and `unpdf`.
- **docx:** `mammoth`, and a small reader of our own (`own-docx`): the zip library `fflate` plus a small XML tokenizer written in this repository (no XML parser dependency), reading only `word/document.xml`, the headers, the footers, the footnotes and the endnotes, and the tables and lists in them.

No other candidate that fits (a) to (e) is known at the time of writing. `pdf-parse` repackages a pdf.js from 2018 and is not considered. Tools for the old `.doc` format and for OCR are out of scope for this phase.

### How the words of the rule are applied (also fixed before any measurement)

- **Everything it pulls in** means every package that a plain `npm install` of the candidate puts in `node_modules`, optional dependencies included, with the license field of each package's `package.json` (and the license file where the field is missing). An expression such as `(MIT OR Apache-2.0)` is accepted when at least one alternative is on the list. A license that is not on the list, or that cannot be read, makes the library ineligible.
- **Install behaviour (b)** is checked by installing the candidate with plain `npm install` in an empty folder with `--foreground-scripts`, listing every `preinstall`, `install` and `postinstall` script of every installed package (a `package.json` script entry, or a `binding.gyp` that makes npm compile), and recording the network hosts the install contacts (the registry only is allowed). A prebuilt binary that arrives inside a registry package, without a script, is not a build and not a download, but it is counted in the installed size and the number of packages, and it is named in the result.
- **Installed size** is the size in bytes of the candidate's `node_modules` folder after that install, with a candidate that is only a dependency of dowse measured on its own, not on top of dowse's dependencies.
- **Node versions and systems (d)** are checked by running the fixture set on Node 22 and 24 on ubuntu, windows and macos in the informational workflow `Documents`. Locally only the sandbox's Node is available, and the report says which cells were not run. A cell that fails there makes the library ineligible on the evidence of CI only if the failure is the library's, not the runner's.
- **Which accuracy.** The fixtures are below. For each fixture the library extracts the text, the text is split into words (a word is a run of letters or digits, folded to lower case, accents kept), and the fixture's `.expected.txt` lists `required` words and `phrases` (two or more words that must follow each other, in order) and `forbidden` words. The score of a fixture is the share of required words and phrases that were found, or 0 when any forbidden word is present. A fixture that expects no text (the image-only page) scores 1 when the library returns no word at all and 0 otherwise. The accuracy of a library is the mean score over the fixtures of its format. PDF libraries are compared on the PDF fixtures and docx libraries on the docx fixtures.
- **Within one percentage point** means the two accuracies differ by less than or equal to 0.01 on the 0 to 1 scale.
- **Unknown and failing cells.** If a library cannot read a fixture (it throws or hangs for more than the time limit of Part B), that fixture scores 0 for it and the failure is listed.
- **Falls between the lines.** If no candidate of a format is eligible, or if the numbers do not decide cleanly (for example a difference of exactly one point decided by size where the sizes differ by an amount smaller than the spread between runs), dowse does not pick: the record reports the options and the maintainer decides.
- **One run each.** Accuracy is deterministic. Time and memory are reported as the median of 5 runs and are not part of the rule.

### Fixtures

Committed in `tests/fixtures/documents/`, small, written from scratch for this repository (invented text, no real names, no personal data, no copied or licensed text), made by `scripts/make-document-fixtures.mjs` from the file-format specifications with no tool outside Node.js itself (the PDF and zip containers are written by hand, so no dev dependency is added to produce them).

- PDF: a text report with headings and a table; a two-column article; a PDF with no text layer (one page that is an image); a long PDF of 60 or more pages.
- docx: a document with headings and lists; one with a table; one with footnotes, a header and a footer; one with tracked changes (inserted and deleted text) and comments.
- For each, a `.expected.txt` with its required words and phrases and its forbidden words (for example the text of a comment and of a deleted passage).

### What is measured and reported, not decided

Time per page (median of 5), peak memory for the long PDF (maximum resident set size of a child process that extracts it), installed size with dependencies, and the install-script and download check with plain `npm` on all three systems. The numbers are produced on the sandbox and, for all three systems, by the informational workflow `Documents`, and both are committed.

## Part B: extraction, the limits, the schema

### What was chosen

Applying the rule (`node scripts/documents/choose.mjs`, output in the table below) gives **`unpdf` for PDF** and **our own reader (`fflate` plus a small XML tokenizer in `src/extract/xml.ts`) for docx**. Both are exact dependencies (`unpdf` 3.1.0, `fflate` 0.8.4). `unpdf` and `pdfjs-dist` score the same (100 percent) so the rule falls to size: 2.4 MiB with one package against 70.3 MiB with three, of which 68 MiB is an optional prebuilt canvas addon that dowse would never use. `mammoth` is not eligible: its dependency `argparse` 3.0.5 is PSF-2.0 and `pako` 1.0.11 is `(MIT AND Zlib)`, and rule (a) names the licenses that count. Its accuracy (95.2 percent through its HTML output, 87.1 percent through `extractRawText`) would not have won either.

### The measurements

Linux x64 sandbox (4 cores, Node 22.23.5), plain `npm install` of each candidate in an empty folder, five runs, medians. Raw output: `eval/results/documents/linux-sandbox-node22.json`.

| Library               | Format | Eligible      | Accuracy | Installed size | Packages | ms per page | Peak memory, 60 pages |
| --------------------- | ------ | ------------- | -------- | -------------- | -------- | ----------- | --------------------- |
| pdfjs-dist            | pdf    | yes           | 100.0%   | 70.3 MiB       | 3        | 3.70        | 125 MiB               |
| unpdf                 | pdf    | yes           | 100.0%   | 2.4 MiB        | 1        | 3.49        | 76 MiB                |
| mammoth (HTML output) | docx   | no (licenses) | 95.2%    | 4.8 MiB        | 23       | not run     | not run               |
| mammoth (raw text)    | docx   | no (licenses) | 87.1%    | 4.8 MiB        | 23       | not run     | not run               |
| own-docx              | docx   | yes           | 100.0%   | 0.8 MiB        | 1        | not run     | not run               |

All five installed from `registry.npmjs.org` only, ran no install script, compiled nothing, and had no high or critical advisory in `npm audit`. dowse as a whole: the packed tarball grew from 82,644 to 119,714 bytes, and `node_modules` after a plain `npm install` of the tarball with `ONNXRUNTIME_NODE_INSTALL=skip` went from 512 MiB (36 packages) to 515 MiB (38 packages). (With the GPU libraries `pnpm verify:pack` measured 763 MiB.)

How far to trust the 100 percent: the fixtures and `own-docx` were written by the same person, so the reader was shaped by the fixtures it is scored on. mammoth missed text the reader had been written to find (headers, footers and footnotes; it scored 80.6 percent on `notes.docx`). The fixtures are small and cover tables, lists, footnotes, headers, tracked changes and comments, but not every thing Word can make (text boxes, fields, content controls, equations are not covered and may be missed). The measured accuracy is a floor on what the fixtures demand, not a promise about arbitrary files.

### Reading a document

- `src/extract/pdf.ts` gives one section per page with its number. The text of a page is `unpdf`'s text with lines that only wrap joined (a line is joined to the next when it is at least 70 percent as long as the longest line of the page and does not end with `.`, `!`, `?`, `:` or `;`), so a sentence cut by the page width is one sentence again and table rows stay on their own lines. Reading order is the order in the page's content stream, which is the visual order for ordinary files and not for every two-column layout; the `article.pdf` fixture checks that both columns come out whole, not that they come out in reading order.
- `src/extract/docx.ts` gives one section per heading path (`Introduction > Scope`). A heading is a paragraph with an outline level, a style whose outline level says so, or a style named `heading N` or with that id. The title style is not a heading. Text before the first heading has an empty path. Footnotes and endnotes go into the section that refers to them; headers and footers go in a last section with an empty path. Tables become rows with cells joined by `|`. Deleted tracked text and comments are left out.
- Nothing in a document is ever executed. Macros, fields and embedded objects are not read, and the XML tokenizer does not expand entities (an entity a document defines stays as written), skips the DOCTYPE and refuses nesting deeper than 256.
- A file that is not what its extension says, or that is cut short, is `corrupt`. A PDF that asks for a password and an OLE container with a `.docx` name (how Word stores an encrypted document) are `password protected` and never prompt. There is no OCR: a PDF with no text on any page is `scanned` and skipped, and the summary says how many. A document that has no text but is not scanned is `no text`.

### The limits and why those numbers

| Limit                | Default                                                                                    | Option                                               | Why                                                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Size of the file     | 50 MiB for PDF and docx, 1 MiB for text                                                    | `--max-file-size` (applies to every file when given) | Text files above 1 MiB are logs and dumps; real reports and scanned books are tens of MiB.                                                                                                                                                               |
| Pages of a PDF       | 2,000                                                                                      | `--max-pages`                                        | At about 3.5 ms a page the 2,000 pages take seconds, and a book is under 1,500. It stops a generated file from running for minutes.                                                                                                                      |
| Docx unpacked        | 200 MiB in total, 20,000 entries, and no entry over 1 MiB that expands more than 100 times | none                                                 | A real docx is mostly XML that compresses 5 to 20 times. The ratio is only judged for entries over 1 MiB so that tiny parts do not trip it. Declared sizes are read before anything is inflated, and each entry is inflated no further than it declares. |
| Time per document    | 60 seconds                                                                                 | `--doc-timeout`                                      | The longest real file measured here takes well under a second; 60 s is for slow disks and big scans of text.                                                                                                                                             |
| Memory of the worker | heap capped at 1,536 MiB                                                                   | none                                                 | A document that needs more is stopped, not allowed to take the machine.                                                                                                                                                                                  |

A document is read in a worker thread, one at a time, so a stuck or crashing reader cannot take the command down. On a timeout the worker is terminated and the file is skipped as `timed out`, and the old index entry for it, if any, is kept (a document that was fine yesterday is not deleted because today it was slow). The worker starts only for the first document of a run and is replaced after 200 documents. A run that reads only text files never starts it, and the PDF and docx libraries are only ever imported inside it (`tests/documents-index.test.ts` checks both).

How each was tested, all offline: a docx that expands 24 MiB of one letter from under 100 KiB (the ratio rule); two stored entries that together unpack beyond a lowered limit; a central directory that lies about the size (nothing beyond the declared size is read); 20,500 entries; 2,000 nested elements; a defined entity; a 60 page PDF against `--max-pages`; a worker that never answers, with an injected clock (so the test does not wait 60 s) and one that crashes; the scanned and the encrypted PDFs; a truncated PDF and docx; and a copy that is still being written. Memory was not tested directly: the 1,536 MiB heap cap is a setting of the worker (`resourceLimits`), and a test that exhausts it was not written.

### Incremental indexing and the extractor version

A file is read again when its size, modification time or content hash changes, as before. In addition every file row stores the extractor that read it (`plain-text@1`, or `documents@1+sections:45-72-12-560`: the reader version plus the chunk settings). If that string differs from the current one, the file is read again even when nothing about the file changed. Changing the reader, its settings or the chunker therefore re-extracts exactly the files it touches, and only those. Tested with a populated index and a changed version.

### Chunking documents

Text files keep their line-based chunker unchanged (id `lines:45-72-12-560`). Documents use `src/chunk/sections.ts`, which runs the same packing loop (`packUnits` in `src/chunk/lines.ts`, extracted from the line chunker and used by both) with the same numbers (at least 45 and at most 72 words, at most 560 characters, 12 words of overlap), so the token decision of [0004](0004-embedding-runtime-and-chunks.md) holds. The differences, and why: the units packed are sentences, not lines (a PDF has no meaningful lines); a chunk never crosses a section, so it never spans two pages or two headings; a sentence is cut only if it alone is over the limits, and then at a word. Chunks in a page-based document carry the page, and in a docx the heading path.

### Schema version 3

Migration 3 adds `files.extractor` (`TEXT NOT NULL DEFAULT ''`, then set to `plain-text@1` for existing rows) and, on `chunks`, `loc_kind` (`'lines'`, `'page'` or `'heading'`, default `'lines'`), `loc_page` and `loc_heading` (the path as a JSON array). Old rows are read as line locations with the line numbers they had. The migration is tested on a populated version 2 database, and on an empty one. Documents store 0 in `start_line` and `end_line`, which the JSON output shows as `null`.

### The watcher

The watcher uses the same per-path decision as the crawler, so a `.pdf` or `.docx` that appears is read the way `dowse index` would read it. A document that is being copied looks corrupt for a moment: it is tried again after the next quiet period, up to 3 times, and `--verbose` says "could not be read yet (it may still be being written); will try again".

## Part C: the command line

- `dowse --help` lists every command with one line, `dowse <command> --help` (and `dowse help <command>`) shows the usage, every option with its default and two examples. One table in `src/cli/spec.ts` feeds the help, the completion scripts and the suggestions, and the help texts and completion scripts are checked against files in `tests/snapshots/`.
- Unknown commands and options print one line, suggest the closest within two edits (one for words of up to four letters) and exit with 2.
- `dowse doctor` runs ten checks: Node.js against `engines`, the data folder (exists, can be written, other users cannot change it on Linux and macOS), free disk space (problem under 200 MiB), the database (opens, schema version, SQLite `quick_check`), the model (installed, and the one the index uses is installed), the embeddings (missing ones are a problem once the index has a model), the watcher lock (a stale lock is a problem, a live watcher is information) and the document readers (it reads a built-in PDF and docx through the same worker). Each is one line `OK`, `NOTE` or `PROBLEM`, with what to do. It exits 1 if any is a `PROBLEM`, 0 otherwise. `--json` prints `{ok, checks:[{id,status,message,fix}]}`.
- `dowse status --json` prints the same facts as the text.
- `dowse index` and `dowse watch` print progress as whole lines when output is piped (at most one every 5 seconds while scanning, and one per embedding step) and rewrite one line on a terminal. Colour is used only for the match markers in search snippets, only on a terminal, and not when `NO_COLOR` is set to anything non-empty, `--no-color` is passed, or `TERM=dumb`.
- Errors are one line (what happened, what to do) without a stack unless `DOWSE_DEBUG` is set. Exit codes: 0 success (also no results), 1 failure (including `doctor` finding a problem), 2 wrong command line, 130 stopped with Ctrl+C.
- `dowse completion bash|zsh|fish|powershell` prints a short script written by hand around the table of commands and options.

## What was not measured, and where this is weaker than it looks

- Windows, macOS and Node 24 were not run for the library comparison, and the document tests ran on Linux with Node 22 only. The first real evidence for them is the `Documents (<os>)` workflow (Node 22 and 24, informational) and the required `Check` and `Package` jobs, which run the document tests and the packed-install check with a PDF and a docx on all three systems.
- The time per page and the peak memory of the docx readers were not measured, only their accuracy and install behaviour.
- `protected.docx` is only the header an encrypted Word file starts with, not an encrypted document (making a real one needs Word or an implementation of its encryption). `encrypted.pdf` is a real RC4 40-bit encrypted file.
- No OCR, no `.doc`, no PowerPoint, no spreadsheets. A PDF that mixes text pages and scanned pages is indexed for its text pages only, without a note per page.
- Reading order of PDFs follows the content stream. Documents with unusual layouts can come out in an odd order.
- The worker's memory cap was set but never reached in a test.
- The ranking of results from documents was not evaluated against a corpus; only that the right file and location are returned for known words.
