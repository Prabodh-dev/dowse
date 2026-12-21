import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

// The source tree is checked for network access. The one exception is src/model/download.ts,
// which runs only for `dowse model download`; it carries an eslint-disable comment that says why.
// The rules below stay in force for every other file, and the network modules stay banned there too.
const NETWORK_MODULE = '^(node:)?(https?|http2|net|tls|dgram|dns)(/.*)?$';
const NETWORK_MESSAGE = 'dowse must not make network requests (see eslint.config.js).';
const NETWORK_GLOBALS = ['fetch', 'WebSocket', 'XMLHttpRequest', 'EventSource'];

export default defineConfig(
  globalIgnores(['dist/', 'node_modules/', 'spikes/results/']),
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      globals: {
        console: 'readonly',
        require: 'readonly',
        globalThis: 'readonly',
        process: 'readonly',
        URL: 'readonly',
        performance: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        setImmediate: 'readonly',
        Buffer: 'readonly',
        clearTimeout: 'readonly',
      },
    },
  },
  {
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ regex: NETWORK_MODULE, message: NETWORK_MESSAGE }] },
      ],
      'no-restricted-globals': [
        'error',
        ...NETWORK_GLOBALS.map((name) => ({ name, message: NETWORK_MESSAGE })),
      ],
      'no-restricted-properties': [
        'error',
        ...NETWORK_GLOBALS.flatMap((property) =>
          ['globalThis', 'global', 'self', 'window'].map((object) => ({
            object,
            property,
            message: NETWORK_MESSAGE,
          })),
        ),
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: `ImportExpression[source.value=/${NETWORK_MODULE.replaceAll('/', '\\/')}/]`,
          message: NETWORK_MESSAGE,
        },
        {
          selector: `CallExpression[callee.name='require'][arguments.0.value=/${NETWORK_MODULE.replaceAll('/', '\\/')}/]`,
          message: NETWORK_MESSAGE,
        },
      ],
    },
  },
  prettier,
);
