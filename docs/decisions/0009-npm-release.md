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

**Not evaluated.** Replacing the native runtime by a WebAssembly one (`onnxruntime-web`) to avoid the download was not tried and not measured, so nothing is claimed about its speed, size or memory. A package-level override was not relied on.

## What is checked before publishing

`verify:pack` installs the packed tarball into a throwaway prefix and drives the installed binary. It also checks that the tarball contains `dist/cli.js` and none of the bench, docs, tests or spikes folders. `scripts/check-release.mjs` refuses a tag that is not exactly `v` plus the package version.
