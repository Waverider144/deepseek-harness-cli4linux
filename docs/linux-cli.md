# Native Linux terminal

English | [中文](linux-cli.zh.md)

Run `dsh cli` or `deepseek` in a project to explore code, edit files and run tests in natural language. The terminal keeps its native scrollback and copy behavior. No desktop, browser or background server is required.

## Install and start a conversation

Work from the root of this checkout. Install Bash, Git, a C compiler, Node.js with Node-API headers and pnpm. [package.json](../package.json) specifies the supported versions, currently Node.js 24.22.3 through the latest 24.x or 26.13.1 and newer, and pnpm 11.28.5. Keep Node.js TypeScript stripping enabled. See the [development guide](development.md).

If your project uses an older Node.js, you can install private tools for this CLI. The following optional command is for Linux x86-64 with glibc and npm. The installer uses these tools during the build. The launcher runs the private Node.js directly, so your shell and project commands keep their existing `PATH`.

```sh
npm install --prefix "$HOME/.local/share/dsh-cli/runtime" --no-save --ignore-scripts --no-audit --no-fund node-linux-x64@24.22.3 pnpm@11.28.5
```

Build and install the commands from the checkout.

```sh
./scripts/install-cli.sh
export PATH="$HOME/.local/bin:$PATH"
command -v dsh
command -v deepseek
deepseek --help
```

The installer uses pnpm or Corepack to install locked dependencies, builds the Host artifacts and creates links to [scripts/dsh](../scripts/dsh) under `~/.local/bin`. It skips existing commands and files. You can run it repeatedly without sudo. Keep the checkout and its dependencies in place. If a name is taken, use the absolute path to this checkout's `scripts/dsh cli` from any directory.

To use a different destination, set `DSH_CLI_BIN_DIR` to an absolute directory, add it to `PATH` and supply the same value when uninstalling. For local development, you can run the steps below separately. A full `pnpm run build` also prepares the artifacts for installation.

```sh
pnpm install --frozen-lockfile
pnpm run build:cli
./scripts/dsh cli --help
./scripts/install-cli.sh --no-build
```

### Configure credentials

The CLI uses the Harness credential service and model provider settings. Skip this step if your key is already configured. To use a DeepSeek API key across terminals, prepare a private file under your Harness home.

```sh
mkdir -p "${DSH_HOME:-$HOME/.dsh}"
touch "${DSH_HOME:-$HOME/.dsh}/.env"
chmod 600 "${DSH_HOME:-$HOME/.dsh}/.env"
```

Open `~/.dsh/.env` (or `$DSH_HOME/.env` if configured) in a local editor. Add or replace the `DEEPSEEK_API_KEY=<your key>` line, replacing the entire placeholder with your key. Save the file and restart the CLI. Keep the key out of prompts and logs.

For just the current shell, read the key silently in Bash or Zsh to keep it out of command history.

```sh
printf 'DEEPSEEK_API_KEY > '
IFS= read -rs DEEPSEEK_API_KEY
printf '\n'
export DEEPSEEK_API_KEY
```

The default user directory is `~/.dsh`. Select another one with `DSH_HOME` in the process environment. The launcher reads environment values in order of precedence from the process, the project's `.env` and the user directory's `.env`. Keep keys in private user configuration and out of the project repository. Set `DEEPSEEK_BASE_URL` only for a trusted service through the process environment or the user directory's `.env`. Set `DSH_*` variables only in the process environment. See [startup environment](../packages/boot/app-boot/README.md).

### Work in a project

Change to the project directory and run `deepseek`. The greeting shows the working directory, model, permissions and session ID. Ask “What are the entry points in this project?” and then “Run the tests for the module you mentioned.” Follow-ups in the same session retain context. Use a UTF-8 environment and allocate a pseudo-terminal for remote login, for example `ssh -t host`.

```sh
dsh cli
deepseek
deepseek --cwd "$HOME/project"
deepseek --resume
deepseek --resume "$SESSION_ID"
```

