/** Line editing and single-use approval prompts share one terminal and one input owner. */
import type { CompleterResult } from 'node:readline'
import { createInterface, type Interface } from 'node:readline/promises'
import { stripVTControlCharacters } from 'node:util'
import type { Options } from './options.ts'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'

/**
 * Remove terminal control codes from untrusted text, including split escape sequences.
 * @param value - Model or tool output.
 * @returns Printable text with line feeds and tabs preserved.
 */
export function printable(value: string): string {
  return stripVTControlCharacters(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
}

/**
 * Conceal credentials in diagnostic and approval details.
 * @param value - A message or caught error.
 * @returns A redacted, terminal-safe diagnostic.
 */
export function redact(value: unknown): string {
  let text = value instanceof Error ? value.message : String(value)
  const key = process.env.DEEPSEEK_API_KEY
  if (key) text = text.replaceAll(key, '[redacted]')
  return printable(text)
    .replace(/\bsk-[\w-]{8,}/gu, '[redacted]')
    .replace(/(\b(?:bearer\s+|[\w-]*(?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*["']?))[^\s"',;]+/giu, '$1[redacted]')
}

/**
 * Collapse multiline input for a single diagnostic line.
 * @param value - A message or caught error.
 * @returns Redacted, terminal-safe text.
 */
export function diagnostic(value: unknown): string {
  return redact(value).replace(/\s+/gu, ' ').trim()
}

/** Owns raw-mode Ctrl+C, input cancellation and EOF for the lifetime of one REPL. */
export class Terminal {
  private readonly history: string[] = []
  private readonly lines: Interface
  private answering = false
  private readonly lifetime = new AbortController()
  private pending = Promise.resolve()
  private current = new AbortController()

  constructor(
    private readonly options: Options,
    complete: (line: string, signal: AbortSignal) => Promise<CompleterResult>,
  ) {
    this.lines = createInterface({
      input: process.stdin, output: process.stderr, terminal: true,
      history: this.history, historySize: options.historySize, removeHistoryDuplicates: true,
      completer: line => this.answering ? [[], line] : complete(line, this.current.signal),
    })
    this.lines.on('history', (lines) => {
      const first = lines[0]
      if (first && (this.answering || redact(first) !== first)) lines.shift()
    })
    this.lines.on('SIGINT', () => {
      this.discardDraft()
      process.stderr.write('^C\n')
      this.current.abort()
    })
    this.lines.once('close', () => {
      this.lifetime.abort()
      this.current.abort()
    })
  }

  /**
   * Reset recall when the active Session changes.
   * @param recent - Safe single-line prompts from that Session.
   */
  replaceHistory(recent: readonly string[]): void {
    this.history.splice(0, this.history.length, ...recent)
  }

  private discardDraft(): void {
    if (!this.lines.line) return
    this.lines.write(null, { ctrl: true, name: 'e' })
    this.lines.write(null, { ctrl: true, name: 'u' })
  }

  /**
   * Style only the terminal's own labels.
   * @param text - Static prompt text.
   * @returns A cyan label when color is enabled.
   */
  accent(text: string): string {
    return this.options.color ? `\x1b[1;36m${text}\x1b[0m` : text
  }

  /** Whether the terminal input has closed and pending prompts have been cancelled. */
  get closed(): boolean {
    return this.lifetime.signal.aborted
  }

  /** Close input, restore cooked mode and withdraw pending work. */
  close(): void {
    this.lines.close()
  }

  /**
   * Read one prompt with explicit backslash continuations.
   * @returns The next message paired with its cancellation signal, or nothing on abort.
   */
  async read(): Promise<{ text: string; signal: AbortSignal } | undefined> {
    this.current = new AbortController()
    const { signal } = this.current
    let text = ''
    // readline emits extra complete lines from a single paste synchronously,
    // before the first question's Promise can schedule the next question.
    const pasted: string[] = []
    const buffer = (line: string): void => { pasted.push(line) }
    this.lines.on('line', buffer)
    try {
      while (!signal.aborted) {
        const first = await this.lines.question(this.accent(text ? '… ' : '› '), { signal })
        signal.throwIfAborted()
        const lines = [first, ...pasted.splice(0)]
        for (const [index, line] of lines.entries()) {
          const continued = line.endsWith('\\')
          text += continued ? line.slice(0, -1) : line
          if (!continued && index === lines.length - 1 && !this.lines.line) return { text, signal }
          text += '\n'
        }
      }
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      // Never pass pasted lines through to a later approval question.
      this.lines.off('line', buffer)
    }
    return undefined
  }

  /**
   * Serialize concurrent asks. Only an explicit response to the active prompt grants access.
   * @param description - Operation and scope supplied by the approval bridge.
   * @param signal - Joined request and turn cancellation.
   * @returns A single-use grant, rejection or cancellation.
   */
  approve(description: string, signal: AbortSignal): Promise<ApprovalOutcome> {
    const answer = this.pending.then(async (): Promise<ApprovalOutcome> => {
      const cancelled = (): boolean => signal.aborted || this.closed
      if (cancelled()) return 'cancelled'
      this.discardDraft()
      const previous = this.history.splice(0)
      this.answering = true
      try {
        const response = await this.lines.question(`${description}\nAllow once? [y/N] `, { signal })
        if (cancelled()) return 'cancelled'
        return /^(y|yes)$/iu.test(response.trim()) ? 'allowed-once' : 'rejected'
      } catch (error) {
        if (cancelled()) return 'cancelled'
        throw error
      } finally {
        this.answering = false
        this.replaceHistory(previous)
      }
    })
    this.pending = answer.then(() => {}, () => {})
    return answer
  }
}
