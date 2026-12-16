/** Native line-oriented terminal application for a dsh profile. */
import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import z from '@deepseek-ai/schemastery'
import { commandLine, complete, history } from './input.ts'
import { Directory } from './directory.ts'
import { catalog } from './catalog.ts'
import { command, status, usage, usageLine } from './commands.ts'
import { HELP, parseOptions, taskInput, UsageError, type Options } from './options.ts'
import { forkSession, openSession, releaseSession } from './sessions.ts'
import { clipText, createPalette } from './style.ts'
import { diagnostic, displayPath, Terminal } from './terminal.ts'
import { submit, type Result, type Submission } from './turn.ts'

export { HELP, parseOptions } from './options.ts'
export { diagnostic } from './terminal.ts'

/** Loader entry for the native terminal app. */
export const name = 'cli-app'

/** Terminal preferences in the cli-app patch. */
export interface Config {
  /** Maximum single-line prompts to recall on this Session. */
  historySize: number
  /** Maximum lines in an applied change preview. */
  diffLines: number
}

/** Zero disables the corresponding display feature. */
export const Config: z<Config> = z.object({
  historySize: z.number().step(1).min(0).max(10_000).default(30),
  diffLines: z.number().step(1).min(0).max(1_000).default(12),
})

/** Runtime services used by every invocation. */
export const inject = [
  'cmdlineArgs', 'agents', 'agentDefaultModel', 'sessions', 'fs', 'approval', 'llm', 'tools',
  'agentPresets', 'sessionQuery', 'sessionProjections', 'workingDirectory', 'sandboxPolicy', 'commands',
]

function report(result: Result, json: boolean, color = false): number {
  if (result.error) {
    const label = createPalette(color).red('dsh:')
    process.stderr.write(`${label} ${result.error}\n`)
  }
  if (json) process.stdout.write(JSON.stringify(result) + '\n')
  return result.code
}

function promptStatus(ctx: Context, handle: AgentHandle, color: boolean): string {
  const palette = createPalette(color)
  const { agent } = handle
  const columns = process.stderr.columns || 80
  const parts: string[] = []
  if (columns >= 48) {
    const dir = ctx.workingDirectory.get(agent.session)
    const leaf = displayPath(basename(dir) || dir)
    parts.push(palette.dim(clipText(leaf, 24)))
  }
  if (ctx.get('planMode')?.get(agent).active) {
    parts.push(palette.yellow('[plan]'))
  }
  const permission = ctx.get('permissionPresets')?.current(agent.session) ?? ctx.sandboxPolicy.resolve({ session: agent.session }).mode
  if (permission === 'read-only') {
    parts.push(palette.yellow('[ro]'))
  }
  return parts.length ? parts.join(' ') + ' ' : ''
}

async function interact(ctx: Context, options: Options, initial: AgentHandle, signal: AbortSignal): Promise<void> {
  const palette = createPalette(options.color)
  let handle = initial
  let directory = new Directory()
  const cwd = (): string => ctx.workingDirectory.get(handle.agent.session)
  const commands = (): ReadonlyMap<string, string> => catalog(ctx, handle.agent)
  const terminal = new Terminal(
    options,
    (line, signal) => complete(ctx, cwd(), [...commands().keys()], line, signal, handle.agent),
    commands,
    () => promptStatus(ctx, handle, options.color),
  )
  const running = (): boolean => !terminal.closed && !signal.aborted
  const close = (): void => { terminal.close() }
  signal.addEventListener('abort', close, { once: true })
  try {
    const narrow = (process.stderr.columns || 80) < 64
    process.stderr.write(palette.accent('DeepSeek Harness CLI') + palette.dim('  ·  / for commands') + '\n\n')
    terminal.replaceHistory(await history(handle.agent.session, options.historySize))
    status(ctx, handle.agent, options.color)
    process.stderr.write('\n' + palette.dim(narrow
      ? 'cd <path> · Esc×2 stop · Ctrl+C×2 exit'
      : 'cd <path>  ·  Esc twice to interrupt  ·  Ctrl+C twice to exit') + '\n\n')
    while (running()) {
      const input = await terminal.read()
      if (!input || !input.text.trim()) continue
      const { agent } = handle
      try {
        let submission: Submission = input.text
        const line = commandLine(input.text)
        if (line) {
          const action = await command(ctx, agent, line, directory, input.signal, options)
          if (action.kind === 'exit') break
          if (action.kind === 'open' || action.kind === 'fork') {
            const next = action.kind === 'fork'
              ? await forkSession(ctx, agent, input.signal)
              : await openSession(ctx, cwd(), action.resume, action.resume === undefined ? options.model : undefined, input.signal)
            const previous = handle
            handle = next
            directory = new Directory()
            await releaseSession(ctx, previous)
            terminal.replaceHistory(await history(next.agent.session, options.historySize))
            status(ctx, next.agent, options.color)
            continue
          }
          if (action.kind !== 'submit') continue
          submission = action.input
        }
        const result = await submit(ctx, agent, submission, input.signal, options, terminal)
        if (running()) {
          report(result, false, options.color)
          if (options.verbose) process.stderr.write(usageLine(usage(ctx, agent), options.color) + '\n')
        }
      } catch (error) {
        if (!input.signal.aborted) {
          process.stderr.write(`${palette.red('dsh:')} ${diagnostic(error)}\n`)
        }
      }
    }
  } finally {
    signal.removeEventListener('abort', close)
    terminal.close()
    if (!signal.aborted) await releaseSession(ctx, handle)
  }
}

