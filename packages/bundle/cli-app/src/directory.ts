/** Human-initiated working-directory changes use the Session's canonical workspace service. */
import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { UsageError } from './options.ts'
import { createPalette } from './style.ts'
import { displayPath } from './terminal.ts'

/**
 * Expand only the current user's home prefix. Never execute or interpolate shell input.
 * @param path - A directory or completion prefix, without surrounding quotes.
 * @returns Path for the workspace service.
 */
export function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path
}

/**
 * Parse a single directory, including pasted paths containing unquoted spaces.
 * @param input - The part after cd or /cd.
 * @param previous - Previous directory, if a successful change has occurred in this Session.
 * @returns Literal target to validate before moving the sandbox boundary.
 */
export function directoryArgument(input: string, previous?: string): string {
  if (!input) return homedir()
  if (input === '-') {
    if (!previous) throw new UsageError('No previous directory in this session')
    return previous
  }
  if (/[\r\n\0]/u.test(input)) throw new UsageError('Use cd with a single directory')
  const quote = input[0]
  if (quote === '"' || quote === "'") {
    if (input.length < 3 || !input.endsWith(quote)) throw new UsageError('Expected a directory in matching quotes')
    return input.slice(1, -1)
  }
  return expandHome(input.replace(/\\ /gu, ' '))
}

/** The previous-directory shortcut is local to the current terminal Session. */
export class Directory {
  private previous: string | undefined

  /**
   * Change where future calls run, leaving existing processes and startup configuration alone.
   * @param ctx - Workspace and persistence services.
   * @param agent - Live Session owner.
   * @param path - Human-entered directory argument.
   * @param signal - Terminal cancellation.
   * @param color - Whether ANSI color is enabled.
   */
  async change(ctx: Context, agent: Agent, path: string, signal: AbortSignal, color = false): Promise<void> {
    const before = ctx.workingDirectory.get(agent.session)
    const target = directoryArgument(path, this.previous)
    const after = await ctx.workingDirectory.set(agent, target, signal)
    if (before !== after) this.previous = before
    await ctx.sessions.flush(agent.session)
    process.stderr.write(createPalette(color).key('Workspace', 13) + displayPath(after) + '\n')
  }
}
