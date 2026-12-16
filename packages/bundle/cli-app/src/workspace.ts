/** Local workspace inspections run in the Session's execution environment. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-shell'
import { UsageError } from './options.ts'
import { diagnostic, redact } from './terminal.ts'

/**
 * Show pending changes without passing input to a shell or a model. Untracked files are names only.
 * @param ctx - Profile filesystem, shell and policy services.
 * @param agent - Session with the active workspace.
 * @param option - Optional display choice.
 * @param signal - User interruption.
 * @returns Bounded, terminal-safe Git output.
 */
export async function workspaceDiff(ctx: Context, agent: Agent, option: string, signal: AbortSignal): Promise<string> {
  if (!['', '--stat', '--staged', '--cached'].includes(option)) throw new UsageError('Use /diff [--stat|--staged]')
  const shell = ctx.get('shell')
  if (!shell) throw new UsageError('This profile has no shell for /diff')
  const git = 'git --no-optional-locks --no-pager -c core.quotepath=false -c core.fsmonitor=false'
  const diff = git + ' diff --no-ext-diff --no-textconv --no-color --relative --ignore-submodules'
    + (option === '--stat' ? ' --stat' : '')
  const staged = diff + ' --cached -- .'
  const command = option === '--staged' || option === '--cached'
    ? staged
    : [
      git + ' status --short --untracked-files=normal --ignore-submodules -- .',
      staged,
      diff + ' -- .',
    ].join(' && ')
  const execution = await shell.execute(shell.resolve({
    command, signal, timeoutMs: 15_000, stdoutMaxBytes: 128 * 1024,
    workdir: ctx.workingDirectory.get(agent.session),
    sandboxPolicy: ctx.sandboxPolicy.resolve({ session: agent.session, mode: 'read-only' }),
    env: { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  }))
  const result = await execution.result()
  signal.throwIfAborted()
  if (result.timedOut) throw new UsageError('Git timed out. Try /diff --stat.')
  if (result.exitCode !== 0) throw new UsageError(diagnostic(result.stderr.text) || 'Git could not inspect this workspace')
  const text = redact(result.stdout.text).trimEnd()
  if (!text) return option.startsWith('--') && option !== '--stat' ? 'No staged changes' : 'No local changes'
  const notice = result.stdout.truncated ? 'Showing the end of a large diff. Use /diff --stat for a summary.\n' : ''
  return notice + text
}
