/** Resolve terminal controls, profile commands and explicit skill invocations. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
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
import { parseSteeringInput } from './steering.ts'
import { clipText, createPalette } from './style.ts'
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
 * @param color - Whether ANSI color is enabled.
 * @returns A single line for human readers.
 */
export function usageLine(totals: TokenUsageProjection | undefined, color = false): string {
  if (!totals) return 'No token meter available'
  const palette = createPalette(color)
  const sep = palette.dim(' · ')
  return palette.bold('Tokens') + sep
    + `${totals.uncachedInputTokens} ${palette.dim('input')}${sep}`
    + `${totals.outputTokens} ${palette.dim('output')}${sep}`
    + `${totals.cacheReadTokens} ${palette.dim('cache read')}${sep}`
    + `${totals.cacheWriteTokens} ${palette.dim('cache write')}`
}

/**
 * Print the live workspace and route to the human channel.
 * @param ctx - App services.
 * @param agent - Active root.
 * @param color - Whether ANSI color is enabled.
 */
export function status(ctx: Context, agent: Agent, color = false): void {
  const palette = createPalette(color)
  const { provider, model } = selection(ctx, agent)
  const permission = ctx.get('permissionPresets')?.current(agent.session) ?? ctx.sandboxPolicy.resolve({ session: agent.session }).mode
  const permText = permission === 'read-only' ? palette.yellow(diagnostic(permission)) : diagnostic(permission)
  process.stderr.write(
    palette.key('Workspace', 13) + displayPath(ctx.workingDirectory.get(agent.session)) + '\n'
    + palette.key('Model', 13) + palette.cyan(diagnostic(provider)) + palette.dim(':') + diagnostic(model) + '\n'
    + palette.key('Permissions', 13) + permText + '\n'
    + palette.key('Session', 13) + palette.dim(diagnostic(agent.id)) + '\n',
  )
  if (ctx.get('planMode')?.get(agent).active) {
    process.stderr.write(palette.key('Plan mode', 13) + palette.yellow('on') + '\n')
  }
  for (const server of ctx.get('mcpManager')?.list() ?? []) {
    const state = server.status.state === 'connected'
      ? palette.green(server.status.state)
      : server.status.state === 'failed'
        ? palette.red(server.status.state)
        : palette.yellow(server.status.state)
    process.stderr.write(palette.key('MCP', 13) + diagnostic(server.name) + palette.dim(' · ') + state + '\n')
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

async function models(ctx: Context, agent: Agent, provider: string, signal: AbortSignal, color: boolean): Promise<void> {
  const palette = createPalette(color)
  const route = provider || selection(ctx, agent).provider
  if (!ctx.llm.listProviders().some(entry => entry.id === route)) throw new UsageError('Unknown provider ' + route)
  const available = await ctx.llm.listModels(route)
  signal.throwIfAborted()
  if (!available.length) write('No advertised models for ' + diagnostic(route))
  for (const item of available) write(palette.cyan(diagnostic(route + ':' + item.id)) + '  ' + palette.dim(diagnostic(item.name)))
}

async function effort(ctx: Context, agent: Agent, value: string, signal: AbortSignal, color: boolean): Promise<void> {
  const palette = createPalette(color)
  const { provider, model, reasoningEffort } = selection(ctx, agent)
  const { reasoning } = await ctx.llm.resolveModelInfo(provider, model, signal)
  signal.throwIfAborted()
  const levels = reasoning?.efforts ?? []
  const choices = levels.map(level => diagnostic(level.id)).join(', ')
  if (!value) {
    write(palette.key('Effort', 8) + diagnostic(reasoningEffort ?? reasoning?.defaultEffort ?? 'default'))
    write(choices ? palette.key('Available', 11) + choices + ', default' : 'No selectable reasoning levels for this model')
    return
  }
  const selected = levels.find(level => level.id === value)
  if (!selected && value !== 'default') throw new UsageError('Available reasoning levels: ' + (choices || 'default'))
  agent.model.select({ provider, model, ...selected && { reasoningEffort: selected.id } })
  await ctx.sessions.flush(agent.session)
  write(palette.key('Effort', 8) + diagnostic(value))
}

function permissions(ctx: Context, agent: Agent, value: string, color: boolean): Action {
  const palette = createPalette(color)
  const service = ctx.get('permissionPresets')
  if (!service) throw new UsageError('No permission presets in this profile')
  const limit = SANDBOX_MODES.indexOf(ctx.sandboxPolicy.defaultMode)
  const available = service.names.filter(name => SANDBOX_MODES.indexOf(service.resolve(name).sandbox) <= limit)
  if (!value) {
    write(palette.key('Permissions', 13) + diagnostic(service.current(agent.session)))
    for (const name of available) {
      const preset = service.resolve(name)
      write(palette.cyan(diagnostic(name)) + palette.dim(' · ' + preset.sandbox + ' · approvals ' + preset.approval))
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
  const palette = createPalette(options.color)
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
      write(help(catalog(ctx, agent), value, options.color))
      break
    case '/cd':
      await directory.change(ctx, agent, value, signal, options.color)
      break
    case '/pwd':
      write(displayPath(cwd))
      break
    case '/diff':
      write(await workspaceDiff(ctx, agent, value, signal, options.color))
      break
    case '/init':
    case '/review':
      return { kind: 'submit', input: workflow(name, value) }
    case '/clear':
      process.stderr.write('\x1b[2J\x1b[H')
      break
    case '/steering': {
      const parsed = parseSteeringInput('/steering ' + value)
      if (parsed.kind === 'list' || parsed.kind === 'empty') {
        const pending = agent.inbox.nextStep
        if (!pending.length) {
          write(palette.dim('No pending steering messages'))
          break
        }
        write(`${palette.bold('Pending steering')} (${pending.length})`)
        for (const [index, entry] of pending.entries()) {
          write(`${palette.cyan(`${index + 1}.`)} ${clipText(diagnostic(extractTextContent(entry.content)), 72)}`)
        }
        break
      }
      if (parsed.kind === 'clear') {
        const removed = agent.inbox.splice('next-step', 0, agent.inbox.nextStep.length, [])
        write(removed.length
          ? palette.dim(`Cleared ${removed.length} pending steering message(s)`)
          : palette.dim('No pending steering messages'))
        break
      }
      return { kind: 'submit', input: { steer: parsed.text } }
    }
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
      write(palette.key('Title', 7) + diagnostic(title.title))
      break
    }
    case '/sessions': {
      const rows = await sessions(ctx, cwd, signal, 'list')
      if (!rows.length) write('No saved CLI sessions here')
      for (const [index, { id, time, title }] of rows.entries()) {
        const marker = id === agent.id ? palette.accent('*') : ' '
        const num = palette.dim(`${String(index + 1).padStart(2)}.`)
        const when = palette.dim(new Date(time).toLocaleString())
        const summary = title ? '  ' + diagnostic(title).slice(0, 80) : ''
        write(`${marker} ${num} ${when}  ${palette.cyan(diagnostic(id))}${summary}`)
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
      status(ctx, agent, options.color)
      break
    case '/config':
      write(configView(ctx, agent, options))
      break
    case '/usage':
      write(usageLine(usage(ctx, agent), options.color))
      break
    case '/context':
      write(contextView(ctx, agent, options.color))
      break
    case '/permissions':
      return permissions(ctx, agent, value, options.color)
    case '/tools':
      write(toolsView(ctx, agent, value, options.color))
      break
    case '/mcp':
      write(mcpView(ctx, agent, options.color))
      break
    case '/tasks':
      write(jobsView(ctx, agent, options.color))
      break
    case '/agents':
      write(await agentsView(ctx, agent, signal, options.color))
      break
    case '/skills': {
      const rows = [...await skills(ctx, agent, signal)].filter(([key, description]) =>
        (key + ' ' + description).toLowerCase().includes(value.toLowerCase()))
      if (!rows.length) write('No matching skills')
      for (const [key, description] of rows) write(palette.cyan(diagnostic(key)) + '  ' + description)
      break
    }
    case '/models':
      await models(ctx, agent, value, signal, options.color)
      break
    case '/effort':
      await effort(ctx, agent, value, signal, options.color)
      break
    case '/model': {
      if (value) {
        agent.model.select(chooseModel(ctx, selection(ctx, agent), value))
        await ctx.sessions.flush(agent.session)
      }
      const { provider, model } = selection(ctx, agent)
      write(palette.key('Model', 7) + palette.cyan(diagnostic(provider)) + palette.dim(':') + diagnostic(model))
      if (!value) {
        write(palette.key('Providers', 11) + ctx.llm.listProviders().map(entry => diagnostic(entry.id)).join(', ')
          + palette.dim(' · /models to list'))
      }
      break
    }
    default:
      if (ctx.commands.find(agent, name.slice(1))) return { kind: 'submit', input: { command: text } }
      if ((await skills(ctx, agent, signal)).has(name)) return { kind: 'submit', input: text }
      throw new UsageError('Unknown command ' + name + '. Type /help or /skills.')
  }
  return { kind: 'stay' }
}
