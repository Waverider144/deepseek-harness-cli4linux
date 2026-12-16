/** Incremental ANSI Markdown renderer that preserves native terminal scrollback. */

/** Stream-safe Markdown-to-ANSI formatter with zero cursor rewinding. */
export class MarkdownStream {
  private atLineStart = true
  private lineBuffer = ''
  private lineAnsiActive = false
  private inCodeBlock = false
  private inInlineCode = false
  private inBold = false
  private pendingStar = false

  constructor(private readonly color: boolean) {}

  /**
   * Format an incoming Markdown chunk for immediate terminal output.
   * @param chunk - Printable text delta.
   * @returns Formatted terminal output ready to write to stdout.
   */
  write(chunk: string): string {
    if (!this.color) return chunk
    let out = ''
    for (const ch of chunk) {
      if (ch === '\r') continue
      if (ch === '\n') {
        out += this.finishLine() + '\n'
        continue
      }
      if (this.atLineStart) {
        this.lineBuffer += ch
        // Wait for enough characters to classify block-level prefixes without delaying normal prose.
        if (this.shouldBufferPrefix(this.lineBuffer)) continue
        out += this.commitLinePrefix()
      } else {
        out += this.processInline(ch)
      }
    }
    return out
  }

  /**
   * Flush any buffered prefix or delimiter characters at stream end.
   * @returns Trailing formatted output and ANSI resets.
   */
  flush(): string {
    if (!this.color) return ''
    let out = ''
    if (this.atLineStart && this.lineBuffer) {
      out += this.commitLinePrefix()
    }
    if (this.pendingStar) {
      out += '*'
      this.pendingStar = false
    }
    if (this.inBold || this.inInlineCode || this.lineAnsiActive || this.inCodeBlock) {
      out += '\x1b[0m'
      this.inBold = false
      this.inInlineCode = false
      this.lineAnsiActive = false
    }
    this.atLineStart = true
    this.lineBuffer = ''
    return out
  }

  private shouldBufferPrefix(buf: string): boolean {
    if (this.inCodeBlock) {
      return /^ {0,3}`{1,2}$/u.test(buf) || buf === '`' || buf === '``' || buf === '```'
    }
    if (/^ {0,3}```/u.test(buf)) return buf.length < 64
    if (buf.length > 12) return false
    if (/^ {0,3}$/u.test(buf)) return true
    if (/^ {0,3}#{1,6}$/u.test(buf)) return true
    if (/^ {0,3}[*-]$/u.test(buf)) return true
    if (/^ {0,3}>$/u.test(buf)) return true
    if (/^ {0,3}`{1,3}$/u.test(buf)) return true
    if (/^ {0,3}(?:-{1,3}|={1,3}|\*{1,3}|_{1,3})$/u.test(buf)) return true
    return false
  }

  private commitLinePrefix(): string {
    this.atLineStart = false
    const buf = this.lineBuffer
    this.lineBuffer = ''

    if (this.inCodeBlock) {
      if (/^ {0,3}```\s*$/u.test(buf)) {
        this.inCodeBlock = false
        this.lineAnsiActive = true
        return '\x1b[2m  ────\x1b[0m'
      }
      this.lineAnsiActive = true
      return '  \x1b[36m' + buf
    }

    const fence = /^ {0,3}```(.*)$/u.exec(buf)
    if (fence) {
      this.inCodeBlock = true
      this.lineAnsiActive = true
      const lang = (fence[1] ?? '').trim()
      return lang ? `\x1b[2m  ── ${lang} ──` : '\x1b[2m  ────'
    }

    const heading = /^ {0,3}(#{1,6}) (.*)$/u.exec(buf)
    if (heading) {
      const level = (heading[1] ?? '').length
      this.lineAnsiActive = true
      const style = level <= 2 ? '\x1b[1;36m' : '\x1b[1m'
      return style + this.processInlineText(heading[2] ?? '')
    }

    const quote = /^ {0,3}> ?(.*)$/u.exec(buf)
    if (quote) {
      this.lineAnsiActive = true
      return '\x1b[2m│ ' + this.processInlineText(quote[1] ?? '')
    }

    const list = /^(\s*)[-*] (.*)$/u.exec(buf)
    if (list) {
      return `${list[1] ?? ''}\x1b[36m•\x1b[39m ` + this.processInlineText(list[2] ?? '')
    }

    return this.processInlineText(buf)
  }

  private finishLine(): string {
    let out = ''
    if (this.atLineStart) {
      const buf = this.lineBuffer
      this.lineBuffer = ''
      if (this.inCodeBlock) {
        if (/^ {0,3}```\s*$/u.test(buf)) {
          this.inCodeBlock = false
          out = '\x1b[2m  ────\x1b[0m'
        } else if (buf) {
          out = '  \x1b[36m' + buf + '\x1b[0m'
        }
      } else if (/^ {0,3}```/u.test(buf)) {
        this.inCodeBlock = true
        const lang = buf.replace(/^ {0,3}```/u, '').trim()
        out = lang ? `\x1b[2m  ── ${lang} ──\x1b[0m` : '\x1b[2m  ────\x1b[0m'
      } else if (/^ {0,3}(?:-{3,}|={3,}|\*{3,}|_{3,})\s*$/u.test(buf)) {
        out = '\x1b[2m────────────────\x1b[0m'
      } else if (buf) {
        out = this.commitLinePrefix()
      }
    }
    if (this.pendingStar) {
      out += '*'
      this.pendingStar = false
    }
    if (this.inBold || this.inInlineCode || this.lineAnsiActive) {
      out += '\x1b[0m'
      this.inBold = false
      this.inInlineCode = false
      this.lineAnsiActive = false
    }
    this.atLineStart = true
    return out
  }

  private processInlineText(text: string): string {
    let out = ''
    for (const ch of text) out += this.processInline(ch)
    return out
  }

  private processInline(ch: string): string {
    if (this.inCodeBlock) return ch
    let out = ''
    if (ch === '`') {
      if (this.pendingStar) {
        out += '*'
        this.pendingStar = false
      }
      this.inInlineCode = !this.inInlineCode
      return out + (this.inInlineCode ? '\x1b[36m' : '\x1b[39m')
    }
    if (this.inInlineCode) return ch
    if (ch === '*') {
      if (this.pendingStar) {
        this.pendingStar = false
        this.inBold = !this.inBold
        return this.inBold ? '\x1b[1m' : '\x1b[22m'
      }
      this.pendingStar = true
      return ''
    }
    if (this.pendingStar) {
      out += '*'
      this.pendingStar = false
    }
    return out + ch
  }
}
