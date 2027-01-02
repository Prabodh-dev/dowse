# 0009: Publishing to npm

Status: accepted. Written before any release change; the results of the install checks are added at the end.

## The plan

dowse is published to npm as `dowse`, starting with 0.1.0. The name was free when checked (`npm view dowse` answered 404).

**The first version is published by hand.** npm trusted publishing (OIDC) can only be set up for a package that already exists, so the maintainer publishes 0.1.0 once from their own machine with the npm command line, and creates the GitHub release for it. Nothing in the repository publishes that version, and no npm token is created or stored anywhere.

**Every later version is published by a workflow.** After 0.1.0 exists, the maintainer sets up the trusted publisher for this repository and the `Release` workflow on npmjs.com. The workflow runs when a GitHub release is published, checks that the tag is `v` plus the version in `package.json` and that the tagged commit is on `main`, runs the same checks as CI, and publishes with provenance. It has no secret; the publish job is the only one that gets `id-token: write`. If the version is already on the registry the workflow says so and stops without failing.

**The package builds itself before it is packed.** `prepack` runs the TypeScript compiler directly (not through pnpm), because the maintainer publishes with the npm command line, and `npm pack` and `npm publish` then always build first. No `publishConfig.provenance` is set, because it would make a local publish fail.

## The onnxruntime decision

The package depends on `@huggingface/transformers`, which depends on `onnxruntime-node`. That package has an install script. On Linux x64 only, it downloads the CUDA provider libraries (about 260 MiB) from nuget.org unless told to skip; on Windows, macOS and Linux arm64 it downloads nothing. dowse never uses CUDA. The script honours `ONNXRUNTIME_NODE_INSTALL=skip`, the npm setting `onnxruntime-node-install=skip` (so `npm install -g dowse --onnxruntime-node-install=skip`, or a line in `.npmrc`) and the process flag of the same name. With the skip the CPU build is complete.

A package cannot turn this off for the people who install it: npm applies `overrides` only from the root project, and no other route was tested, so none is relied on.

**Decision.** The README documents the skip flag as the recommended install on Linux x64, and the default install is accepted as it is: heavy, but working on a network that reaches nuget.org.

**Not evaluated here.** Replacing the native runtime by a WebAssembly one (`onnxruntime-web`) to avoid the download was not looked at again for this release. It was measured once, for [0004](0004-embedding-runtime-and-chunks.md), and rejected there by a rule written before the measurement (no download and 150 MiB, but different vectors and about four times slower to embed); nothing newer is claimed. A package-level override was not relied on.

## What is checked before publishing

`verify:pack` installs the packed tarball into a throwaway prefix and drives the installed binary. It also checks that the tarball contains `dist/cli.js` and none of the bench, docs, tests or spikes folders. `scripts/check-release.mjs` refuses a tag that is not exactly `v` plus the package version.

## Install checks

Run on Linux x64 (Node.js 22.23.5, npm 10.9.9) with the tarball made by `npm pack`, installed with `npm install -g <tarball> --prefix <temporary folder>`, through the sandbox's package proxy.

| Install                           | Time   | `lib/node_modules` | `libonnxruntime_providers_cuda.so`                 | `dowse --version` |
| --------------------------------- | ------ | ------------------ | -------------------------------------------------- | ----------------- |
| default                           | 18.8 s | 799 MiB (`du -sm`) | present                                            | 0.1.0             |
| `--onnxruntime-node-install=skip` | 4.9 s  | 527 MiB (`du -sm`) | absent (no file with `providers_cuda` in its name) | 0.1.0             |

`dowse doctor` on both installs reports that everything that matters is fine (a data folder that does not exist yet and no index are notes, not problems).

**A network where nuget.org cannot be reached.** The install script honours `GLOBAL_AGENT_HTTPS_PROXY`; pointing it at a closed local port (`http://127.0.0.1:9`) makes the download fail with `ECONNREFUSED`. The default install then **fails**: the script ends with an uncaught exception, npm exits with code 1, and nothing is installed (the prefix has no `node_modules`). It does not only warn. With `--onnxruntime-node-install=skip` under the same blocked network the install succeeds and `dowse --version` prints 0.1.0. The README says this in one sentence.

**The command.** `dist/cli.js` starts with `#!/usr/bin/env node`, and so does the file in the tarball (`verify:pack` checks both the listing and the first line). On Linux npm links `bin/dowse` to `dist/cli.js`, and running `bin/dowse` worked. The Windows command shim that npm writes was not run here; the `Package (windows-latest)` job installs the tarball and runs the installed binary there.
