import { UsageError } from '../errors.js';
import { COMMANDS, COMMAND_WORDS, flagsOf } from './spec.js';

export const SHELLS = ['bash', 'zsh', 'fish', 'powershell'] as const;
export type Shell = (typeof SHELLS)[number];

const SEARCH_MODES = ['keyword', 'semantic', 'hybrid'];
const COMPLETION_SHELLS = SHELLS.join(' ');

function flagsFor(word: string): string[] {
  const sub = COMMANDS.find((c) => c.name.split(' ')[0] === word && c.name.includes(' '));
  const spec = COMMANDS.find((c) => c.name === word) ?? sub;
  return spec ? flagsOf(spec) : [];
}

function modelFlags(): string[] {
  return flagsOf(COMMANDS.find((c) => c.name === 'model download')!);
}

function bash(): string {
  const cases = COMMAND_WORDS.filter((w) => w !== 'model' && w !== 'completion')
    .map((w) => `    ${w}) opts="${flagsFor(w).join(' ')}" ;;`)
    .join('\n');
  return `# bash completion for dowse
_dowse() {
  local cur prev words cword opts
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "${COMMAND_WORDS.join(' ')} --help --version" -- "$cur") )
    return
  fi
  if [ "$prev" = "--mode" ]; then
    COMPREPLY=( $(compgen -W "${SEARCH_MODES.join(' ')}" -- "$cur") )
    return
  fi
  case "\${COMP_WORDS[1]}" in
${cases}
    model)
      if [ "$COMP_CWORD" -eq 2 ]; then opts="download status"; else opts="${modelFlags().join(' ')}"; fi ;;
    completion) opts="${COMPLETION_SHELLS}" ;;
    *) opts="" ;;
  esac
  COMPREPLY=( $(compgen -W "$opts" -- "$cur") )
}
complete -o default -F _dowse dowse
`;
}

function zsh(): string {
  const cases = COMMAND_WORDS.filter((w) => w !== 'model' && w !== 'completion')
    .map((w) => `    ${w}) opts=(${flagsFor(w).join(' ')}) ;;`)
    .join('\n');
  return `#compdef dowse
# zsh completion for dowse
_dowse() {
  local -a opts
  if (( CURRENT == 2 )); then
    opts=(${COMMAND_WORDS.join(' ')} --help --version)
    compadd -a opts
    return
  fi
  if [[ $words[CURRENT-1] == --mode ]]; then
    opts=(${SEARCH_MODES.join(' ')})
    compadd -a opts
    return
  fi
  case $words[2] in
${cases}
    model)
      if (( CURRENT == 3 )); then opts=(download status); else opts=(${modelFlags().join(' ')}); fi ;;
    completion) opts=(${COMPLETION_SHELLS}) ;;
    *) opts=() ;;
  esac
  compadd -a opts
  _files
}
compdef _dowse dowse
`;
}

function fish(): string {
  const lines = ['# fish completion for dowse', 'complete -c dowse -f'];
  for (const c of COMMANDS.filter((x) => !x.name.includes(' '))) {
    lines.push(
      `complete -c dowse -n '__fish_use_subcommand' -a ${c.name} -d '${c.summary.replaceAll("'", "\\'")}'`,
    );
  }
  lines.push(`complete -c dowse -n '__fish_use_subcommand' -a '--help --version'`);
  for (const c of COMMANDS) {
    const [first, second] = c.name.split(' ') as [string, string | undefined];
    const when = second
      ? `'__fish_seen_subcommand_from ${first}; and __fish_seen_subcommand_from ${second}'`
      : `'__fish_seen_subcommand_from ${first}'`;
    for (const flag of flagsOf(c)) lines.push(`complete -c dowse -n ${when} -l ${flag.slice(2)}`);
  }
  lines.push(
    `complete -c dowse -n '__fish_seen_subcommand_from model; and not __fish_seen_subcommand_from download status' -a 'download status'`,
    `complete -c dowse -n '__fish_seen_subcommand_from search' -l mode -x -a '${SEARCH_MODES.join(' ')}'`,
    `complete -c dowse -n '__fish_seen_subcommand_from completion' -a '${COMPLETION_SHELLS}'`,
    `complete -c dowse -n '__fish_seen_subcommand_from index watch forget search' -F`,
  );
  return `${lines.join('\n')}\n`;
}

function powershell(): string {
  const table = COMMAND_WORDS.filter((w) => w !== 'completion')
    .map((w) => {
      const flags = w === 'model' ? ['download', 'status'] : flagsFor(w);
      return `    '${w}' = @(${flags.map((f) => `'${f}'`).join(', ')})`;
    })
    .join('\n');
  return `# PowerShell completion for dowse
Register-ArgumentCompleter -Native -CommandName dowse -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $words = $commandAst.CommandElements | ForEach-Object { $_.ToString() }
  $table = @{
${table}
    'completion' = @(${SHELLS.map((s) => `'${s}'`).join(', ')})
  }
  if ($words.Count -le 1 -or ($words.Count -eq 2 -and $wordToComplete -ne '')) {
    $candidates = @(${[...COMMAND_WORDS, '--help', '--version'].map((w) => `'${w}'`).join(', ')})
  } elseif ($words[-1] -eq '--mode' -or $words[-2] -eq '--mode') {
    $candidates = @(${SEARCH_MODES.map((m) => `'${m}'`).join(', ')})
  } elseif ($table.ContainsKey($words[1])) {
    $candidates = $table[$words[1]]
  } else {
    $candidates = @()
  }
  $candidates | Where-Object { $_ -like "$wordToComplete*" } |
    ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
}
`;
}

export function completionScript(shell: string): string {
  switch (shell) {
    case 'bash':
      return bash();
    case 'zsh':
      return zsh();
    case 'fish':
      return fish();
    case 'powershell':
      return powershell();
    default:
      throw new UsageError(`unknown shell '${shell}' (choose ${SHELLS.join(', ')})`);
  }
}
