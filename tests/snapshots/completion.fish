# fish completion for dowse
complete -c dowse -f
complete -c dowse -n '__fish_use_subcommand' -a index -d 'Read the files in folders into the index (text, PDF and Word)'
complete -c dowse -n '__fish_use_subcommand' -a search -d 'Search the index (keyword, semantic or hybrid)'
complete -c dowse -n '__fish_use_subcommand' -a watch -d 'Keep the index current while it runs (Ctrl+C stops it)'
complete -c dowse -n '__fish_use_subcommand' -a status -d 'Show what is indexed and where the data lives'
complete -c dowse -n '__fish_use_subcommand' -a doctor -d 'Check the installation and say what to do about any problem'
complete -c dowse -n '__fish_use_subcommand' -a forget -d 'Remove a folder, or everything, from the index'
complete -c dowse -n '__fish_use_subcommand' -a completion -d 'Print a tab-completion script for your shell'
complete -c dowse -n '__fish_use_subcommand' -a '--help --version'
complete -c dowse -n '__fish_seen_subcommand_from index' -l max-file-size
complete -c dowse -n '__fish_seen_subcommand_from index' -l max-pages
complete -c dowse -n '__fish_seen_subcommand_from index' -l doc-timeout
complete -c dowse -n '__fish_seen_subcommand_from index' -l no-embed
complete -c dowse -n '__fish_seen_subcommand_from index' -l model
complete -c dowse -n '__fish_seen_subcommand_from index' -l verbose
complete -c dowse -n '__fish_seen_subcommand_from index' -l no-color
complete -c dowse -n '__fish_seen_subcommand_from search' -l mode
complete -c dowse -n '__fish_seen_subcommand_from search' -l limit
complete -c dowse -n '__fish_seen_subcommand_from search' -l chunks
complete -c dowse -n '__fish_seen_subcommand_from search' -l path
complete -c dowse -n '__fish_seen_subcommand_from search' -l json
complete -c dowse -n '__fish_seen_subcommand_from search' -l no-color
complete -c dowse -n '__fish_seen_subcommand_from watch' -l max-file-size
complete -c dowse -n '__fish_seen_subcommand_from watch' -l max-pages
complete -c dowse -n '__fish_seen_subcommand_from watch' -l doc-timeout
complete -c dowse -n '__fish_seen_subcommand_from watch' -l no-embed
complete -c dowse -n '__fish_seen_subcommand_from watch' -l verbose
complete -c dowse -n '__fish_seen_subcommand_from watch' -l debounce
complete -c dowse -n '__fish_seen_subcommand_from watch' -l rescan-every
complete -c dowse -n '__fish_seen_subcommand_from watch' -l no-color
complete -c dowse -n '__fish_seen_subcommand_from model; and __fish_seen_subcommand_from download' -l model
complete -c dowse -n '__fish_seen_subcommand_from model; and __fish_seen_subcommand_from download' -l yes
complete -c dowse -n '__fish_seen_subcommand_from model; and __fish_seen_subcommand_from download' -l no-color
complete -c dowse -n '__fish_seen_subcommand_from model; and __fish_seen_subcommand_from status' -l no-color
complete -c dowse -n '__fish_seen_subcommand_from status' -l json
complete -c dowse -n '__fish_seen_subcommand_from status' -l no-color
complete -c dowse -n '__fish_seen_subcommand_from doctor' -l json
complete -c dowse -n '__fish_seen_subcommand_from doctor' -l no-color
complete -c dowse -n '__fish_seen_subcommand_from forget' -l all
complete -c dowse -n '__fish_seen_subcommand_from forget' -l yes
complete -c dowse -n '__fish_seen_subcommand_from forget' -l no-color
complete -c dowse -n '__fish_seen_subcommand_from model; and not __fish_seen_subcommand_from download status' -a 'download status'
complete -c dowse -n '__fish_seen_subcommand_from search' -l mode -x -a 'keyword semantic hybrid'
complete -c dowse -n '__fish_seen_subcommand_from completion' -a 'bash zsh fish powershell'
complete -c dowse -n '__fish_seen_subcommand_from index watch forget search' -F
