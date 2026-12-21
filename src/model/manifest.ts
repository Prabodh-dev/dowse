/**
 * The models dowse knows how to download, pinned to an exact revision.
 *
 * Every file has its size and sha256 here. The downloader refuses anything that does not match,
 * so changing a model means changing this file in a reviewed commit. The hashes were taken from
 * the Hugging Face file metadata (the LFS sha256 for the model file, the Git blob sha1 for the
 * small files) and then confirmed against a download; scripts/pin-model.mjs does both.
 */
export const MODEL_KEYS = ['minilm', 'bge-small'] as const;
export type ModelKey = (typeof MODEL_KEYS)[number];

export const DEFAULT_MODEL: ModelKey = 'minilm';

/** The model files are fetched from here. Shown to the user before anything is downloaded. */
export const DOWNLOAD_HOST = 'huggingface.co';
export const DOWNLOAD_BASE_URL = `https://${DOWNLOAD_HOST}`;

export interface ManifestFile {
  /** Path inside the repository, with "/" separators. */
  path: string;
  size: number;
  sha256: string;
}

export interface ModelManifest {
  key: ModelKey;
  repo: string;
  /** A full commit hash. Never a branch name. */
  revision: string;
  dtype: 'q8';
  dimension: number;
  pooling: 'mean' | 'cls';
  /** Put in front of a search query (not a document) before it is embedded. */
  queryPrefix: string;
  /** The longest input the model reads, in tokens. */
  maxTokens: number;
  files: readonly ManifestFile[];
}

export const MODELS: Readonly<Record<ModelKey, ModelManifest>> = {
  minilm: {
    key: 'minilm',
    repo: 'Xenova/all-MiniLM-L6-v2',
    revision: '751bff37182d3f1213fa05d7196b954e230abad9',
    dtype: 'q8',
    dimension: 384,
    pooling: 'mean',
    queryPrefix: '',
    maxTokens: 256,
    files: [
      {
        path: 'config.json',
        size: 650,
        sha256: '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7',
      },
      {
        path: 'tokenizer.json',
        size: 711661,
        sha256: 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
      },
      {
        path: 'tokenizer_config.json',
        size: 366,
        sha256: '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
      },
      {
        path: 'special_tokens_map.json',
        size: 125,
        sha256: 'b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3',
      },
      {
        path: 'onnx/model_quantized.onnx',
        size: 22972370,
        sha256: 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
      },
    ],
  },
  'bge-small': {
    key: 'bge-small',
    repo: 'Xenova/bge-small-en-v1.5',
    revision: 'ea104dacec62c0de699686887e3f920caeb4f3e3',
    dtype: 'q8',
    dimension: 384,
    pooling: 'cls',
    queryPrefix: 'Represent this sentence for searching relevant passages: ',
    maxTokens: 256,
    files: [
      {
        path: 'config.json',
        size: 683,
        sha256: 'fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350',
      },
      {
        path: 'tokenizer.json',
        size: 711396,
        sha256: 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66',
      },
      {
        path: 'tokenizer_config.json',
        size: 366,
        sha256: '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
      },
      {
        path: 'special_tokens_map.json',
        size: 125,
        sha256: 'b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3',
      },
      {
        path: 'onnx/model_quantized.onnx',
        size: 34014426,
        sha256: '6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4',
      },
    ],
  },
};

export function isModelKey(value: string): value is ModelKey {
  return (MODEL_KEYS as readonly string[]).includes(value);
}

export function totalSize(manifest: ModelManifest): number {
  return manifest.files.reduce((sum, file) => sum + file.size, 0);
}
