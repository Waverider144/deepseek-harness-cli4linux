---
description: "原生终端对话和单次编码任务的 dsh profile。"
kind: "package-bundle"
---

# `@deepseek-ai/dsh-cli-app`

[English](README.md) | 中文

## 概述

在项目目录运行 `dsh cli` 即可在同一会话中持续对话。插件沿用 [dsh-base](../base/README.zh.md) 的模型配置、凭据、工具和沙箱。

## 目录

- [使用本包](#use-this-package)
- [终端交互](#terminal-interaction)
- [模型体验](#model-experience)
- [已知限制与待办事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

安装依赖后运行 `pnpm run build:cli`。用 `scripts/dsh cli` 启动本地构建，或用 `scripts/install-cli.sh --no-build` 创建命令链接。`deepseek` 将参数转发给 `dsh cli`。

安装、命令和故障处理见 [Linux 原生终端](../../../docs/linux-cli.zh.md)。

<a id="terminal-interaction"></a>
## 终端交互

输入 `/` 浏览命令或输入 `/help` 查看完整列表。用 `cd` 或 `/cd` 切换会话的工作目录，用 `cd -` 返回上一个目录，用 `pwd` 查看路径。文件工具、Shell 命令和会话查找会跟随新目录，启动配置保持不变。

行尾输入反斜杠可换行。2 秒内连按两次 Esc 中断本轮或丢弃输入，2 秒内连按两次 Ctrl+C 退出 CLI。空行按 Ctrl+D 也可退出。回复写入 stdout，提示和工具进度写入 stderr。每次授权只对当前操作生效。传入提示词时只执行一次任务，并拒绝需要交互审批的请求。

恢复时，`historySize` 从会话中回填最近的单行用户输入，默认 30 条。`diffLines` 限制每次文件工具调用的变更预览，默认 12 行。设为 0 可关闭对应的显示功能。单次任务的 `--json` 输出包含状态、回复以及可用的会话 ID 和累计用量。

<a id="model-experience"></a>
## 模型体验

### 终端编码助手

#### 模型看到什么

profile 提供 `You are a coding agent powered by the {{model}} model.`，并将每条提示作为用户消息提交。基础插件提供工作目录上下文和工具定义。

#### Token 影响

简短的角色说明固定不变。用户输入和工具结果随轮次变化。

#### KV Cache 影响

连续对话会在同一段历史后追加内容。切换模型或更改工具列表可能影响前缀复用。

## 已知限制与待办事项

<a id="known-limitations-and-deferred-work"></a>

- **重启后加载配置**。终端运行期间 profile 禁用 HMR。
- **受信任的插件**。其他插件写入 stdout 可能影响重定向输出。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
