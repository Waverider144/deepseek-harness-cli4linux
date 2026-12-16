# Linux 原生终端

[English](linux-cli.md) | 中文

在项目目录运行 `dsh cli` 或 `deepseek`，即可用自然语言查看代码、修改文件和运行测试。终端保留原生滚动与复制功能，无需桌面环境、浏览器或常驻服务。

## 安装并开始对话

在本仓库根目录安装。准备 Bash、Git、C 编译器、带 Node-API 开发头文件的 Node.js 和 pnpm。版本以 [package.json](../package.json) 为准，当前支持 Node.js 24.22.3 至 24.x 最新版或 26.13.1 及以上版本，使用 pnpm 11.28.5。保留 Node.js 的 TypeScript 类型剥离功能。详见[开发指南](development.zh.md)。

如果项目使用旧版 Node.js，可以为 CLI 单独安装工具链。以下可选命令适用于使用 glibc 且装有 npm 的 Linux x86-64。安装器在构建时使用这套工具，启动器直接执行独立的 Node.js，保留终端和项目命令原有的 `PATH`。

```sh
npm install --prefix "$HOME/.local/share/dsh-cli/runtime" --no-save --ignore-scripts --no-audit --no-fund node-linux-x64@24.22.3 pnpm@11.28.5
```

在仓库根目录构建并安装命令。

```sh
./scripts/install-cli.sh
export PATH="$HOME/.local/bin:$PATH"
command -v dsh
command -v deepseek
deepseek --help
```

安装器用 pnpm 或 Corepack 安装锁定的依赖，构建 Host 端所需产物，并在 `~/.local/bin` 创建指向本仓库 [scripts/dsh](../scripts/dsh) 的软链接。它会跳过同名命令和已有文件。可以重复运行，无需 sudo。仓库和依赖需保留在原位置。若命令冲突，可从任意目录使用本仓库的绝对路径运行 `scripts/dsh cli`。

需要自定义安装目录时，把 `DSH_CLI_BIN_DIR` 设为绝对路径，加入 `PATH`，卸载时传入相同值。只想在检出目录开发时，可以单独执行以下步骤。完整的 `pnpm run build` 也可用于安装。

```sh
pnpm install --frozen-lockfile
pnpm run build:cli
./scripts/dsh cli --help
./scripts/install-cli.sh --no-build
```

### 配置凭据

CLI 沿用 Harness 凭据服务和模型提供商设置。已配置密钥的用户可直接启动。要让多个终端共用 DeepSeek 开放平台密钥，先在 Harness 用户目录中准备一个仅本人可读写的文件。

```sh
mkdir -p "${DSH_HOME:-$HOME/.dsh}"
touch "${DSH_HOME:-$HOME/.dsh}/.env"
chmod 600 "${DSH_HOME:-$HOME/.dsh}/.env"
```

用本机编辑器打开 `~/.dsh/.env`（如设置了 `DSH_HOME`，则打开 `$DSH_HOME/.env`）。添加或替换 `DEEPSEEK_API_KEY=<你的密钥>` 这一行，把尖括号和其中的文字一起换成实际密钥。保存文件后重启 CLI。请勿把密钥粘贴到对话或日志中。

如果只想在当前终端使用，可以在 Bash 或 Zsh 中静默读取密钥，让密钥值避开命令历史。

```sh
printf 'DEEPSEEK_API_KEY > '
IFS= read -rs DEEPSEEK_API_KEY
printf '\n'
export DEEPSEEK_API_KEY
```

默认用户目录为 `~/.dsh`，可通过进程环境中的 `DSH_HOME` 指定。启动环境按进程变量、项目 `.env`、用户目录 `.env` 的优先顺序读取。将密钥保存在受保护的用户配置中，避免提交到项目。仅对可信服务设置 `DEEPSEEK_BASE_URL`，可在进程环境或用户目录的 `.env` 中配置。`DSH_*` 变量仅在进程环境中设置。详见[启动环境](../packages/boot/app-boot/README.zh.md)。

