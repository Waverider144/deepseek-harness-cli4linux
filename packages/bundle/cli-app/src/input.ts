/** Restore line editing from the active Session and complete names via the mounted filesystem. */
import type { CompleterResult } from 'node:readline'
import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { Session } from '@deepseek-ai/dsh-session'
import { expandHome } from './directory.ts'
import { printable, redact } from './terminal.ts'

/**
 * Recognize explicit interactive commands before sending any text to the agent.
 * @param input - Complete draft, potentially including newlines.
 * @returns Normalized command line, or undefined for an ordinary prompt.
 */
export function commandLine(input: string): string | undefined {
  const text = input.trim()
  if (text.startsWith('/')) return text
  if (/^(?:cd|pwd)(?:\s|$)/u.test(text)) return '/' + text
  return undefined
}

/**
 * Recover recent single-line human prompts without writing a separate plaintext history.
 * @param session - Session owned by this terminal.
 * @param limit - Maximum number of prompts, zero disables recall.
 * @returns Newest first, as expected by readline.
 */
export async function history(session: Session, limit: number): Promise<string[]> {
  if (!limit || !session.seq) return []
  const events = await session.readEvents()
  const recent = new Set<string>()
  for (let index = events.length - 1; index >= 0 && recent.size < limit; index--) {
    const event = events[index]
    if (event?.type !== 'user/message' || event.data.source.kind !== 'user') continue
    const line = extractTextContent(event.data.content)
    // Don't turn a batch prompt into a local command, or insert control characters.
    if (line.trim() && !commandLine(line) && !/[\r\n\t]/u.test(line) && redact(line) === line) {
      recent.add(line)
    }
  }
  return [...recent]
}

/**
 * Complete slash commands, relative paths, and @file references without reading file contents.
 * @param ctx - Terminal filesystem services.
 * @param cwd - Active Session's working directory.
 * @param commands - Names available in this Session.
 * @param line - Text before the cursor.
 * @param signal - Current prompt lifetime.
 * @returns Matches and the exact suffix readline can replace.
 */
export async function complete(
  ctx: Context, cwd: string, commands: readonly string[], line: string, signal: AbortSignal,
): Promise<CompleterResult> {
  const change = /^\/?cd\s+(.*)$/u.exec(line)
  const word = change?.[1] ?? line.match(/\S*$/u)?.[0] ?? ''
  if (!change && line.startsWith('/')) return [commands.filter(command => command.startsWith(line)), line]
  if (change && (word === '~' || word === '..')) return [[word + '/'], word]
  const quote = change && /^['"]/u.test(word) ? word.slice(0, 1) : ''
  const path = change ? word.slice(quote.length) : word.replace(/^@/u, '')
  const slash = path.lastIndexOf('/') + 1
  const directory = path.slice(0, slash)
  const fragment = path.slice(slash)
  const unquoted = change && !quote
  const prefix = unquoted ? fragment.replace(/\\ /gu, ' ') : fragment
  try {
    const root = await ctx.fs.resolve(cwd, { signal })
    const base = unquoted ? expandHome(directory.replace(/\\ /gu, ' ')) : directory
    const target = base ? await ctx.fs.resolve(base, { cwd, signal }) : root
    if (!change && !ctx.fs.contains(root, target)) return [[], word]
    const entries = await ctx.fs.listDir(target, signal)
    const matches = entries.filter(({ name, type }) => (!change || type === 'directory') && name.startsWith(prefix)
      && (!name.startsWith('.') || prefix.startsWith('.'))
      && !/[\r\n\t]/u.test(name) && printable(name) === name)
    return [matches.map(entry => word + entry.name.slice(prefix.length) + (entry.type === 'directory' ? '/' : '')).sort(), word]
  } catch (error) {
    // Incomplete or unreadable paths are ordinary while editing. Other errors are actionable.
    if (!signal.aborted && !(error instanceof FsError
      && ['FS_NOT_FOUND', 'FS_PERMISSION_DENIED', 'FS_NOT_DIRECTORY'].includes(error.code))) {
      process.stderr.write(`\nCompletion failed · ${redact(error)}\n`)
    }
    return [[], word]
  }
}
