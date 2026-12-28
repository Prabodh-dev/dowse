# bash completion for dowse
_dowse() {
  local cur prev words cword opts
  COMPREPLY=()
  cur="${COMP_WORDS[COMP_CWORD]}"
  prev="${COMP_WORDS[COMP_CWORD-1]}"
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "index search watch model status doctor forget completion --help --version" -- "$cur") )
    return
  fi
  if [ "$prev" = "--mode" ]; then
    COMPREPLY=( $(compgen -W "keyword semantic hybrid" -- "$cur") )
    return
  fi
  case "${COMP_WORDS[1]}" in
    index) opts="--max-file-size --max-pages --doc-timeout --no-embed --model --verbose --no-color" ;;
    search) opts="--mode --limit --chunks --path --json --no-color" ;;
    watch) opts="--max-file-size --max-pages --doc-timeout --no-embed --verbose --debounce --rescan-every --no-color" ;;
    status) opts="--json --no-color" ;;
    doctor) opts="--json --no-color" ;;
    forget) opts="--all --yes --no-color" ;;
    model)
      if [ "$COMP_CWORD" -eq 2 ]; then opts="download status"; else opts="--model --yes --no-color"; fi ;;
    completion) opts="bash zsh fish powershell" ;;
    *) opts="" ;;
  esac
  COMPREPLY=( $(compgen -W "$opts" -- "$cur") )
}
complete -o default -F _dowse dowse