### 在项目中工作

切换到项目目录，运行 `deepseek`。首页显示工作目录、模型、权限和会话 ID。先输入“分析这个项目的入口”，再输入“为刚才提到的模块运行测试”。同一会话中的追问会保留上下文。远程登录时分配伪终端，例如 `ssh -t host`，并使用 UTF-8 环境。

```sh
dsh cli
deepseek
deepseek --cwd "$HOME/project"
deepseek --resume
deepseek --resume "$SESSION_ID"
```

按 Enter 提交，行尾输入 `\` 再按 Enter 继续下一行。生成或工具执行期间可直接输入内容并按 Enter 加入 steering 队列，会在下一个步骤边界自动送入模型；`Esc` 先清空当前 steering 草稿，草稿为空时连按两次 `Esc` 中断任务。上下键浏览历史。输入 `/` 打开命令菜单，继续输入前缀可筛选命令。用上下键选择，按 Enter 执行，Tab 补全，Esc 收起。Tab 也能补全常见命令参数、路径和 `@` 后的文件名。提示符前缀会显示当前目录简称及 `[plan]`、`[ro]` 等状态标签。终端无法显示菜单时，输入 `/help` 查看分组命令列表。`NO_COLOR=1` 或 `--no-color` 关闭配色。

**2 秒内连按两次 Ctrl+C** 保存并退出 CLI，生成回复或等待审批时也可以退出。**2 秒内连按两次 Esc** 中断本轮任务或丢弃草稿，返回当前会话。中间按其他键会重置计数。空行按 Ctrl+D 也可退出。

### 在会话中切换工作目录

在 CLI 提示符后逐行输入以下命令。在 `cd` 后输入空格，再按 Tab 即可补全目录名，支持带空格的路径。

```text
pwd
cd ..
cd "My Project"
/pwd
cd -
/cd ~/work
```

`cd` 和 `/cd` 支持相对路径和绝对路径。省略路径时回到主目录，`cd -` 返回当前会话上一次所在的目录。CLI 按字面读取并检查路径，切换失败时仍保留当前目录和上一次的目录。

切换后会话 ID 和上下文保持不变。后续文件操作、Shell 命令、路径补全及工作区写入范围会跟随新目录。父 Shell、已有后台任务和启动环境保持原样。要加载新目录下的 `.env`，请在新目录重启 CLI。如果希望不同项目使用独立上下文，切换目录后输入 `/new`。

## 命令速查

| 命令 | 作用 |
|---|---|
| `/help [command]` | 列出可用命令和快捷键，或查看某条命令的用法。 |
| `cd [directory]`、`/cd [directory]`、`pwd`、`/pwd` | 切换或显示工作目录。 |
| `/status`、`/config` | 查看会话信息，或查看终端设置和沙箱范围。 |
| `/permissions [preset]` | 列出或选择权限预设，范围受启动时的沙箱限制。 |
| `/model [[provider:]id]`、`/models [provider]` | 查看或切换模型，或列出提供商的模型。省略提供商时沿用当前提供商。 |
| `/effort [level]` | 查看或设置模型支持的推理强度，使用 `default` 恢复默认值。 |
| `/usage`、`/context` | 查看累计用量或估算的剩余上下文容量。 |
| `/sessions`、`/resume [id]` | 列出或打开当前目录的会话。支持序号（如 `/resume 1`）或 ID 前缀；省略时恢复最近的其他会话。 |
| `/new`、`/fork` | 新建空白会话，或在一轮对话结束后从当前会话创建分支。 |
| `/rename <title>`、`/history [count]` | 设置会话标题，或显示最近的单行提示词。 |
| `/clear` | 清屏，保留当前会话及历史记录。 |
| `/steering [message\|list\|clear]` | 发送 steering 引导（别名 `/steer`），或查看、清空待发送队列。 |
| `/diff`、`/diff --stat`、`/diff --staged` | 在只读沙箱中查看本地 Git 变更。默认视图只显示未跟踪文件的文件名。 |
| `/review [focus]`、`/init [focus]` | 请 Agent 审查变更，或编写项目的 `AGENTS.md`。 |
| `/plan [message]`、`/plan off` | 进入计划模式并按需提交任务，或退出计划模式。 |
| `/goal [objective]` | 查看或设置持续任务目标。使用 `pause`、`resume`、`edit <objective>` 或 `clear` 管理目标。 |
| `/compact` | 调用内置压缩命令总结较早的上下文。 |
| `/skills [filter]`、`/tools [filter]` | 列出可用技能或工具。输入 `/技能名` 即可调用技能，也可在后面附加说明。 |
| `/mcp`、`/agents`、`/tasks` | 查看 MCP 服务器及工具、子 Agent 或后台任务。 |
| `/feedback <text>` | 为当前会话记录反馈。 |
| `/exit`、`/quit` | 保存并退出 CLI。 |

菜单会列出当前插件注册的命令。切换目录和 `/diff` 在本机完成，无需发送模型请求。`/review`、`/init`、带任务的 `/plan`、执行目标、调用技能和压缩上下文都可能消耗模型额度。计划模式和审查指令沿用当前工具权限。如需只读审查，先输入 `/permissions read-only`。Agent 提交计划后，输入 `y` 批准并离开计划模式，直接按 Enter 保持计划模式。

`--resume` 和 `/resume` 按会话最后使用的工作目录查找。执行 `cd` 后，在新目录运行 `deepseek --resume`，或用 `--cwd` 指定该目录。子 Agent、已绑定预设或需要更宽文件权限的会话会被拒绝。恢复后，上箭头可调出会话中最近的单行输入，无需额外的历史文件。`/clear` 和 `/new` 都不会删除会话。把 `/status` 或 JSON 输出中的 ID 赋给示例里的 `SESSION_ID`。

## 单次任务与管道

给出提示词或重定向 stdin 时，CLI 执行一次任务然后退出。它将提示词和管道内容用一个空行分隔。仅在 stdin、stdout、stderr 都连接终端且未指定提示词和 `--json` 时进入交互模式。先检查要发送的文件、日志和差异，其中的内容将进入模型上下文和会话记录。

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

`--resume` 后的第一个普通参数会被当作会话 ID。用 `--` 分隔省略 ID 的恢复选项与提示词，也可保护以 `-` 开头的提示词。将 `MODEL_ID` 设为已配置的模型 ID 或 `provider:id`。使用 `--help` 查看全部参数，`--version` 输出 Harness 版本。

普通模式将增量回复写入 stdout。提示、工具进度、审批和错误写入 stderr。`--verbose` 增加推理流摘要、工具详情、变更预览和用量，重定向日志前请检查内容。`--json` 的 stdout 为一个 JSON 对象，包含 `code` 和 `text`，任务建立会话后还可包含 `sessionId` 和累计 `usage`，失败时带 `error`。第三方插件向 stdout 写入额外内容会干扰解析。

| 退出码 | 含义 |
|---|---|
| `0` | 任务完成，或正常退出终端。 |
| `1` | 任务执行失败、网络错误或非交互审批被拒绝。 |
| `2` | 参数、配置、凭据或会话选择有误。 |
| `130` | 单次任务被 SIGINT 中断。 |

## 权限和插件

默认 `workspace-write` 允许在工作区和沙箱允许的临时目录内写入。**单次任务也能直接执行策略允许的写操作。** 官方机制要求审批时，终端显示操作参数、路径和理由。只在确认安全后输入 `y` 或 `yes` 授权一次，直接回车拒绝。单次任务遇到审批会拒绝并停止。只读检查可使用 `DSH_PERMISSION_MODE=read-only deepseek`。具体执行边界由[本地沙箱](../packages/sandbox/sandbox-local/README.zh.md)决定。

`dsh cli` 加载 [dsh-base](../packages/bundle/base/README.zh.md) 和 [cli-app](../packages/bundle/cli-app/README.zh.md)。Cordis 负责组装插件。终端插件用 Node.js readline 管理输入，把用户消息交给原有 Agent，订阅流式输出和工具事件，使用官方会话存储、审批与用量服务。文件工具提供已应用的差异，Bash 可运行 Git 和测试。子 Agent 和 [MCP](../packages/mcp/mcp-manager/README.zh.md) 能力取决于已启用的插件及服务端配置。

CLI 最多等待 5 秒，让已配置的 MCP 服务器完成首次连接尝试。连接较慢的服务器仍可在后续对话中提供工具。使用 `/status` 或 `--verbose` 查看连接状态。

将个性化设置放在 `$DSH_HOME/profiles/cli/cordis.patch.yml`，修改后重新启动。以下示例限制可回填的提示词和变更预览的行数。分别设为 `0` 可关闭对应功能。关闭回填仍会保存官方会话记录。

```yaml
- id: cli-app
  config:
    historySize: 30
    diffLines: 12
