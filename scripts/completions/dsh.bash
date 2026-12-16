# Source in Bash to complete the terminal profile and its deepseek alias.
_dsh_linux_cli_complete() {
    local current=${COMP_WORDS[COMP_CWORD]} previous=${COMP_WORDS[COMP_CWORD-1]}
    local flags='--cwd --resume --model --json --verbose --no-color --help --version'
    local word
    COMPREPLY=()
    if [[ ${COMP_WORDS[0]##*/} == dsh ]]; then
        if (( COMP_CWORD == 1 )); then
            flags='cli headless web acp sdk sdk-minimal sdk-preset plugin --profile --help --version'
        elif [[ ${COMP_WORDS[1]} != cli ]]; then
            return
        fi
    fi
    case "$previous" in
        --cwd)
            compopt -o filenames
            while IFS= read -r word; do COMPREPLY+=("$word"); done < <(compgen -d -- "$current")
            ;;
        --model|--) return ;;
        *)
            while IFS= read -r word; do COMPREPLY+=("$word"); done < <(compgen -W "$flags" -- "$current")
            ;;
    esac
}
complete -p deepseek &>/dev/null || complete -o default -F _dsh_linux_cli_complete deepseek
complete -p dsh &>/dev/null || complete -o default -F _dsh_linux_cli_complete dsh