Press Enter to submit. End a line with `\` and press Enter to continue. While a turn is running, type and press Enter to queue mid-turn steering for the next step boundary; `Esc` clears a typed steering draft first before double `Esc` interrupts the turn. Up and Down recall input. Type `/` to browse commands, type a prefix to narrow the list, then use Up and Down to select an entry. Enter runs the selection, Tab completes it, and Esc hides the menu. Tab also completes common command arguments, paths and file names after `@`. The prompt shows the current directory name and state badges such as `[plan]` or `[ro]`. Use `/help` on terminals without a menu. `NO_COLOR=1` or `--no-color` disables colors.

Press **Ctrl+C twice** within two seconds to save and exit, including during a reply or approval. Press **Esc twice** within two seconds to interrupt the current task or discard a draft and return to the same conversation. Another key resets the count. Ctrl+D on an empty prompt also exits.

### Change directory during a conversation

Enter these lines at the CLI prompt. Use Tab after `cd ` to complete directory names, including names with spaces.

```text
pwd
cd ..
cd "My Project"
/pwd
cd -
/cd ~/work
```

`cd` and `/cd` accept relative or absolute paths. Omit the path to go home. `cd -` switches back to the previous directory in the open session. The terminal treats the path as text and checks it before switching. A failed change leaves both directories intact.

The conversation keeps its ID and context. Subsequent file operations, shell calls, path completion and the workspace write boundary follow the new directory. The parent shell, running jobs and startup environment stay unchanged. Restart in the new directory to load its `.env`. To keep projects separate, start a new conversation with `/new` after switching.

## Command reference

| Command | Action |
|---|---|
| `/help [command]` | Show the active commands and shortcuts or look up a command. |
| `cd [directory]`, `/cd [directory]`, `pwd`, `/pwd` | Change or print the working directory. |
| `/status`, `/config` | Show session details or terminal settings and sandbox scope. |
| `/permissions [preset]` | List allowed presets or select one within the startup sandbox limit. |
| `/model [[provider:]id]`, `/models [provider]` | Show or switch models, or list a provider's models. A bare ID keeps the current provider. |
| `/effort [level]` | Show supported reasoning levels, choose one or use `default` to reset. |
| `/usage`, `/context` | Show cumulative token counts or the estimated remaining context. |
| `/sessions`, `/resume [id]` | List or open conversations here by index, ID prefix or full ID. Omit the ID for the latest other conversation. |
| `/new`, `/fork` | Start an empty session or branch a conversation after a turn ends. |
| `/rename <title>`, `/history [count]` | Set the title or display recent single-line prompts. |
| `/clear` | Clear the screen and keep the session and history. |
| `/steering [message\|list\|clear]` | Queue steering guidance (alias `/steer`), or list and clear pending steering. |
| `/diff`, `/diff --stat`, `/diff --staged` | Inspect local Git changes in a read-only sandbox. Untracked files appear by name in the default view. |
| `/review [focus]`, `/init [focus]` | Ask the agent to review changes or prepare repository guidance in `AGENTS.md`. |
| `/plan [message]`, `/plan off` | Enter plan mode, optionally submit a task, or leave plan mode. |
| `/goal [objective]` | Show or set a running objective. Use `pause`, `resume`, `edit <objective>` or `clear` to manage it. |
| `/compact` | Ask the built-in command to summarize older context. |
| `/skills [filter]`, `/tools [filter]` | List callable skills or tools. Enter `/skill-name` with optional instructions to invoke a skill. |
| `/mcp`, `/agents`, `/tasks` | Inspect MCP servers and tools, subagents or background jobs. |
| `/feedback <text>` | Record feedback for the current session. |
| `/exit`, `/quit` | Save and close the terminal. |

The menu includes commands registered by the active plugins. Local navigation and `/diff` run without sending a prompt. Commands that submit work, including `/review`, `/init`, `/plan` with a task, goals, skills and compaction, can use model credits. Plan mode and review instructions keep the current tool permissions. For a read-only review, select `/permissions read-only` first. When the agent presents a plan, enter `y` to approve and leave plan mode or press Enter to stay in plan mode.

`--resume` and `/resume` use the session's last working directory. After `cd`, run `deepseek --resume` there or supply `--cwd`. The CLI rejects subagents, sessions with an assigned preset and sessions requiring broader file permissions. The up arrow recalls recent single-line prompts from the session without an extra history file. Both `/clear` and `/new` preserve stored sessions. Use the ID from `/status` or JSON output as `SESSION_ID` in the examples.

## Single tasks and pipes

A prompt or redirected stdin runs a single task and exits. The CLI separates the prompt from piped content with a blank line. Interactive mode requires stdin, stdout and stderr to be terminals, with no prompt or `--json`. Check files, logs and diffs before submitting them. Their contents enter model context and session records.

```sh
deepseek "分析当前项目架构"
deepseek "修复编译错误并运行测试"
git diff | deepseek "审查这些修改"
cat error.log | deepseek "分析错误原因"
deepseek --model "$MODEL_ID" "检查测试覆盖范围"
deepseek --resume -- "继续上次的审查"
deepseek --verbose --no-color "总结项目" >summary.txt
git diff | deepseek --json "审查变更" >review.json
```

The first ordinary argument after `--resume` is a session ID. Use `--` to separate a prompt from an omitted ID or to protect a prompt starting with `-`. Set `MODEL_ID` to a configured model ID or `provider:id`. Use `--help` for all options and `--version` for the Harness version.

Plain output streams replies to stdout. Prompts, tool progress, approvals and errors go to stderr. `--verbose` adds reasoning output, tool summaries, change previews and usage. Check the contents before redirecting logs. `--json` writes one JSON object to stdout with `code` and `text`. Tasks with a session can also include `sessionId` and cumulative `usage`. Failures include `error`. Additional stdout writes from third-party plugins can interfere with parsing.

| Exit status | Meaning |
|---|---|
| `0` | Task complete or normal terminal exit. |
| `1` | Task failure, network error or rejected unattended approval. |
| `2` | Invalid arguments, configuration, credentials or session selection. |
| `130` | SIGINT interrupted a single task. |

## Permissions and plugins

The default `workspace-write` policy permits writes in the workspace and sandbox-approved temporary locations. **Single tasks can also perform permitted writes immediately.** When the Harness asks for approval, the terminal displays the operation arguments, path and reason. Enter `y` or `yes` to grant one operation after reviewing it. Press Enter to reject it. A single task rejects approval requests and stops. Use `DSH_PERMISSION_MODE=read-only deepseek` for a read-only review. See the [local sandbox](../packages/sandbox/sandbox-local/README.md) for enforcement boundaries.

`dsh cli` loads [dsh-base](../packages/bundle/base/README.md) and [cli-app](../packages/bundle/cli-app/README.md). Cordis assembles plugins. The terminal plugin uses Node.js readline, passes user messages to the existing Agent, subscribes to stream and tool events, and uses the Harness session, approval and usage services. File tools supply applied changes. Bash can run Git and tests. Subagents and [MCP](../packages/mcp/mcp-manager/README.md) depend on the enabled plugins and configured servers.

The CLI waits up to five seconds for configured MCP servers to finish their first connection attempt. A slow server can still add tools to later turns. Check connection states with `/status` or `--verbose`.

Put personal settings in `$DSH_HOME/profiles/cli/cordis.patch.yml` and restart the terminal after edits. The example limits recalled prompts and lines in a change preview. Set either value to `0` to disable that feature. Session records are still saved when recall is off.

```yaml
- id: cli-app
  config:
    historySize: 30
    diffLines: 12
