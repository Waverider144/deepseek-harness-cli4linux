/** Restore line editing from the active Session and complete names via the mounted filesystem. */
import type { CompleterResult } from 'node:readline'
import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { Session } from '@deepseek-ai/dsh-session'
import { COMMANDS } from './commands.ts'
import { printable, redact } from './terminal.ts'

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
    if (line.trim() && !line.trimStart().startsWith('/') && !/[\r\n\t]/u.test(line) && redact(line) === line) {
      recent.add(line)
    }
  }
  return [...recent]
}

/**
 * Complete slash commands, relative paths, and @file references without reading file contents.
 * @param ctx - Terminal filesystem services.
 * @param line - Text before the cursor.
 * @param signal - Current prompt lifetime.
 * @returns Matches and the exact suffix readline can replace.
 */
export async function complete(ctx: Context, line: string, signal: AbortSignal): Promise<CompleterResult> {
  const word = line.match(/\S*$/u)?.[0] ?? ''
  if (line.startsWith('/')) return [Object.keys(COMMANDS).filter(command => command.startsWith(line)), line]
  const path = word.startsWith('@') ? word.slice(1) : word
  const slash = path.lastIndexOf('/') + 1
  const directory = path.slice(0, slash)
  const prefix = path.slice(slash)
  const start = word.slice(0, word.length - prefix.length)
  try {
    const root = await ctx.fs.resolve('.', { signal })
    const target = directory ? await ctx.fs.resolve(directory, { signal }) : root
    if (!ctx.fs.contains(root, target)) return [[], word]
    const entries = await ctx.fs.listDir(target, signal)
    const matches = entries.filter(({ name }) => name.startsWith(prefix)
      && (!name.startsWith('.') || prefix.startsWith('.'))
      && !/[\r\n\t]/u.test(name) && printable(name) === name)
    return [matches.map(entry => start + entry.name + (entry.type === 'directory' ? '/' : '')).sort(), word]
  } catch (error) {
    // Incomplete or unreadable paths are ordinary while editing. Other errors are actionable.
    if (!signal.aborted && !(error instanceof FsError
      && ['FS_NOT_FOUND', 'FS_PERMISSION_DENIED', 'FS_NOT_DIRECTORY'].includes(error.code))) {
      process.stderr.write(`\nCompletion failed · ${redact(error)}\n`)
    }
    return [[], word]
  }
}
