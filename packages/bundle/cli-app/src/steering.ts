/** Steering command parsing and busy-mode draft buffer for mid-turn guidance. */
import { charWidth, createPalette, displayWidth } from './style.ts'

/** Parsed user steering action entered during a turn or via `/steering`. */
export type SteeringCommand =
  | { readonly kind: 'send'; readonly text: string }
  | { readonly kind: 'list' }
  | { readonly kind: 'clear' }
  | { readonly kind: 'empty' }

/**
 * Parse natural mid-turn text or an explicit `/steering` / `/steer` command.
 * @param raw - Raw line entered while busy or after `/steering`.
 * @returns Structured steering action.
 */
export function parseSteeringInput(raw: string): SteeringCommand {
  const trimmed = raw.trim()
  if (!trimmed) return { kind: 'empty' }
  const match = /^\/steer(?:ing)?(?:\s+([\s\S]*))?$/iu.exec(trimmed)
  if (!match) return { kind: 'send', text: trimmed }
  const arg = (match[1] ?? '').trim()
  const lower = arg.toLowerCase()
  if (!arg || lower === 'list') return { kind: 'list' }
  if (lower === 'clear') return { kind: 'clear' }
  return { kind: 'send', text: arg }
}

/**
 * Format a single-line steering draft preview keeping the newest characters visible.
 * @param text - Current draft text.
 * @param width - Terminal columns available on the line.
 * @param queuedCount - Number of already queued steering messages.
 * @param color - Whether ANSI color is enabled.
 * @returns Single-line styled draft preview, or empty string when draft is empty.
 */
export function renderSteeringDraft(text: string, width: number, queuedCount: number, color: boolean): string {
  if (!text) return ''
  const palette = createPalette(color)
  const label = queuedCount > 0 ? `steer (${queuedCount} queued):` : 'steer:'
  const plainPrefix = `↳ ${label} `
  const styledPrefix = `${palette.cyan('↳')} ${palette.dim(label)} `
  const budget = Math.max(8, width - displayWidth(plainPrefix) - 1)
  const chars: string[] = []
  for (const ch of text) chars.push(ch)
  let used = 0
  const kept: string[] = []
  let truncated = false
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i] ?? ''
    const w = charWidth(ch)
    if (used + w > budget) {
      truncated = true
      break
    }
    used += w
    kept.push(ch)
  }
  if (truncated) {
    while (kept.length > 0 && used + 1 > budget) {
      const removed = kept.pop() ?? ''
      used -= charWidth(removed)
    }
    kept.push('…')
  }
  kept.reverse()
  return styledPrefix + kept.join('')
}

/** Single-line UTF-8 code-point buffer for editing steering input while a turn runs. */
export class SteeringDraft {
  private readonly chars: string[] = []

  /** Current draft text. */
  get text(): string {
    return this.chars.join('')
  }

  /** Whether no characters are buffered. */
  get empty(): boolean {
    return this.chars.length === 0
  }

  /**
   * Append printable text, normalizing line breaks to spaces for single-line previewing.
   * @param text - Decoded input text.
   */
  append(text: string): void {
    const clean = text.replace(/[\r\n\t]+/gu, ' ').replace(/[\x00-\x1f\x7f-\x9f]/gu, '')
    for (const ch of clean) this.chars.push(ch)
  }

  /**
   * Delete the last code point from the draft.
   * @returns True when a character was removed.
   */
  backspace(): boolean {
    if (!this.chars.length) return false
    this.chars.pop()
    return true
  }

  /**
   * Delete the trailing word and adjacent spaces from the draft.
   * @returns True when the draft changed.
   */
  deleteWord(): boolean {
    if (!this.chars.length) return false
    while (this.chars.length && this.chars[this.chars.length - 1] === ' ') this.chars.pop()
    while (this.chars.length && this.chars[this.chars.length - 1] !== ' ') this.chars.pop()
    return true
  }

  /**
   * Discard all buffered characters.
   * @returns True when the draft was non-empty.
   */
  clear(): boolean {
    if (!this.chars.length) return false
    this.chars.length = 0
    return true
  }

  /**
   * Take the current draft text and reset the buffer.
   * @returns Buffered text prior to clearing.
   */
  take(): string {
    const value = this.chars.join('')
    this.chars.length = 0
    return value
  }

  /**
   * Render the current draft for the transient bottom terminal line.
   * @param width - Terminal width in columns.
   * @param queuedCount - Count of pending steering messages.
   * @param color - Whether ANSI color is enabled.
   * @returns Single-line preview string.
   */
  render(width: number, queuedCount: number, color: boolean): string {
    return renderSteeringDraft(this.text, width, queuedCount, color)
  }
}
