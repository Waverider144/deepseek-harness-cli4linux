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
 * @returns Latest usage-based estimate and the window reported by the model adapter.
 */
export function contextView(ctx: Context, agent: Agent): string {
  const state = ctx.sessionProjections.getProjections(agent.session, ['contextPressure', 'contextBreakdown'])
  if ('error' in state) throw state.error
  const { contextPressure, contextBreakdown } = state.values
  if (!contextPressure) return 'No context meter is available'
  const { projectedTokens, pressureTokens, contextWindow } = contextPressure
  const tokens = projectedTokens ?? pressureTokens
  const lines = [
    `Context window  ${contextWindow ?? 'unknown'}`,
    `Last input      ${pressureTokens ?? 'not yet reported'}`,
  ]
  if (tokens !== undefined && contextWindow && contextWindow > 0) {
    const remaining = Math.max(0, contextWindow - tokens)
    lines.push(`Estimated use   ${Math.round(tokens * 100 / contextWindow)}% · ${remaining} tokens remaining`)
  }
  if (contextBreakdown) {
    const { systemTokens, toolsTokens, messageTokens } = contextBreakdown
    lines.push(`Approximate     ${systemTokens} system · ${toolsTokens} tools · ${messageTokens} messages`)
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
  const { reasoningEffort } = selection(ctx, agent)
  const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
  return [
    'Profile      cli',
    'Sandbox      ' + diagnostic(policy.mode) + ' · ' + displayPath(policy.workspaceRoot),
    'Effort       ' + diagnostic(reasoningEffort ?? 'default'),
    'Plan mode    ' + (ctx.get('planMode')?.get(agent).active ? 'on' : 'off'),
    `History      ${options.historySize} prompts`,
    `Diff preview ${options.diffLines} lines`,
    'Color        ' + (options.color ? 'on' : 'off'),
    'Verbose      ' + (options.verbose ? 'on' : 'off'),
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
 * @returns Registered tools visible to this Agent.
 */
export function toolsView(ctx: Context, agent: Agent, query: string): string {
  const names = toolNames(ctx, agent).filter(name => name.toLowerCase().includes(query.toLowerCase()))
  return rows(names.map(diagnostic), 'No matching tools')
}

/**
 * Group registered MCP tools under their server and connection state.
 * @param ctx - Profile services.
 * @param agent - Current tool scope.
 * @returns Server status and tool names without connection arguments or headers.
 */
export function mcpView(ctx: Context, agent: Agent): string {
  const names = toolNames(ctx, agent)
  const servers = ctx.get('mcpManager')?.list() ?? []
  return rows(servers.map(({ name, status }) => {
    const tools = names.filter(tool => tool.startsWith('mcp__' + name + '__'))
    const details = tools.length ? '\n  ' + tools.map(diagnostic).join(', ') : ''
    return diagnostic(name) + ' · ' + status.state + details
  }), 'No MCP servers configured')
}

/**
 * List the current agent tree, including branches that could not be opened.
 * @param ctx - Profile services.
 * @param agent - Current root.
 * @param signal - Cancellation of stored child lookups.
 * @returns Durable descendants including unavailable branches.
 */
export async function agentsView(ctx: Context, agent: Agent, signal: AbortSignal): Promise<string> {
  const service = ctx.get('subagents')
  if (!service) throw new UsageError('Subagents are unavailable in this profile')
  const descendants = await service.listDescendants(agent.id, signal)
  return rows(descendants.map((entry) => {
    const detail = entry.kind === 'child' ? entry.activity : entry.reason
    return diagnostic(entry.path ?? entry.id) + ' · ' + detail
  }), 'No subagents in this session')
}

/**
 * List background work owned by the active agent.
 * @param ctx - Profile services.
 * @param agent - Job visibility scope.
 * @returns Job identity and progress without dumping process output.
 */
export function jobsView(ctx: Context, agent: Agent): string {
  const jobs = ctx.get('jobs')?.list(agent.id) ?? []
  return rows(jobs.map(job => diagnostic([job.id, job.status, job.label, job.progress].filter(Boolean).join(' · '))),
    'No background jobs in this session')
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
