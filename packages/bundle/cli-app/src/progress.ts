/** Render the same completed tool views other clients obtain from the scoped tool registry. */
import { diffLines } from 'diff'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { FileDiff, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { Options } from './options.ts'
import { diagnostic, redact } from './terminal.ts'

function tint(text: string, code: number, color: boolean): string {
  return color ? `\x1b[${code}m${text}\x1b[0m` : text
}

/**
 * Show only changed lines from applied hunks. Avoid a second expensive comparison
 * on long rewrites, and bound the display even for a whole-file creation.
 * @param diffs - Tool-provided applied hunks, in file order.
 * @param limit - Total number of lines including hunk labels.
 * @param color - Whether to style additions and deletions.
 * @returns An optional multiline suffix for stderr.
 */
export function preview(diffs: FileDiff[], limit: number, color: boolean): string {
  if (!limit) return ''
  const output: string[] = []
  const add = (text: string): void => { output.push(`    ${text}`) }
  const clipped = (): string => '\n' + [...output.slice(0, limit - 1), '    …'].join('\n')
  for (const { path, oldText, newText } of diffs) {
    if (oldText === newText) continue
    if (output.length >= limit) return clipped()
    add(tint(diagnostic(path), 36, color))
    if (oldText !== null && (oldText.split('\n', limit + 1).length > limit || newText.split('\n', limit + 1).length > limit)) {
      if (output.length >= limit) return clipped()
      add('… large change')
      continue
    }
    const changes = oldText === null
      ? [{ value: newText, added: true, removed: false }]
      : diffLines(oldText, newText)
    for (const change of changes) {
      if (!change.added && !change.removed) continue
      const sign = change.added ? '+' : '-'
      const lines = change.value.replace(/\n$/u, '').split('\n', limit + 1)
      for (const line of lines) {
        if (output.length >= limit) return clipped()
        const safe = redact(line)
        add(tint(`${sign} ${safe.slice(0, 160)}${safe.length > 160 ? '…' : ''}`, change.added ? 32 : 31, color))
      }
    }
  }
  return output.length ? '\n' + output.join('\n') : ''
}

function summary(view: ToolResultView | undefined): string {
  if (view?.card === 'read') return `${view.lines.length} of ${view.totalLines} lines`
  if (view?.card === 'search') {
    const noun = view.shape === 'matches' ? (view.total === 1 ? 'match' : 'matches') : (view.total === 1 ? 'path' : 'paths')
    return `${view.total} ${noun}`
  }
  if (view?.card === 'terminal' && view.exitCode !== undefined) return `exit ${view.exitCode}`
  if (view?.card === 'diff') return `${view.diffs.length} change${view.diffs.length === 1 ? '' : 's'}`
  return ''
}

/**
 * Resolve the tool in the calling Agent's scope. A failed presenter cannot turn
 * a committed tool result into a failed task.
 * @param ctx - Active services.
 * @param agent - Owner of this call.
 * @param call - Matching pending tool invocation.
 * @param result - Result with its plugin-private metadata.
 * @param options - Session display settings.
 * @param interactive - Whether a human terminal is present.
 * @returns Concise human-only progress text.
 */
export function progress(
  ctx: Context, agent: Agent, call: SessionEvent<'tool/call'>['data'] | undefined,
  result: SessionEvent<'tool/result'>['data'], options: Options, interactive: boolean,
): string {
  const { message, meta } = result
  let view: ToolResultView | undefined
  if (call && !message.isError) {
    try {
      const definition = ctx.tools.get(call.name, agent)
      view = definition?.presentResult?.(JSON.parse(call.arguments), {
        content: [...message.content], isError: false, ...(meta === undefined ? {} : { meta }),
      })
    } catch (error) {
      if (options.verbose) process.stderr.write(`  Preview unavailable · ${diagnostic(error)}\n`)
    }
  }
  const detail = summary(view)
  const status = message.isError ? tint('Failed', 31, options.color) : tint('Done', 32, options.color)
  const text = message.isError || (options.verbose && view?.card !== 'diff')
    ? diagnostic(result.error?.reason ?? extractTextContent(message.content)).slice(0, options.verbose ? 600 : 160)
    : ''
  const diff = view?.card === 'diff' && (interactive || options.verbose) ? preview(view.diffs, options.diffLines, options.color) : ''
  return '  ' + [status, detail, text].filter(Boolean).join(' · ') + diff + '\n'
}
