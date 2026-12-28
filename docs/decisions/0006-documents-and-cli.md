# 0006: PDF and Word documents, and the command line

Status: proposed. The rule in Part A was written and committed before any library was installed, run or measured. Everything after it (measurements, the choice, the limits, the schema, what was not measured) is added in later commits of the same branch and does not change the rule.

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

Written after the code, together with the numbers.

## Part C: the command line

Written after the code.

## Measurements, decisions and what was not measured

Added in later commits of this branch.