```

Inspect the built-in configuration with `dsh cli --dump-default-config`. To add a patch, put launcher flags before application options as in `dsh cli --patch ./extra.yml --cwd "$HOME/project"`. Patch paths are relative to the invoking directory. `--cwd` takes effect before reading the project environment and establishing the sandbox workspace.

## Shell completion and troubleshooting

Source the script for your shell from the repository root. Initialize `compinit` first in Zsh. For persistent completion, add the matching `source` command with an absolute path to your shell configuration.

```bash
source scripts/completions/dsh.bash
```

```zsh
source scripts/completions/dsh.zsh
```

| Symptom | Action |
|---|---|
| Missing `deepseek` or unexpected version | Check PATH and name conflicts with `type -a deepseek dsh`. Run `./scripts/dsh cli` directly after building. |
| Missing credentials or provider | Check environment settings, the active user directory and `/model`. Keep keys out of prompts and logs. |
| Resume fails | Return to the original directory with `--cwd`, check `DSH_HOME` and `/sessions`, and close other processes using that session. |
| Bash cannot start a sandbox | Check for usable bubblewrap or Landlock on Linux. The installer builds the official Landlock launcher when `musl-gcc` is available. For a manual build, prepare the toolchain and run `pnpm exec tsx native/system/scripts/build.ts`. |
| Native module build fails | Match the Node.js version, development headers and C compiler, then rebuild on the target Linux host. |
| The terminal asks for input | Allocate a TTY or provide an explicit prompt or pipe. |

## Uninstall and maintain

Uninstall from the original checkout. The script removes only links to this checkout. It keeps the optional private runtime in `~/.local/share/dsh-cli/runtime`, credentials, sessions and other installations.

```sh
./scripts/install-cli.sh --uninstall
```

Before updating from upstream, check the working tree and remote addresses. If `upstream` is missing, run `git remote add upstream https://github.com/deepseek-ai/deepseek-harness.git`. Merge in a separate integration branch. Review profile registration, launcher flags, plugin APIs and the lockfile. Resolve any merge conflicts before building and testing.

```sh
git status --short
git remote -v
git fetch upstream master
git switch -c integrate/linux-cli feat/linux-cli
git merge upstream/master
pnpm install --frozen-lockfile
pnpm run build:cli
pnpm run test packages/bundle/cli-app/tests apps/cli/tests/args.spec.ts
pnpm run test:expected apps/cli/tests/profiles/cli
```

Linux acceptance tests use the Python 3 standard library to drive a pseudo-terminal through the real launcher with an offline provider and project tools. They use temporary project and user directories. Live connectivity, credits and response quality need a separate test with valid credentials.
