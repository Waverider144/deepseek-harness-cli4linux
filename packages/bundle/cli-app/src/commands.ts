/** Resolve terminal controls, profile commands and explicit skill invocations. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { TokenUsageProjection } from '@deepseek-ai/dsh-token-meter'
import { chooseModel, selection, sessions } from './sessions.ts'
import { SANDBOX_MODES } from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session-title'
import { canonicalName, catalog, help } from './catalog.ts'
import { history } from './input.ts'
import { agentsView, configView, contextView, jobsView, mcpView, skills, toolsView } from './inspect.ts'
import { workspaceDiff } from './workspace.ts'
import type { Submission } from './turn.ts'
import { diagnostic, displayPath } from './terminal.ts'
import type { Directory } from './directory.ts'
import { UsageError, type Options } from './options.ts'

/**
 * Read the same durable usage projection the token meter publishes to other clients.
 * @param ctx - App services.
 * @param agent - Active root.
 * @returns Cumulative usage including earlier processes when the meter is mounted.
 */
export function usage(ctx: Context, agent: Agent): TokenUsageProjection | undefined {
  const snapshot = ctx.sessionProjections.getProjections(agent.session, ['tokenUsage'])
  return 'error' in snapshot ? undefined : snapshot.values.tokenUsage
}

/**
 * Format cumulative disjoint token buckets.
 * @param totals - Provider-reported Session usage.
 * @returns A single line for human readers.
 */
export function usageLine(totals: TokenUsageProjection | undefined): string {
  if (!totals) return 'No token meter available'
  return `Tokens · ${totals.uncachedInputTokens} input · ${totals.outputTokens} output · ${totals.cacheReadTokens} cache read · ${totals.cacheWriteTokens} cache write`
}

/**
 * Print the live workspace and route to the human channel.
 * @param ctx - App services.
 * @param agent - Active root.
 */
export function status(ctx: Context, agent: Agent): void {
  const { provider, model } = selection(ctx, agent)
  const permission = ctx.get('permissionPresets')?.current(agent.session) ?? ctx.sandboxPolicy.resolve({ session: agent.session }).mode
  process.stderr.write(`Workspace    ${displayPath(ctx.workingDirectory.get(agent.session))}\n`
    + `Model        ${diagnostic(provider)}:${diagnostic(model)}\n`
    + `Permissions  ${diagnostic(permission)}\nSession      ${diagnostic(agent.id)}\n`)
  if (ctx.get('planMode')?.get(agent).active) process.stderr.write('Plan mode    on\n')
  for (const server of ctx.get('mcpManager')?.list() ?? []) {
    process.stderr.write(`MCP          ${diagnostic(server.name)} · ${server.status.state}\n`)
  }
}

type Action =
  | { kind: 'exit' | 'stay' }
  | { kind: 'fork' }
  | { kind: 'open'; resume: string | undefined }
  | { kind: 'submit'; input: Submission }

function write(text: string): void {
  process.stderr.write(text + '\n')
}

async function models(ctx: Context, agent: Agent, provider: string, signal: AbortSignal): Promise<void> {
  const route = provider || selection(ctx, agent).provider
  if (!ctx.llm.listProviders().some(entry => entry.id === route)) throw new UsageError('Unknown provider ' + route)
  const available = await ctx.llm.listModels(route)
  signal.throwIfAborted()
  if (!available.length) write('No advertised models for ' + diagnostic(route))
  for (const item of available) write(diagnostic(route + ':' + item.id + '  ' + item.name))
}

async function effort(ctx: Context, agent: Agent, value: string, signal: AbortSignal): Promise<void> {
  const { provider, model, reasoningEffort } = selection(ctx, agent)
  const { reasoning } = await ctx.llm.resolveModelInfo(provider, model, signal)
  signal.throwIfAborted()
  const levels = reasoning?.efforts ?? []
  const choices = levels.map(level => diagnostic(level.id)).join(', ')
  if (!value) {
    write('Effort  ' + diagnostic(reasoningEffort ?? reasoning?.defaultEffort ?? 'default'))
    write(choices ? 'Available  ' + choices + ', default' : 'No selectable reasoning levels for this model')
    return
  }
  const selected = levels.find(level => level.id === value)
  if (!selected && value !== 'default') throw new UsageError('Available reasoning levels: ' + (choices || 'default'))
  agent.model.select({ provider, model, ...selected && { reasoningEffort: selected.id } })
  await ctx.sessions.flush(agent.session)
  write('Effort  ' + diagnostic(value))
}

function permissions(ctx: Context, agent: Agent, value: string): Action {
  const service = ctx.get('permissionPresets')
  if (!service) throw new UsageError('No permission presets in this profile')
  const limit = SANDBOX_MODES.indexOf(ctx.sandboxPolicy.defaultMode)
  const available = service.names.filter(name => SANDBOX_MODES.indexOf(service.resolve(name).sandbox) <= limit)
  if (!value) {
    write('Permissions  ' + diagnostic(service.current(agent.session)))
    for (const name of available) {
      const preset = service.resolve(name)
      write(diagnostic(name + ' · ' + preset.sandbox + ' · approvals ' + preset.approval))
    }
    return { kind: 'stay' }
  }
  if (!available.includes(value)) throw new UsageError('Use /permissions with an allowed preset: ' + available.join(', '))
  return { kind: 'submit', input: { command: '/permission ' + value } }
}

