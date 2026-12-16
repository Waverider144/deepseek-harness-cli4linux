/** Terminal commands stay local. Compaction uses the registered human command handler. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { TokenUsageProjection } from '@deepseek-ai/dsh-token-meter'
import { chooseModel, selection, sessions } from './sessions.ts'
import { diagnostic, printable } from './terminal.ts'
import { UsageError } from './options.ts'

/** Commands available for help and Tab completion. */
export const COMMANDS = {
  '/help': 'Show commands',
  '/new': 'Start a new session in this workspace',
  '/sessions': 'List CLI sessions here, newest first',
  '/resume': '[id]  Open a saved session',
  '/model': '[[provider:]id]  Show or change the model',
  '/status': 'Show workspace, session, model, permissions and MCP connections',
  '/usage': 'Show provider-reported session tokens',
  '/compact': 'Summarize older context via the configured model',
  '/clear': 'Clear the screen, keeping the session',
  '/exit': 'Close this session and exit',
  '/quit': 'Exit',
}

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
  process.stderr.write(`Workspace    ${diagnostic(ctx.workingDirectory.get(agent.session))}\n`
    + `Model        ${diagnostic(provider)}:${diagnostic(model)}\n`
    + `Permissions  ${diagnostic(permission)}\nSession      ${diagnostic(agent.id)}\n`)
  for (const server of ctx.get('mcpManager')?.list() ?? []) {
    process.stderr.write(`MCP          ${diagnostic(server.name)} · ${server.status.state}\n`)
  }
}

type Action = { kind: 'exit' | 'stay' } | { kind: 'open'; resume: string | undefined }

/**
 * Handle a slash command without submitting the raw line to the model.
 * @param ctx - App context.
 * @param agent - Active root.
 * @param text - Trimmed slash command.
 * @param cwd - Canonical workspace.
 * @param signal - Ctrl+C or shutdown.
 * @returns A lifecycle request to the session owner.
 */
export async function command(ctx: Context, agent: Agent, text: string, cwd: string, signal: AbortSignal): Promise<Action> {
  const [name = '', ...args] = text.split(/\s+/u)
  if (args.length > 1 || (args.length && name !== '/resume' && name !== '/model')) {
    throw new UsageError(`Unexpected argument to ${name}. Type /help for commands.`)
  }
  const value = args[0]
  switch (name) {
    case '/exit':
    case '/quit':
      return { kind: 'exit' }
    case '/help':
      for (const [key, description] of Object.entries(COMMANDS)) process.stderr.write(`${key.padEnd(12)}${description}\n`)
      process.stderr.write('Tab completes commands and paths · \\ continues a line · Ctrl+C interrupts · Ctrl+D exits\n')
      break
    case '/clear':
      process.stderr.write('\x1b[2J\x1b[H')
      break
    case '/new':
      return { kind: 'open', resume: undefined }
    case '/resume':
      return { kind: 'open', resume: value ?? '' }
    case '/sessions': {
      const rows = await sessions(ctx, cwd, signal, 'list')
      if (!rows.length) process.stderr.write('No saved CLI sessions here\n')
      for (const { id, time, title } of rows) {
        const summary = title ? `  ${diagnostic(title).slice(0, 80)}` : ''
        process.stderr.write(`${id === agent.id ? '*' : ' '} ${new Date(time).toLocaleString()}  ${diagnostic(id)}${summary}\n`)
      }
      break
    }
    case '/status':
      status(ctx, agent)
      break
    case '/usage':
      process.stderr.write(usageLine(usage(ctx, agent)) + '\n')
      break
    case '/model': {
      if (value) {
        const choice = chooseModel(ctx, selection(ctx, agent), value)
        agent.model.select(choice)
        await ctx.sessions.flush(agent.session)
      }
      const { provider, model } = selection(ctx, agent)
      process.stderr.write(`Model  ${diagnostic(provider)}:${diagnostic(model)}\n`)
      if (!value) process.stderr.write(`Providers  ${ctx.llm.listProviders().map(entry => diagnostic(entry.id)).join(', ')}\n`)
      break
    }
    case '/compact': {
      const execution = await ctx.commands.execute(agent, name, [], signal)
      if (!execution) throw new UsageError('The active profile does not provide /compact')
      await ctx.sessions.flush(agent.session)
      const { result } = execution
      if (result.text) process.stderr.write(`${printable(result.text)}\n`)
      break
    }
    default:
      throw new UsageError(`Unknown command ${name}. Type /help for commands.`)
  }
  return { kind: 'stay' }
}
