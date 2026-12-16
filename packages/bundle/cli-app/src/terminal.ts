/** Line editing and single-use approval prompts share one terminal and one input owner. */
import { emitKeypressEvents, type CompleterResult, type Key } from 'node:readline'
import { PassThrough } from 'node:stream'
import { CommandMenu } from './menu.ts'
import { Shortcuts } from './keyboard.ts'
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

/**
 * Preserve spaces in a directory name without letting it add lines to a prompt.
 * @param path - Workspace path supplied by the filesystem.
 * @returns A single terminal-safe path.
 */
export function displayPath(path: string): string {
  return redact(path).replaceAll('\n', '\\n').replaceAll('\t', '\\t')
}

type Keystroke = [value: string | undefined, key: Key]

/** Owns raw-mode Ctrl+C, input cancellation and EOF for the lifetime of one REPL. */
export class Terminal {
  private readonly history: string[] = []
  private readonly lines: Interface
  private mode: 'prompt' | 'continuation' | 'approval' | 'busy' = 'busy'
  private readonly shortcuts = new Shortcuts()
  private readonly lifetime = new AbortController()
  private pending = Promise.resolve()
  private current = new AbortController()

  constructor(
    private readonly options: Options,
    complete: (line: string, signal: AbortSignal) => Promise<CompleterResult>,
    catalog: () => ReadonlyMap<string, string>,
  ) {
    // Check shortcuts before readline edits a draft or accepts a decision.
    const input = new PassThrough()
    let pending: { signal: AbortSignal; keys: Keystroke[] } | undefined
    this.lines = createInterface({
      input, output: process.stderr, terminal: true, escapeCodeTimeout: 100,
      history: this.history, historySize: options.historySize, removeHistoryDuplicates: true,
      completer: async (line): Promise<CompleterResult> => {
        if (this.mode === 'approval') return [[], line]
        const { signal } = this.current
        const keys: Keystroke[] = []
        pending = { signal, keys }
        try {
          const result = await complete(line, signal)
          return signal.aborted ? [[], line] : result
        } finally {
          // readline pauses its own stream while completing. Our keyboard is
          // separate, so replay any typing only after readline inserts the match.
          setImmediate(() => {
            if (pending?.keys !== keys) return
            pending = undefined
            if (signal.aborted || signal !== this.current.signal) return
            for (const stroke of keys) press(...stroke)
          })
        }
      },
    })
    this.lines.on('history', (lines) => {
      const first = lines[0]
      if (first && (this.mode === 'approval' || redact(first) !== first)) lines.shift()
    })
    const menu = new CommandMenu(this.lines, catalog)
    const keyboard = process.stdin
    const raw = keyboard.isRaw
    const close = (): void => { this.close() }
    let redraw = false
    const scheduleMenu = (): void => {
      if (redraw) return
      redraw = true
      // A paste arrives as a burst of key events. Render only the final draft.
      queueMicrotask(() => {
        redraw = false
        if (!this.closed && this.mode === 'prompt' && !this.current.signal.aborted) menu.draw()
      })
    }
    const press = (value: string | undefined, key: Key): void => {
      if (this.closed) return
      const action = this.shortcuts.press(key, performance.now())
      if (!action && pending?.signal === this.current.signal) {
        pending.keys.push([value, key])
        return
      }
      if (!action && this.mode === 'prompt') {
        const selection = menu.handle(key)
        if (selection === true) return
        if (selection) {
          menu.hide()
          if (!selection.line.startsWith(this.lines.line)) this.discardDraft()
          this.lines.write(selection.line.slice(this.lines.line.length))
          if (selection.submit) this.lines.write(null, { name: 'return' })
          return
        }
      }
      const dismiss = menu.open && action === 'confirm-interrupt'
      menu.hide()
      if (dismiss) return
      if (action === 'exit') {
        process.stderr.write('\n')
        this.close()
      } else if (action === 'interrupt') {
        if (this.mode !== 'busy' && process.env.TERM !== 'dumb') process.stderr.write('\r\x1b[2K')
        // Cancelling an active readline question clears its line. Remove any
        // partial paste that arrived after the question had already resolved.
        this.current.abort()
        this.discardDraft()
      } else if (action) {
        const hint = action === 'confirm-exit' ? 'Press Ctrl+C again to exit' : 'Press Esc again to interrupt'
        const inline = this.mode !== 'busy' && process.env.TERM !== 'dumb' && this.lines.getCursorPos().rows === 0
        process.stderr.write((inline ? '\r\x1b[2K' : '\n') + hint + '\n')
        if (this.mode !== 'busy') {
          this.lines.prompt(true)
          if (process.env.TERM === 'dumb') process.stderr.write(this.lines.line)
        }
      } else if (!this.current.signal.aborted && this.mode !== 'busy') {
        // A Tab followed immediately by Enter in one input chunk normally
        // counts as pasted whitespace. Give directory completion its own key.
        if (key.name === 'tab' && this.mode === 'prompt' && /^\/?cd\s/u.test(this.lines.line)) input.write('\t')
        else this.lines.write(value, key)
        if (this.mode === 'prompt' && this.lines.line.startsWith('/')) scheduleMenu()
      }
    }
    this.lines.once('close', () => {
      menu.hide()
      keyboard.off('keypress', press)
      keyboard.off('end', close)
      keyboard.pause()
      keyboard.setRawMode(raw)
      input.destroy()
      this.lifetime.abort()
      this.current.abort()
    })
    keyboard.setRawMode(true)
    emitKeypressEvents(keyboard, this.lines)
    keyboard.once('end', close)
    keyboard.on('keypress', press)
    keyboard.resume()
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
        this.mode = text ? 'continuation' : 'prompt'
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
      this.mode = 'busy'
      this.lines.off('line', buffer)
    }
    return undefined
  }

  /**
   * Serialize concurrent asks. Only an explicit response to the active prompt grants access.
   * @param description - Operation and scope supplied by the approval bridge.
   * @param signal - Joined request and turn cancellation.
   * @param question - Confirmation shown directly below the full request.
   * @returns A single-use grant, rejection or cancellation.
   */
  approve(description: string, signal: AbortSignal, question = 'Allow once? [y/N] '): Promise<ApprovalOutcome> {
    const answer = this.pending.then(async (): Promise<ApprovalOutcome> => {
      const cancelled = (): boolean => signal.aborted || this.closed
      if (cancelled()) return 'cancelled'
      this.discardDraft()
      const previous = this.history.splice(0)
      this.mode = 'approval'
      try {
        process.stderr.write(description + '\n')
        const response = await this.lines.question(question, { signal })
        if (cancelled()) return 'cancelled'
        return /^(y|yes)$/iu.test(response.trim()) ? 'allowed-once' : 'rejected'
      } catch (error) {
        if (cancelled()) return 'cancelled'
        throw error
      } finally {
        this.mode = 'busy'
        this.replaceHistory(previous)
      }
    })
    this.pending = answer.then(() => {}, () => {})
    return answer
  }
}