```

使用 `dsh cli --dump-default-config` 查看内置配置。额外补丁使用 `dsh cli --patch ./extra.yml --cwd "$HOME/project"`，启动器选项应放在应用选项前。补丁路径相对于调用目录，`--cwd` 在读取项目环境和设定沙箱工作区之前生效。

## Shell 补全与排错

在本仓库根目录按所用 Shell 选择一个脚本加载。Zsh 需要已初始化 `compinit`。如需持久启用，可将对应的 `source` 命令改成绝对路径写入自己的 Shell 配置。

```bash
source scripts/completions/dsh.bash
```

```zsh
source scripts/completions/dsh.zsh
```

| 现象 | 处理方法 |
|---|---|
| 找不到 `deepseek` 或版本不符 | 用 `type -a deepseek dsh` 检查 PATH 与同名安装。构建后可直接运行 `./scripts/dsh cli`。 |
| 缺少凭据或提供商 | 检查环境变量、当前用户目录和 `/model`。避免把密钥粘贴到提示词或日志。 |
| 恢复失败 | 用 `--cwd` 回到原工作目录，检查 `DSH_HOME` 和 `/sessions`，并关闭占用该会话的其他进程。 |
| Bash 无法启动沙箱 | 检查 Linux 是否支持可用的 bubblewrap 或 Landlock。安装器发现 `musl-gcc` 时会构建官方 Landlock 启动程序。手动构建可在准备好工具链后运行 `pnpm exec tsx native/system/scripts/build.ts`。 |
| 原生模块构建失败 | 确认 Node.js 版本、开发头文件和 C 编译器匹配，在目标 Linux 主机重新构建。 |
| 终端提示需要输入 | 确保分配了 TTY，或显式传入任务和管道内容。 |

## 卸载和维护

在安装时使用的仓库根目录执行卸载。脚本只移除指向此检出目录的链接，保留 `~/.local/share/dsh-cli/runtime` 中可选的独立工具链、凭据、会话和其他安装。

```sh
./scripts/install-cli.sh --uninstall
```

同步官方上游前，确认工作区干净并检查远程地址。若尚无 `upstream`，可运行 `git remote add upstream https://github.com/deepseek-ai/deepseek-harness.git`。在单独的集成分支合并，重点检查 profile 注册、启动器参数、插件接口和锁文件。合并有冲突时先处理冲突，再执行构建和测试。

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

Linux 终端验收使用 Python 3 标准库创建伪终端，通过真实启动器运行离线模型与项目工具。它使用临时项目和用户目录。真实模型的连通性、额度及响应质量需要另行使用有效凭据验证。
