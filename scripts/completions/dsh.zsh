# Source in Zsh after compinit.
_dsh_linux_cli_complete() {
    if [[ ${words[1]:t} == dsh ]]; then
        if (( CURRENT == 2 )); then
            compadd -- cli headless web acp sdk sdk-minimal sdk-preset plugin --profile --help --version
            return
        fi
        [[ ${words[2]} == cli ]] || return 1
        shift words
        (( CURRENT-- ))
    fi
    _arguments \
        '--cwd[Work in this directory]:workspace:_directories' \
        '--resume[Continue a session]::session id:' \
        '--model[Choose a model]:model:' \
        '--json[Write one JSON result]' \
        '--verbose[Show task details]' \
        '--no-color[Disable color]' \
        '(-h --help)'{-h,--help}'[Show help]' \
        '(-V --version)'{-V,--version}'[Show version]' \
        '*:prompt:_files'
}
(( $+_comps[deepseek] )) || compdef _dsh_linux_cli_complete deepseek
# compinit registers _dsh for Distributed Shell even when it isn't installed.
# Replace that default only when PATH resolves to this checkout's launcher.
if (( ! $+_comps[dsh] )) || [[ ${_comps[dsh]} == _dsh && -n ${commands[dsh]-} &&
    ${commands[dsh]:A} == ${${(%):-%N}:A:h:h}/dsh ]]; then
    compdef _dsh_linux_cli_complete dsh
fi
