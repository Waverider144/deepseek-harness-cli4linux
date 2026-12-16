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

<a id="terminal-interaction"></a>
## 终端交互

行尾输入反斜杠可换行。Ctrl+C 中断本轮，空行按 Ctrl+D 退出。回复写入 stdout，提示和工具进度写入 stderr。每次授权只对当前操作生效。传入提示词时只执行一次任务，并拒绝需要交互审批的请求。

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
