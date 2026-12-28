import { MODEL_KEYS } from '../model/manifest.js';

export interface OptionSpec {
  flag: string;
  /** The value's placeholder, for options that take one. */
  value?: string;
  description: string;
  default?: string;
}

export interface CommandSpec {
  /** What is typed: `index`, `model download`. */
  name: string;
  summary: string;
  usage: string;
  /** What the command works on, listed before the options. */
  args?: { name: string; description: string }[];
  options: OptionSpec[];
  examples: string[];
}

const NO_COLOR_OPTION: OptionSpec = {
  flag: '--no-color',
  description: 'Print without colour (the NO_COLOR variable does the same)',
};

const LIMIT_OPTIONS: OptionSpec[] = [
  {
    flag: '--max-file-size',
    value: '<size>',
    description: 'Skip files bigger than this (500k, 2m, 1g); applies to every file',
    default: '1m for text files, 50m for PDF and Word files',
  },
  {
    flag: '--max-pages',
    value: '<n>',
    description: 'Skip PDF files with more pages than this',
    default: '2000',
  },
  {
    flag: '--doc-timeout',
    value: '<seconds>',
    description: 'Give up on a PDF or Word file that takes longer than this to read',
    default: '60',
  },
];

export const COMMANDS: readonly CommandSpec[] = [
  {
    name: 'index',
    summary: 'Read the files in folders into the index (text, PDF and Word)',
    usage: 'dowse index [options] <folder>...',
    args: [{ name: '<folder>', description: 'A folder to index; it is searched recursively' }],
    options: [
      ...LIMIT_OPTIONS,
      { flag: '--no-embed', description: 'Index the words only; make no embeddings' },
      {
        flag: '--model',
        value: `<${MODEL_KEYS.join('|')}>`,
        description: 'The installed model to embed with',
        default: 'the model the index already uses, else minilm',
      },
      { flag: '--verbose', description: 'List every file that was skipped, with the reason' },
      NO_COLOR_OPTION,
    ],
    examples: ['dowse index ~/notes ~/papers', 'dowse index --no-embed --verbose ./reports'],
  },
  {
    name: 'search',
    summary: 'Search the index (keyword, semantic or hybrid)',
    usage: 'dowse search [options] <query>',
    args: [
      {
        name: '<query>',
        description: 'Words to look for; "in quotes" is a phrase and conf* is a prefix',
      },
    ],
    options: [
      {
        flag: '--mode',
        value: '<keyword|semantic|hybrid>',
        description: 'How to search; semantic and hybrid need an installed model',
        default: 'hybrid, or keyword when no model is installed',
      },
      {
        flag: '--limit, -n',
        value: '<n>',
        description: 'Show at most this many results',
        default: '10',
      },
      {
        flag: '--chunks',
        description: 'Show every matching passage instead of one result per file',
      },
      { flag: '--path', value: '<folder>', description: 'Only search files under this folder' },
      { flag: '--json', description: 'Print the results as JSON (see the README for the fields)' },
      NO_COLOR_OPTION,
    ],
    examples: [
      'dowse search "quarterly budget"',
      'dowse search --mode keyword --json --limit 5 ferry',
    ],
  },
  {
    name: 'watch',
    summary: 'Keep the index current while it runs (Ctrl+C stops it)',
    usage: 'dowse watch [options] [<folder>...]',
    args: [
      {
        name: '<folder>',
        description: 'Folders to index and watch; without any, every indexed folder is watched',
      },
    ],
    options: [
      ...LIMIT_OPTIONS,
      { flag: '--no-embed', description: 'Index the words only; make no embeddings' },
      { flag: '--verbose', description: 'Print every change and every skipped file' },
      {
        flag: '--debounce',
        value: '<ms>',
        description: 'How long a file must be quiet before it is read',
        default: '500',
      },
      {
        flag: '--rescan-every',
        value: '<minutes>',
        description: 'Also scan the folders again this often',
        default: 'never',
      },
      NO_COLOR_OPTION,
    ],
    examples: ['dowse watch ~/notes', 'dowse watch --verbose --rescan-every 30'],
  },
  {
    name: 'model download',
    summary: 'Download an embedding model (the only command that uses the network)',
    usage: 'dowse model download [options]',
    options: [
      {
        flag: '--model',
        value: `<${MODEL_KEYS.join('|')}>`,
        description: 'Which model to download',
        default: 'minilm',
      },
      { flag: '--yes', description: 'Do not ask for confirmation' },
      NO_COLOR_OPTION,
    ],
    examples: ['dowse model download', 'dowse model download --model bge-small --yes'],
  },
  {
    name: 'model status',
    summary: 'Show which models are installed and which one the index uses',
    usage: 'dowse model status',
    options: [NO_COLOR_OPTION],
    examples: ['dowse model status'],
  },
  {
    name: 'status',
    summary: 'Show what is indexed and where the data lives',
    usage: 'dowse status [options]',
    options: [{ flag: '--json', description: 'Print the same facts as JSON' }, NO_COLOR_OPTION],
    examples: ['dowse status', 'dowse status --json'],
  },
  {
    name: 'doctor',
    summary: 'Check the installation and say what to do about any problem',
    usage: 'dowse doctor [options]',
    options: [{ flag: '--json', description: 'Print every check as JSON' }, NO_COLOR_OPTION],
    examples: ['dowse doctor', 'dowse doctor --json'],
  },
  {
    name: 'forget',
    summary: 'Remove a folder, or everything, from the index',
    usage: 'dowse forget <folder> | dowse forget --all [--yes]',
    args: [{ name: '<folder>', description: 'An indexed folder; its files stay where they are' }],
    options: [
      { flag: '--all', description: 'Remove every folder and every embedding' },
      { flag: '--yes', description: 'With --all: do not ask for confirmation' },
      NO_COLOR_OPTION,
    ],
    examples: ['dowse forget ~/old-notes', 'dowse forget --all --yes'],
  },
  {
    name: 'completion',
    summary: 'Print a tab-completion script for your shell',
    usage: 'dowse completion <bash|zsh|fish|powershell>',
    args: [{ name: '<shell>', description: 'bash, zsh, fish or powershell' }],
    options: [],
    examples: [
      'dowse completion bash > ~/.local/share/bash-completion/completions/dowse',
      'dowse completion powershell >> $PROFILE',
    ],
  },
];

export const COMMAND_WORDS: readonly string[] = [
  ...new Set(COMMANDS.map((c) => c.name.split(' ')[0] as string)),
];

export function findCommand(words: readonly string[]): CommandSpec | undefined {
  const two = words.slice(0, 2).join(' ');
  return COMMANDS.find((c) => c.name === two) ?? COMMANDS.find((c) => c.name === words[0]);
}

/** Every flag a command accepts, long form only, for completion and for suggestions. */
export function flagsOf(spec: CommandSpec): string[] {
  return spec.options
    .flatMap((o) => o.flag.split(',').map((f) => f.trim()))
    .filter((f) => f.startsWith('--'));
}
