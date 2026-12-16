/** Semantic terminal palette and display cell width helpers. */
import { stripVTControlCharacters } from 'node:util'

/** Semantic ANSI styling helpers that pass text through unchanged when color is disabled. */
export interface Palette {
  /** Whether ANSI escape sequences are emitted. */
  readonly color: boolean
  /** Bold cyan label for primary headings and active prompts. */
  accent(text: string): string
  /** Cyan text for commands, paths, and structural markers. */
  cyan(text: string): string
  /** Bold emphasis for section headers and active tool names. */
  bold(text: string): string
  /** Dim text for secondary metadata, keys, and hints. */
  dim(text: string): string
  /** Green text for success states and diff additions. */
  green(text: string): string
  /** Red text for failures and diff deletions. */
  red(text: string): string
  /** Yellow text for notices and details. */
  yellow(text: string): string
  /** Bold yellow text for confirmation and warning headers. */
  warn(text: string): string
  /**
   * Style a label and pad it to a fixed visual column width.
   * @param label - Plain field label.
   * @param width - Minimum column width before the value.
   * @returns Styled label followed by plain spaces.
   */
  key(label: string, width: number): string
}

const wrap = (code: string, color: boolean) => (text: string): string =>
  color && text ? `\x1b[${code}m${text}\x1b[0m` : text

/**
 * Create a color or plain-text palette for terminal output.
 * @param color - Whether ANSI color is enabled.
 * @returns Semantic styling helpers.
 */
export function createPalette(color: boolean): Palette {
  const dim = wrap('2', color)
  return {
    color,
    accent: wrap('1;36', color),
    cyan: wrap('36', color),
    bold: wrap('1', color),
    dim,
    green: wrap('32', color),
    red: wrap('31', color),
    yellow: wrap('33', color),
    warn: wrap('1;33', color),
    key(label: string, width: number): string {
      return dim(label) + ' '.repeat(Math.max(1, width - label.length))
    },
  }
}

/**
 * Estimate the terminal column width of one Unicode code point.
 * @param char - Single Unicode code point string.
 * @returns 0 for combining/format/control chars, 2 for wide East Asian or emoji chars, else 1.
 */
export function charWidth(char: string): number {
  const code = char.codePointAt(0)
  if (code === undefined) return 0
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return 0
  if (/\p{Mark}|\p{Format}/u.test(char)) return 0
  if (
    (code >= 0x1100 && code <= 0x115f)
    || (code >= 0x2e80 && code <= 0x303e)
    || (code >= 0x3040 && code <= 0xa4cf)
    || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xfe10 && code <= 0xfe6f)
    || (code >= 0xff01 && code <= 0xff60)
    || (code >= 0xffe0 && code <= 0xffe6)
    || /\p{Extended_Pictographic}/u.test(char)
  ) {
    return 2
  }
  return 1
}

/**
 * Compute visible column width after stripping terminal escape sequences.
 * @param text - Terminal text to measure.
 * @returns Approximate display width in terminal cells.
 */
export function displayWidth(text: string): number {
  let total = 0
  for (const char of stripVTControlCharacters(text)) {
    total += charWidth(char)
  }
  return total
}

/**
 * Clip plain text to a maximum terminal column width, appending an ellipsis if shortened.
 * @param text - Plain text without ANSI escapes.
 * @param maxWidth - Maximum number of display cells.
 * @returns Clipped string fitting within `maxWidth` cells.
 */
export function clipText(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return ''
  let used = 0
  const kept: string[] = []
  for (const char of text) {
    const w = charWidth(char)
    if (used + w > maxWidth) {
      while (kept.length > 0 && used + 1 > maxWidth) {
        const last = kept.pop() ?? ''
        used -= charWidth(last)
      }
      return kept.join('') + '…'
    }
    used += w
    kept.push(char)
  }
  return kept.join('')
}