function workflow(name: string, focus: string): string {
  const prompt = name === '/review'
    ? 'Review the current Git changes, including staged, unstaged and relevant untracked files. Do not edit files. '
      + 'Prioritize actionable bugs and regressions. Give file and line references, describe the failure conditions, '
      + 'and identify missing tests. Say explicitly when there are no findings.'
    : 'Inspect this repository and its existing instructions. Create or update AGENTS.md in the working directory '
      + 'with concise, verified setup, build, test and contribution guidance. Preserve existing user guidance, '
      + 'avoid secrets and leave unrelated files untouched.'
  return focus ? prompt + '\n\n' + focus : prompt
}

/**
 * Resolve a human command before any model submission. Unknown lines never become ordinary prompts.
 * @param ctx - App services.
 * @param agent - Active root.
 * @param text - Trimmed slash command.
 * @param directory - Previous workspace for cd -.
 * @param signal - Interrupt or shutdown.
 * @param options - Active terminal preferences.
 * @returns A lifecycle request or a submission for the normal stream and approval owner.
 */
export async function command(
  ctx: Context, agent: Agent, text: string, directory: Directory, signal: AbortSignal, options: Options,
): Promise<Action> {
  const token = text.split(/\s/u, 1)[0] ?? ''
  const name = canonicalName(token)
  const value = text.slice(token.length).trim()
  const cwd = ctx.workingDirectory.get(agent.session)
  if (value && ['/exit', '/quit', '/pwd', '/clear', '/new', '/fork', '/sessions', '/status', '/config',
    '/context', '/usage', '/agents', '/tasks', '/mcp'].includes(name)) {
    throw new UsageError('Unexpected argument to ' + name + '. Type /help for commands.')
  }
  switch (name) {
    case '/exit':
    case '/quit':
      return { kind: 'exit' }
    case '/help':
      write(help(catalog(ctx, agent), value))
      break
    case '/cd':
      await directory.change(ctx, agent, value, signal)
      break
    case '/pwd':
      write(displayPath(cwd))
      break
    case '/diff':
      write(await workspaceDiff(ctx, agent, value, signal))
      break
    case '/init':
    case '/review':
      return { kind: 'submit', input: workflow(name, value) }
    case '/clear':
      process.stderr.write('\x1b[2J\x1b[H')
      break
    case '/new':
      return { kind: 'open', resume: undefined }
    case '/fork':
      return { kind: 'fork' }
    case '/resume':
      return { kind: 'open', resume: value }
    case '/rename': {
      if (!value) throw new UsageError('Use /rename <title>')
      const titles = ctx.get('sessionTitle')
      if (!titles) throw new UsageError('Session titles are unavailable')
      const title = titles.rename(agent.session, value)
      await ctx.sessions.flush(agent.session)
      write('Title  ' + diagnostic(title.title))
      break
    }
    case '/sessions': {
      const rows = await sessions(ctx, cwd, signal, 'list')
      if (!rows.length) write('No saved CLI sessions here')
      for (const { id, time, title } of rows) {
        const summary = title ? '  ' + diagnostic(title).slice(0, 80) : ''
        write((id === agent.id ? '* ' : '  ') + new Date(time).toLocaleString() + '  ' + diagnostic(id) + summary)
      }
      break
    }
    case '/history': {
      const count = value ? Number(value) : 10
      if (!Number.isInteger(count) || count < 1 || count > 100) throw new UsageError('Use /history [1–100]')
      const lines = await history(agent.session, Math.min(count, options.historySize))
      write(lines.reverse().join('\n') || 'No single-line prompts to recall')
      break
    }
    case '/status':
      status(ctx, agent)
      break
    case '/config':
      write(configView(ctx, agent, options))
      break
    case '/usage':
      write(usageLine(usage(ctx, agent)))
      break
    case '/context':
      write(contextView(ctx, agent))
      break
    case '/permissions':
      return permissions(ctx, agent, value)
    case '/tools':
      write(toolsView(ctx, agent, value))
      break
    case '/mcp':
      write(mcpView(ctx, agent))
      break
    case '/tasks':
      write(jobsView(ctx, agent))
      break
    case '/agents':
      write(await agentsView(ctx, agent, signal))
      break
    case '/skills': {
      const rows = [...await skills(ctx, agent, signal)].filter(([key, description]) =>
        (key + ' ' + description).toLowerCase().includes(value.toLowerCase()))
      if (!rows.length) write('No matching skills')
      for (const [key, description] of rows) write(diagnostic(key) + '  ' + description)
      break
    }
    case '/models':
      await models(ctx, agent, value, signal)
      break
    case '/effort':
      await effort(ctx, agent, value, signal)
      break
    case '/model': {
      if (value) {
        agent.model.select(chooseModel(ctx, selection(ctx, agent), value))
        await ctx.sessions.flush(agent.session)
      }
      const { provider, model } = selection(ctx, agent)
      write('Model  ' + diagnostic(provider) + ':' + diagnostic(model))
      if (!value) write('Providers  ' + ctx.llm.listProviders().map(entry => diagnostic(entry.id)).join(', ') + ' · /models to list')
      break
    }
    default:
      if (ctx.commands.find(agent, name.slice(1))) return { kind: 'submit', input: { command: text } }
      if ((await skills(ctx, agent, signal)).has(name)) return { kind: 'submit', input: text }
      throw new UsageError('Unknown command ' + name + '. Type /help or /skills.')
  }
  return { kind: 'stay' }
}
