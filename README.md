# dowse

dowse is meant to be a local-first, fully offline semantic search tool for your own files. You will point it at folders, it will index them on your machine, and you will search by meaning instead of exact words. Nothing leaves your computer.

## Status

This is the very start of the project. Right now the only thing that works is `dowse --version` and `dowse --help`. There is no indexing and no search yet, and nothing has been published to npm.

The first phase is a measured spike (see [docs/decisions](docs/decisions)) to decide which embedding model, SQLite binding and search approach to build on.

## Run from source

You need Node.js 22.16 or newer and [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm build
node dist/cli.js --version
```

Other scripts: `pnpm test`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`.

## Planned pipeline

1. Walk the chosen folders and read text from supported file types.
2. Split the text into chunks.
3. Turn each chunk into a vector with a small embedding model running on the CPU.
4. Store chunks and vectors in a local SQLite database.
5. At query time, embed the query and return the closest chunks, optionally combined with keyword search.

## License

MIT, see [LICENSE](LICENSE).
