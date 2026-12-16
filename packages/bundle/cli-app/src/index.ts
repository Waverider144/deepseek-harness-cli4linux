/** Native line-oriented terminal application for a dsh profile. */
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-fs'
import { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import { command, status, usage, usageLine } from './commands.ts'
import { HELP, parseOptions, taskInput, UsageError, type Options } from './options.ts'
import { openSession, releaseSession } from './sessions.ts'
import { diagnostic, Terminal } from './terminal.ts'
import { submit, type Result } from './turn.ts'

/** Loader entry for the native terminal app. */
export const name = 'cli-app'

/** Runtime services used by every invocation. */
export const inject = [
  'cmdlineArgs', 'agents', 'agentDefaultModel', 'sessions', 'fs', 'approval', 'llm',
  'agentPresets', 'sessionQuery', 'sessionProjections', 'workingDirectory', 'sandboxPolicy', 'commands',
]

function report(result: Result, json: boolean): number {
  if (result.error) process.stderr.write(`dsh: ${result.error}\n`)
  if (json) process.stdout.write(JSON.stringify(result) + '\n')
  return result.code
}

async function interact(ctx: Context, options: Options, cwd: string, initial: AgentHandle, signal: AbortSignal): Promise<void> {
  let handle = initial
  const terminal = new Terminal(options.color)
  const close = (): void => terminal.close()
  signal.addEventListener('abort', close, { once: true })
  try {
    process.stderr.write(terminal.accent('DeepSeek Harness CLI') + '  ·  /help for commands\n')
    status(ctx, handle.agent)
    while (!terminal.closed && !signal.aborted) {
      const input = await terminal.read()
      if (!input || !input.text.trim()) continue
      const { agent } = handle
      try {
        const text = input.text.trim()
        if (text.startsWith('/')) {
          const action = await command(ctx, agent, text, cwd, input.signal)
          if (action.kind === 'exit') break
          if (action.kind === 'open') {
            const next = await openSession(ctx, cwd, action.resume, action.resume === undefined ? options.model : undefined, input.signal)
            const previous = handle
            handle = next
            await releaseSession(ctx, previous)
            status(ctx, next.agent)
          }
          continue
        }
        const result = await submit(ctx, agent, input.text, input.signal, options, terminal)
        report(result, false)
        if (options.verbose) process.stderr.write(usageLine(usage(ctx, agent)) + '\n')
      } catch (error) {
        if (!input.signal.aborted) process.stderr.write(`dsh: ${diagnostic(error)}\n`)
      }
    }
  } finally {
    signal.removeEventListener('abort', close)
    terminal.close()
    await releaseSession(ctx, handle)
  }
}

async function run(ctx: Context, signal: AbortSignal): Promise<number> {
  const args = ctx.get('cmdlineArgs')!.get()
  let options: Options
  try {
    options = parseOptions(args)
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
    const prompt = interactive ? '' : await taskInput(options.prompt ?? '')
    if (!interactive && !prompt.trim()) throw new UsageError('Provide a prompt or pipe input. Use dsh cli --help for examples.')
    const cwd = ctx.fs.processPath(await ctx.fs.resolve('.'))
    const handle = await openSession(ctx, cwd, options.resume, options.model, signal)
    if (interactive) {
      await interact(ctx, options, cwd, handle, signal)
      return 0
    }
    const { agent } = handle
    let result: Result
    try {
      if (options.verbose) status(ctx, agent)
      const response = await submit(ctx, agent, prompt, signal, options)
      const totals = usage(ctx, agent)
      result = { ...response, sessionId: agent.id, usage: totals }
      if (options.verbose) process.stderr.write(usageLine(totals) + '\n')
    } finally {
      await releaseSession(ctx, handle)
    }
    return report(result, json)
  } catch (error) {
    const missing = error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND'
    const code = error instanceof UsageError || missing ? 2 : 1
    return report({ code, text: '', error: diagnostic(error) }, json)
  }
}

/**
 * Start only after profile startup succeeds and stop input on Cordis disposal.
 * @param ctx - Application context with the launcher's readiness and exit services.
 */
export function apply(ctx: Context): void {
  const exit = ctx.get('appExit')
  const ready = ctx.get('appReady')
  if (!exit || !ready) throw new Error('Launch the terminal with dsh cli')
  ctx.effect(() => {
    const lifetime = new AbortController()
    let running: Promise<void> | undefined
    const stop = ready.onReady(() => {
      running = run(ctx, lifetime.signal).then(code => {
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
