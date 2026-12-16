/** A small inline command list. Ordinary input and history stay with Node readline. */
import type { Key } from 'node:readline'
import type { Interface } from 'node:readline/promises'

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

/** Keep rows short enough to fit without a terminal wrap, including wide descriptions. */
function clip(text: string, width: number): string {
  let row = ''
  for (const char of text) {
    width -= char <= '~' ? 1 : 2
    if (width < 1) return row + '…'
    row += char
  }
  return row
}

/** A keyboard owns at most one visible menu below a single unwrapped input line. */
export class CommandMenu {
  private selected = -1
  private visible = false

  constructor(private readonly lines: Interface, private readonly catalog: () => ReadonlyMap<string, string>) {}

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
    const matches = matchingCommands(this.catalog(), this.lines.line)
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
    const line = name === 'tab' && chosen === '/cd' ? '/cd ' : chosen
    return { line, submit: name !== 'tab' }
  }

  /** Draw below the prompt, and restore the cursor without rewriting the user's draft. */
  draw(): void {
    const { line, cursor } = this.lines
    if (process.env.TERM === 'dumb' || !line.startsWith('/') || cursor !== line.length) return
    const width = (process.stderr.columns || 80) - 1
    const height = Math.min(6, (process.stderr.rows || 24) - 3)
    if (width < 27 || height < 1 || line.length + 2 >= width) return
    const commands = this.catalog()
    const matches = matchingCommands(commands, line)
    if (!matches.length) return
    const first = Math.max(0, this.selected - height + 1)
    const narrow = width < 58
    const rows = matches.slice(first, first + height).map((name, index) => {
      const marker = this.selected === first + index ? '▸' : ' '
      const description = commands.get(name) ?? ''
      const summary = narrow ? description.replace(/^(?:\[|<).*?  /u, '') : description
      return clip(marker + ' ' + name.padEnd(15) + summary, width)
    })
    const compact = width < 39 ? '  ↑↓  Tab  Enter  Esc' : '  ↑↓  Tab fill  Enter run  Esc hide'
    rows.push(narrow ? compact : `  ↑↓ select  Tab complete  Enter run  Esc hide  ·  ${matches.length}`)
    const { cols } = this.lines.getCursorPos()
    process.stderr.write('\x1b[J\r\n' + rows.join('\r\n') + `\x1b[${rows.length}A\r\x1b[${cols}C`)
    this.visible = true
  }

  /** Whether Esc can dismiss the inline menu before affecting a draft. */
  get open(): boolean {
    return this.visible
  }
}
