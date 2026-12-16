/** Read-only terminal views over the active profile and Agent. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import { createPalette } from './style.ts'
import { diagnostic, displayPath } from './terminal.ts'
import { selection } from './sessions.ts'
import { UsageError, type Options } from './options.ts'

/** Render human-readable rows without printing transport settings or environment values. */
function rows(items: readonly string[], empty: string): string {
  return items.length ? items.join('\n') : empty
}

/**
 * Show the active model’s context window and observed input size.
 * @param ctx - Profile services.
 * @param agent - Active Session owner.
 * @param color - Whether ANSI color is enabled.
 * @returns Latest usage-based estimate and the window reported by the model adapter.
 */
export function contextView(ctx: Context, agent: Agent, color = false): string {
  const palette = createPalette(color)
  const state = ctx.sessionProjections.getProjections(agent.session, ['contextPressure', 'contextBreakdown'])
  if ('error' in state) throw state.error
  const { contextPressure, contextBreakdown } = state.values
  if (!contextPressure) return 'No context meter is available'
  const { projectedTokens, pressureTokens, contextWindow } = contextPressure
  const tokens = projectedTokens ?? pressureTokens
  const lines = [
    palette.key('Context window', 16) + `${contextWindow ?? 'unknown'}`,
    palette.key('Last input', 16) + `${pressureTokens ?? 'not yet reported'}`,
  ]
  if (tokens !== undefined && contextWindow && contextWindow > 0) {
    const remaining = Math.max(0, contextWindow - tokens)
    const pct = Math.round(tokens * 100 / contextWindow)
    const pctText = pct >= 80 ? palette.yellow(`${pct}%`) : `${pct}%`
    lines.push(palette.key('Estimated use', 16) + `${pctText}${palette.dim(' · ')}${remaining} tokens remaining`)
  }
  if (contextBreakdown) {
    const { systemTokens, toolsTokens, messageTokens } = contextBreakdown
    lines.push(palette.key('Approximate', 16) + palette.dim(`${systemTokens} system · ${toolsTokens} tools · ${messageTokens} messages`))
  }
  return lines.join('\n')
}

/**
 * Summarize settings that affect this terminal and its tool calls.
 * @param ctx - Application services.
 * @param agent - Current command scope.
 * @param options - Active display preferences.
 * @returns Non-secret settings for this terminal.
 */
export function configView(ctx: Context, agent: Agent, options: Options): string {
  const palette = createPalette(options.color)
  const { reasoningEffort } = selection(ctx, agent)
  const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
  const plan = ctx.get('planMode')?.get(agent).active
  return [
    palette.key('Profile', 13) + 'cli',
    palette.key('Sandbox', 13) + (policy.mode === 'read-only' ? palette.yellow(diagnostic(policy.mode)) : diagnostic(policy.mode))
      + palette.dim(' · ') + displayPath(policy.workspaceRoot),
    palette.key('Effort', 13) + diagnostic(reasoningEffort ?? 'default'),
    palette.key('Plan mode', 13) + (plan ? palette.yellow('on') : 'off'),
    palette.key('History', 13) + `${options.historySize} prompts`,
    palette.key('Diff preview', 13) + `${options.diffLines} lines`,
    palette.key('Color', 13) + (options.color ? 'on' : 'off'),
    palette.key('Verbose', 13) + (options.verbose ? 'on' : 'off'),
  ].join('\n')
}

function toolNames(ctx: Context, agent: Agent): string[] {
  return ctx.tools.getAll(agent).map(tool => tool.name).sort()
}

/**
 * Filter the scoped tool registry by a literal substring.
 * @param ctx - Profile services.
 * @param agent - Current tool scope.
 * @param query - Optional name fragment.
 * @param color - Whether ANSI color is enabled.
 * @returns Registered tools visible to this Agent.
 */
export function toolsView(ctx: Context, agent: Agent, query: string, color = false): string {
  const palette = createPalette(color)
  const names = toolNames(ctx, agent).filter(name => name.toLowerCase().includes(query.toLowerCase()))
  return rows(names.map(name => palette.cyan(diagnostic(name))), 'No matching tools')
}

/**
 * Group registered MCP tools under their server and connection state.
 * @param ctx - Profile services.
 * @param agent - Current tool scope.
 * @param color - Whether ANSI color is enabled.
 * @returns Server status and tool names without connection arguments or headers.
 */
export function mcpView(ctx: Context, agent: Agent, color = false): string {
  const palette = createPalette(color)
  const names = toolNames(ctx, agent)
  const servers = ctx.get('mcpManager')?.list() ?? []
  return rows(servers.map(({ name, status }) => {
    const tools = names.filter(tool => tool.startsWith('mcp__' + name + '__'))
    const details = tools.length ? '\n  ' + tools.map(tool => palette.dim(diagnostic(tool))).join(palette.dim(', ')) : ''
    const state = status.state === 'connected'
      ? palette.green(status.state)
      : status.state === 'failed'
        ? palette.red(status.state)
        : palette.yellow(status.state)
    return palette.cyan(diagnostic(name)) + palette.dim(' · ') + state + details
  }), 'No MCP servers configured')
}

/**
 * List the current agent tree, including branches that could not be opened.
 * @param ctx - Profile services.
 * @param agent - Current root.
 * @param signal - Cancellation of stored child lookups.
 * @param color - Whether ANSI color is enabled.
 * @returns Durable descendants including unavailable branches.
 */
export async function agentsView(ctx: Context, agent: Agent, signal: AbortSignal, color = false): Promise<string> {
  const palette = createPalette(color)
  const service = ctx.get('subagents')
  if (!service) throw new UsageError('Subagents are unavailable in this profile')
  const descendants = await service.listDescendants(agent.id, signal)
  return rows(descendants.map((entry) => {
    const detail = entry.kind === 'child' ? entry.activity : entry.reason
    return palette.cyan(diagnostic(entry.path ?? entry.id)) + palette.dim(' · ') + detail
  }), 'No subagents in this session')
}

/**
 * List background work owned by the active agent.
 * @param ctx - Profile services.
 * @param agent - Job visibility scope.
 * @param color - Whether ANSI color is enabled.
 * @returns Job identity and progress without dumping process output.
 */
export function jobsView(ctx: Context, agent: Agent, color = false): string {
  const palette = createPalette(color)
  const jobs = ctx.get('jobs')?.list(agent.id) ?? []
  return rows(jobs.map((job) => {
    const parts = [
      palette.cyan(diagnostic(job.id)),
      diagnostic(job.status),
      job.label && diagnostic(job.label),
      job.progress && palette.dim(diagnostic(job.progress)),
    ]
    return parts.filter(Boolean).join(palette.dim(' · '))
  }), 'No background jobs in this session')
}

/**
 * Collect the human-invocable skills for the current directory.
 * @param ctx - Active skill providers.
 * @param agent - Scope for project skills.
 * @param signal - Cancellation of catalog discovery.
 * @returns Only shortcuts whose provider allows explicit human invocation.
 */
export async function skills(ctx: Context, agent: Agent, signal: AbortSignal): Promise<ReadonlyMap<string, string>> {
  const available = await ctx.get('skills')?.list({ scope: agent, cwd: ctx.workingDirectory.get(agent.session), signal })
  const result = new Map<string, string>()
  for (const skill of available ?? []) {
    if (skill.invocation.userInvocable) result.set('/' + skill.name, diagnostic(skill.description))
  }
  return result
}
