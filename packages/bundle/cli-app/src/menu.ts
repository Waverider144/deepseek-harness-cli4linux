/** A small inline command list. Ordinary input and history stay with Node readline. */
import type { Key } from 'node:readline'
import type { Interface } from 'node:readline/promises'
import { commandRequiresArgument, commandTakesArgument, splitDescription } from './catalog.ts'
import { clipText, createPalette, displayWidth, type Palette } from './style.ts'

type Choice = { line: string; submit: boolean }

/**
 * Match a command prefix without interpreting a path or an argument as a command.
 * @param catalog - Active command names and descriptions.
 * @param line - Draft before the cursor.
 * @returns Matching names in menu order.
 */
export function matchingCommands(catalog: ReadonlyMap<string, string>, line: string): string[] {
  if (!/^\/[a-z0-9_?-]*$/iu.test(line)) return []
  const prefix = line.toLowerCase()
  return [...catalog.keys()].filter(name => name.startsWith(prefix))
}

function renderRow(name: string, description: string, selected: boolean, width: number, palette: Palette): string {
  const marker = selected ? '▸ ' : '  '
  const pad = ' '.repeat(Math.max(2, 15 - name.length))
  const [rawHint, rawSummary] = splitDescription(description)
  const narrow = width < 58
  const showHint = !narrow && Boolean(rawHint)
  const header = marker + name + pad
  const headerWidth = displayWidth(header)
  if (headerWidth >= width) return selected ? palette.accent(clipText(header, width)) : palette.cyan(clipText(header, width))

  const restWidth = width - headerWidth
  const plainTail = showHint ? rawHint + '  ' + rawSummary : rawSummary
  const clippedTail = clipText(plainTail, restWidth)

  let styledTail = ''
  if (showHint) {
    const hintWithSep = rawHint + '  '
    if (clippedTail.length <= hintWithSep.length) {
      styledTail = palette.dim(clippedTail)
    } else {
      const rest = clippedTail.slice(hintWithSep.length)
      styledTail = palette.dim(hintWithSep) + (selected ? rest : palette.dim(rest))
    }
  } else {
    styledTail = selected ? clippedTail : palette.dim(clippedTail)
  }

  const styledHead = selected ? palette.accent(marker + name) + pad : marker + palette.cyan(name) + pad
  return styledHead + styledTail
}

/** A keyboard owns at most one visible menu below a single unwrapped input line. */
export class CommandMenu {
  private readonly palette: Palette
  private selected = -1
  private visible = false

  constructor(
    private readonly lines: Interface,
    private readonly catalog: () => ReadonlyMap<string, string>,
    color = false,
  ) {
    this.palette = createPalette(color)
  }

  /** Erase only the transient rows, leaving the current line and scrollback intact. */
  hide(): void {
    if (this.visible) process.stderr.write('\x1b[J')
    this.visible = false
    this.selected = -1
  }

  /**
   * Navigate or accept a menu choice before handing remaining keys to readline.
   * @param key - Decoded key before readline acts on it.
   * @returns A selected command, true for navigation, or false to forward the key to readline.
   */
  handle(key: Key): Choice | boolean {
    if (key.ctrl || key.meta || key.shift || this.lines.cursor !== this.lines.line.length) return false
    const { name } = key
    if (name !== 'tab' && !this.visible) return false
    if (!['up', 'down', 'tab', 'enter', 'return'].includes(name ?? '')) return false
    const commands = this.catalog()
    const matches = matchingCommands(commands, this.lines.line)
    if (!matches.length) return false
    if (name === 'up' || name === 'down') {
      const step = name === 'up' ? -1 : 1
      const from = this.selected < 0 && step < 0 ? 0 : this.selected
      this.selected = (from + step + matches.length) % matches.length
      this.draw()
      return true
    }
    if (name !== 'tab' && this.selected < 0) return false
    const chosen = matches[Math.max(0, this.selected)]
    if (!chosen) return false
    const description = commands.get(chosen) ?? ''
    if (name === 'tab') {
      return { line: commandTakesArgument(description) ? chosen + ' ' : chosen, submit: false }
    }
    if (commandRequiresArgument(description)) {
      return { line: chosen + ' ', submit: false }
    }
    return { line: chosen, submit: true }
  }

  /** Draw below the prompt, and restore the cursor without rewriting the user's draft. */
  draw(): void {
    const { line, cursor } = this.lines
    if (process.env.TERM === 'dumb' || !line.startsWith('/') || cursor !== line.length) return
    const width = (process.stderr.columns || 80) - 1
    const height = Math.min(6, (process.stderr.rows || 24) - 3)
    const pos = this.lines.getCursorPos()
    if (width < 27 || height < 1 || pos.rows > 0 || pos.cols >= width) return
    const commands = this.catalog()
    const matches = matchingCommands(commands, line)
    if (!matches.length) return
    const first = Math.max(0, this.selected - height + 1)
    const narrow = width < 58
    const rows = matches.slice(first, first + height).map((name, index) =>
      renderRow(name, commands.get(name) ?? '', this.selected === first + index, width, this.palette))
    const compact = width < 39 ? '  ↑↓  Tab  Enter  Esc' : '  ↑↓  Tab fill  Enter run  Esc hide'
    const footer = narrow ? compact : `  ↑↓ select  Tab complete  Enter run  Esc hide  ·  ${matches.length}`
    rows.push(this.palette.dim(clipText(footer, width)))
    const moveRight = pos.cols > 0 ? `\x1b[${pos.cols}C` : ''
    process.stderr.write('\x1b[J\r\n' + rows.join('\r\n') + `\x1b[${rows.length}A\r${moveRight}`)
    this.visible = true
  }

  /** Whether Esc can dismiss the inline menu before affecting a draft. */
  get open(): boolean {
    return this.visible
  }
}
