import { UsageError } from '../errors.js';
import { downloadModel } from '../model/download.js';
import { findInstalled, modelDir, modelsRoot } from '../model/installed.js';
import {
  DEFAULT_MODEL,
  DOWNLOAD_HOST,
  MODEL_KEYS,
  MODELS,
  isModelKey,
  totalSize,
  type ModelManifest,
} from '../model/manifest.js';
import { openStore } from '../store/index.js';
import type { Context } from '../context.js';
import { existsSync } from 'node:fs';
import { dbPathFor, formatBytes, homeFor, parse } from './shared.js';

export const MODEL_USAGE = `usage: dowse model download [--model ${MODEL_KEYS.join('|')}] [--yes]
       dowse model status`;

function manifestFor(ctx: Context, key: string): ModelManifest {
  const override = ctx.modelSource?.manifests?.[key];
  if (override) return override;
  if (!isModelKey(key)) {
    throw new UsageError(`unknown model '${key}' (choose ${MODEL_KEYS.join(' or ')})`);
  }
  return MODELS[key];
}

async function download(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    options: { model: { type: 'string' }, yes: { type: 'boolean' } },
  });
  if (positionals.length > 0) throw new UsageError(MODEL_USAGE);
  const key = typeof values.model === 'string' ? values.model : DEFAULT_MODEL;
  const manifest = manifestFor(ctx, key);
  const home = homeFor(ctx);

  if (findInstalled(home, manifest)) {
    ctx.stdout.write(`The model '${key}' is already installed in ${modelDir(home, manifest)}\n`);
    return 0;
  }

  const dest = modelDir(home, manifest);
  const host = new URL(ctx.modelSource?.baseUrl ?? `https://${DOWNLOAD_HOST}`).host;
  ctx.stdout.write(
    [
      `Model:        ${key} (${manifest.repo}, ${manifest.dtype}, revision ${manifest.revision.slice(0, 7)})`,
      `Download from ${host}`,
      `Files:        ${manifest.files.map((f) => f.path).join(', ')}`,
      `Total size:   ${formatBytes(totalSize(manifest))}`,
      `Destination:  ${dest}`,
      '',
    ].join('\n'),
  );
  if (values.yes !== true) {
    if (!ctx.stdinIsTTY) {
      throw new UsageError('refusing to download without confirmation; pass --yes to confirm');
    }
    if (!(await ctx.confirm('Download this model now? [y/N] '))) {
      ctx.stdout.write('Nothing downloaded.\n');
      return 1;
    }
  }
  await downloadModel({
    manifest,
    destDir: dest,
    ...(ctx.modelSource?.baseUrl !== undefined ? { baseUrl: ctx.modelSource.baseUrl } : {}),
    onFile: (file, state) => {
      if (state === 'downloading') ctx.stdout.write(`  ${file.path} (${formatBytes(file.size)})\n`);
    },
  });
  ctx.stdout.write(`Installed '${key}'. Every file matched its pinned sha256.\n`);
  return 0;
}

async function status(args: string[], ctx: Context): Promise<number> {
  const { positionals } = parse(args, { options: {} });
  if (positionals.length > 0) throw new UsageError(MODEL_USAGE);
  const home = homeFor(ctx);
  ctx.stdout.write(`Models folder: ${modelsRoot(home)}\n`);
  for (const key of MODEL_KEYS) {
    const manifest = manifestFor(ctx, key);
    const installed = findInstalled(home, manifest);
    const name = `${key} (${manifest.repo}, ${manifest.dtype})`;
    // Tests that supply their own loader decide what counts as installed.
    const isInstalled = ctx.embedders ? ctx.embedders.isInstalled(key) : installed !== undefined;
    const state = isInstalled
      ? `installed${installed ? `, ${formatBytes(installed.bytes)}` : ''}`
      : `not installed (dowse model download --model ${key}, ${formatBytes(totalSize(manifest))})`;
    ctx.stdout.write(`  ${name}: ${state}\n`);
  }
  let used = 'no model yet (the index has no embeddings)';
  if (existsSync(dbPathFor(ctx))) {
    const store = await openStore(dbPathFor(ctx));
    try {
      const model = store.getIndexModel();
      if (model) used = `${model.modelId} (${model.dtype}, ${model.dim} dimensions)`;
    } finally {
      store.close();
    }
  }
  ctx.stdout.write(`The index uses: ${used}\n`);
  return 0;
}

export async function runModel(args: string[], ctx: Context): Promise<number> {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'download':
      return download(rest, ctx);
    case 'status':
      return status(rest, ctx);
    default:
      throw new UsageError(MODEL_USAGE);
  }
}
