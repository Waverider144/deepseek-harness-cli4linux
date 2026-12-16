/** Native line-oriented terminal application for a dsh profile. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-cmdline'
import type {} from '@deepseek-ai/dsh-fs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { diagnostic, Terminal } from './terminal.ts'
import { submit } from './turn.ts'

/** Loader entry for the native terminal app. */
export const name = 'cli-app'

/** Runtime services used by every invocation. */
export const inject = ['cmdlineArgs', 'agents', 'agentDefaultModel', 'sessions', 'fs', 'approval']

async function run(ctx: Context, signal: AbortSignal): Promise<number> {
  const args = ctx.get('cmdlineArgs')!.get()
  if (args[0] === '--help') {
    process.stdout.write('Usage: dsh cli [prompt]\n')
    return 0
  }
  const cwd = ctx.fs.processPath(await ctx.fs.resolve('.'))
  const selection = ctx.agentDefaultModel.currentSelection()
  const handle = await ctx.agents.create({
    sessionId: brandString<SessionId>(`cli-${randomUUID()}`),
    meta: { cwd },
    agentOptions: selection,
    setup: scope => { installModelSelection(scope) },
    signal,
  })
  const { agent } = handle
  try {
    if (args.length || !process.stdin.isTTY || !process.stderr.isTTY) {
      if (!args.length) throw new Error('A prompt is required when no terminal is attached')
      const result = await submit(ctx, agent, args.join(' '), signal)
      if (result.error) process.stderr.write(`dsh: ${result.error}\n`)
      return result.code
    }
    const terminal = new Terminal()
    const close = (): void => terminal.close()
    signal.addEventListener('abort', close, { once: true })
    try {
      process.stderr.write(`DeepSeek Harness CLI\nWorkspace  ${diagnostic(cwd)}\nModel      ${diagnostic(selection.model)}\n\n`)
      while (!terminal.closed && !signal.aborted) {
        const input = await terminal.read()
        if (!input || !input.text.trim()) continue
        if (['/exit', '/quit'].includes(input.text.trim())) break
        try {
          const result = await submit(ctx, agent, input.text, input.signal, terminal)
          if (result.error) process.stderr.write(`dsh: ${result.error}\n`)
        } catch (error) {
          process.stderr.write(`dsh: ${diagnostic(error)}\n`)
        }
      }
    } finally {
      signal.removeEventListener('abort', close)
      terminal.close()
    }
    return 0
  } finally {
    try {
      await ctx.get('subagents')?.drainDescendants([agent])
      await ctx.sessions.flush(agent.session)
    } finally {
      await handle.dispose()
    }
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
