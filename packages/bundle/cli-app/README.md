---
description: "The dsh profile for native terminal conversations and one-shot coding tasks."
kind: "package-bundle"
---

# `@deepseek-ai/dsh-cli-app`

English | [中文](README.zh.md)

## Summary

Run `dsh cli` in a project to keep one Agent and Session across prompts. The app uses the models, credentials, tools and sandbox of [dsh-base](../base/README.md).

## Table of Contents

- [Use this package](#use-this-package)
- [Terminal interaction](#terminal-interaction)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Run `pnpm run build:cli` after installing dependencies. Start the local build with `scripts/dsh cli` or link it with `scripts/install-cli.sh --no-build`. The `deepseek` link forwards arguments to `dsh cli`.

See the [Linux terminal guide](../../../docs/linux-cli.md) for installation, commands and troubleshooting.

<a id="terminal-interaction"></a>
## Terminal interaction

End a line with a backslash to continue it. Ctrl+C cancels a turn. Ctrl+D on an empty line closes the terminal. The app writes replies to stdout and prompts and tool progress to stderr. Each approval grants one operation. Supplying a prompt runs one task and rejects requests for interactive approval.

On resume, `historySize` restores recent single-line user prompts from the session, up to 30 by default. `diffLines` limits each file tool preview to 12 lines by default. Zero disables the corresponding display feature. For a single task, `--json` returns the status, reply and any available session ID and cumulative usage.

<a id="model-experience"></a>
## Model Experience

### Terminal coding agent

#### What the model sees

The profile supplies `You are a coding agent powered by the {{model}} model.` and submits each prompt as a user message. The base plugins supply working directory context and tool schemas.

#### Token effect

The short persona is fixed. User input and tool results vary by turn.

#### KV Cache effect

Consecutive turns append to the same conversation. Changing the model or tool list can affect prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Restart to reload** — the profile disables HMR for the lifetime of the terminal.
- **Trusted plugins** — another plugin writing to stdout can interfere with redirected output.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