async function run(ctx: Context, config: Config, signal: AbortSignal): Promise<number> {
  const args = ctx.get('cmdlineArgs')?.get() ?? []
  let options: Options
  try {
    options = { ...parseOptions(args), historySize: config.historySize, diffLines: config.diffLines }
  } catch (error) {
    const end = args.indexOf('--')
    const flags = end < 0 ? args : args.slice(0, end)
    return report({ code: 2, text: '', error: diagnostic(error) }, flags.includes('--json'))
  }
  const json = options.json === true
  if (options.help || options.version) {
    const text = options.help ? HELP : getDshRuntimeVersion() + '\n'
    if (json) return report({ code: 0, text }, true)
    process.stdout.write(text)
    return 0
  }
  try {
    const interactive = !json && options.prompt === undefined && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY
    const prompt = interactive ? '' : await taskInput(options.prompt ?? '', signal)
    if (!interactive && !prompt.trim()) throw new UsageError('Provide a prompt or pipe input. Use dsh cli --help for examples.')
    // The manager connects after Loader startup. Give the first prompt the same
    // discovery budget as the SDK without holding up help or waiting for retries.
    const manager = ctx.get('mcpManager')
    if (manager?.list().length) {
      const pending = await manager.whenSettled(AbortSignal.any([signal, AbortSignal.timeout(5_000)]))
      signal.throwIfAborted()
      if (pending.length) process.stderr.write(`MCP still connecting · ${diagnostic(pending.join(', '))}\n`)
    }
    const cwd = ctx.fs.processPath(await ctx.fs.resolve('.'))
    const handle = await openSession(ctx, cwd, options.resume, options.model, signal)
    if (interactive) {
      await interact(ctx, options, handle, signal)
      return 0
    }
    const { agent } = handle
    let result: Result
    try {
      if (options.verbose) status(ctx, agent, options.color)
      const response = await submit(ctx, agent, prompt, signal, options)
      if (signal.aborted) return report({ code: 130, text: response.text, sessionId: agent.id, error: 'Interrupted' }, json, options.color)
      const totals = usage(ctx, agent)
      result = { ...response, sessionId: agent.id, usage: totals }
      if (options.verbose) process.stderr.write(usageLine(totals, options.color) + '\n')
    } finally {
      // The structural owner drains its own handles on profile shutdown.
      // Do not flush a persistence writer that the Loader has already closed.
      if (!signal.aborted) await releaseSession(ctx, handle)
    }
    return report(result, json, options.color)
  } catch (error) {
    if (signal.aborted) return report({ code: 130, text: '', error: 'Interrupted' }, json, options.color)
    const missing = error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND'
    const code = error instanceof UsageError || missing ? 2 : 1
    return report({ code, text: '', error: diagnostic(error) }, json, options.color)
  }
}

/**
 * Start only after profile startup succeeds and stop input on Cordis disposal.
 * @param ctx - Application context with the launcher's readiness and exit services.
 * @param config - Validated terminal preferences.
 */
export function apply(ctx: Context, config: Config): void {
  const exit = ctx.get('appExit')
  const ready = ctx.get('appReady')
  if (!exit || !ready) throw new Error('Launch the terminal with dsh cli')
  ctx.effect(() => {
    const lifetime = new AbortController()
    let running: Promise<void> | undefined
    const stop = ready.onReady(() => {
      running = run(ctx, config, lifetime.signal).then((code) => {
        if (!lifetime.signal.aborted) exit(code)
      }, (error: unknown) => {
        if (lifetime.signal.aborted) return
        process.stderr.write(`dsh: ${diagnostic(error)}\n`)
        exit(1)
      })
    })
    return async () => {
      stop()
      lifetime.abort()
      await running
    }
  }, 'cli-app lifetime')
}
