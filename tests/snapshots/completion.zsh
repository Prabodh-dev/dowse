#compdef dowse
# zsh completion for dowse
_dowse() {
  local -a opts
  if (( CURRENT == 2 )); then
    opts=(index search watch model status doctor forget completion --help --version)
    compadd -a opts
    return
  fi
  if [[ $words[CURRENT-1] == --mode ]]; then
    opts=(keyword semantic hybrid)
    compadd -a opts
    return
  fi
  case $words[2] in
    index) opts=(--max-file-size --max-pages --doc-timeout --no-embed --model --verbose --no-color) ;;
    search) opts=(--mode --limit --chunks --path --json --no-color) ;;
    watch) opts=(--max-file-size --max-pages --doc-timeout --no-embed --verbose --debounce --rescan-every --no-color) ;;
    status) opts=(--json --no-color) ;;
    doctor) opts=(--json --no-color) ;;
    forget) opts=(--all --yes --no-color) ;;
    model)
      if (( CURRENT == 3 )); then opts=(download status); else opts=(--model --yes --no-color); fi ;;
    completion) opts=(bash zsh fish powershell) ;;
    *) opts=() ;;
  esac
  compadd -a opts
  _files
}
compdef _dowse dowse
