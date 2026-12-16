/** Local workspace inspections run in the Session's execution environment. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-shell'
import { UsageError } from './options.ts'
import { createPalette } from './style.ts'
import { diagnostic, redact } from './terminal.ts'

/**
 * Colorize redacted git status and unified diff output without invoking external pagers.
 * @param text - Plain git status and diff text.
 * @param color - Whether ANSI color is enabled.
 * @returns Styled diff output, or the original text when color is disabled.
 */
export function colorizeDiff(text: string, color: boolean): string {
  if (!color || !text) return text
  const palette = createPalette(true)
  let inDiff = false
  return text.split('\n').map((line) => {
    if (line.startsWith('Showing the end of a large diff.')) return palette.yellow(line)
    if (line.startsWith('diff --git ')) {
      inDiff = true
      return palette.bold(line)
    }
    if (inDiff) {
      if (line.startsWith('+++ ') || line.startsWith('--- ')) return palette.bold(line)
      if (line.startsWith('@@ ')) return palette.cyan(line)
      if (line.startsWith('+')) return palette.green(line)
      if (line.startsWith('-')) return palette.red(line)
      if (/^(?:index |new file mode |deleted file mode |similarity index |rename )/u.test(line)) {
        return palette.dim(line)
      }
      return line
    }
    if (line.startsWith('?? ')) return palette.yellow('??') + line.slice(2)
    if (/^[ MARC][ MD] /u.test(line)) return palette.green(line.slice(0, 2)) + line.slice(2)
    if (/^[ D][ D] /u.test(line)) return palette.red(line.slice(0, 2)) + line.slice(2)
    return line
  }).join('\n')
}

/**
 * Show pending changes without passing input to a shell or a model. Untracked files are names only.
 * @param ctx - Profile filesystem, shell and policy services.
 * @param agent - Session with the active workspace.
 * @param option - Optional display choice.
 * @param signal - User interruption.
 * @param color - Whether ANSI color is enabled.
 * @returns Bounded, terminal-safe Git output.
 */
export async function workspaceDiff(
  ctx: Context, agent: Agent, option: string, signal: AbortSignal, color = false,
): Promise<string> {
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
  return colorizeDiff(notice + text, color)
}
