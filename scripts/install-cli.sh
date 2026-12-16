#!/usr/bin/env bash
# Link a local build into the user's PATH. Never replace another installation.
set -euo pipefail
root=$(dirname "$(dirname "$(readlink -f -- "$0")")")
bin=${DSH_CLI_BIN_DIR:-"$HOME/.local/bin"}
mode=${1:-install}
case "$mode" in
  install|--uninstall|--no-build) ;;
  -h|--help)
    echo 'Usage: scripts/install-cli.sh [--no-build|--uninstall]'
    echo 'Install dsh and deepseek in DSH_CLI_BIN_DIR (default ~/.local/bin).'
    echo 'Use --no-build for an existing build, or --uninstall to remove only links to this checkout.'
    exit 0
    ;;
  *) echo 'Usage: scripts/install-cli.sh [--no-build|--uninstall]' >&2; exit 2 ;;
esac
if [[ $# -gt 1 || $bin != /* ]]; then
  echo 'Use a single option and an absolute DSH_CLI_BIN_DIR.' >&2
  exit 2
fi

if [[ $mode == install ]]; then
  (
    cd "$root"
    runtime=$HOME/.local/share/dsh-cli/runtime/node_modules/.bin
    if [[ -x "$runtime/node" ]]; then
      export PATH="$runtime:$PATH"
    fi
    if command -v pnpm >/dev/null; then manager=(pnpm)
    elif command -v corepack >/dev/null; then manager=(corepack pnpm)
    else echo 'Install the pnpm version in package.json or use Corepack.' >&2; exit 2
    fi
    "${manager[@]}" install --frozen-lockfile
    "${manager[@]}" run build:cli
    # build:cli builds the host addon. Include the official Landlock fallback
    # when this host also has the static Linux toolchain.
    if command -v musl-gcc >/dev/null; then
      "${manager[@]}" exec tsx native/system/scripts/build.ts
    elif ! command -v bwrap >/dev/null; then
      echo 'Sandboxed Bash needs usable bubblewrap or the Landlock launcher. See docs/linux-cli.md.' >&2
    fi
  )
fi
if [[ $mode != --uninstall ]]; then
  if [[ ! -f "$root/apps/cli/lib/bin.js" || ! -f "$root/packages/bundle/cli-app/lib/index.js" ]]; then
    echo 'CLI build missing. Run pnpm run build:cli first.' >&2
    exit 2
  fi
  mkdir -p -- "$bin"
fi

for name in dsh deepseek; do
  link=$bin/$name
  if [[ -L $link && $(readlink -- "$link") == "$root/scripts/dsh" ]]; then
    if [[ $mode == --uninstall ]]; then
      unlink -- "$link"
      echo "Removed $link"
    else
      echo "Already installed at $link"
    fi
  elif [[ $mode != --uninstall ]]; then
    if [[ -e $link || -L $link ]] || command -v "$name" >/dev/null; then
      echo "Skipped $name (already exists). You can run $root/scripts/dsh cli directly." >&2
    else
      ln -sT -- "$root/scripts/dsh" "$link"
      echo "Installed $link"
    fi
  fi
done
if [[ $mode != --uninstall && :$PATH: != *":$bin:"* ]]; then
  printf 'Add this directory to PATH in your shell\n  export PATH=%q:$PATH\n' "$bin"
fi
