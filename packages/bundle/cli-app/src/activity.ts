/** Single-line stderr activity spinner and steering draft slot that clears before output. */
import { createPalette, type Palette } from './style.ts'

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const

/** Non-blocking stderr spinner and transient steering draft display during turns. */
export class Activity {
  private readonly palette: Palette
  private timer: ReturnType<typeof setInterval> | undefined
  private label = ''
  private startedAt = 0
  private frame = 0
  private visible = false
  private active = false
  private draftLine = ''
  private queuedCount = 0
  private lineSafe = true

  constructor(private readonly enabled: boolean, color: boolean) {
    this.palette = createPalette(color)
  }

  /**
   * Mark whether stdout is currently at column 0 so transient stderr redraws do not tear text.
   * @param safe - True when no partial stdout line is open.
   */
  setLineSafe(safe: boolean): void {
    this.lineSafe = safe
    if (safe && this.enabled && (this.draftLine || this.active)) {
      this.render()
    }
  }

  /**
   * Update the pending steering count shown alongside the activity spinner.
   * @param count - Number of queued `next-step` steering messages.
   */
  setQueued(count: number): void {
    this.queuedCount = count
    if (this.enabled && this.lineSafe && !this.draftLine && this.active) {
      this.render()
    }
  }

  /**
   * Show or clear the transient steering draft on the bottom terminal line.
   * @param line - Pre-rendered draft line, or empty string to restore the spinner.
   */
  setDraft(line: string): void {
    this.draftLine = line
    if (!this.enabled || !this.lineSafe) return
    if (line) {
      process.stderr.write(`\r\x1b[2K${line}`)
      this.visible = true
      return
    }
    if (this.active) {
      this.render()
    } else if (this.visible) {
      process.stderr.write('\r\x1b[2K')
      this.visible = false
    }
  }

  /**
   * Show or update the live activity label on stderr.
   * @param label - Short status description such as Thinking or Running bash.
   */
  start(label: string): void {
    if (!this.enabled) return
    if (!this.active || this.label !== label) {
      this.label = label
      this.startedAt = performance.now()
    }
    this.active = true
    this.render()
    if (!this.timer) {
      this.timer = setInterval(() => {
        if (!this.active || !this.lineSafe || this.draftLine) return
        this.frame = (this.frame + 1) % FRAMES.length
        this.render()
      }, 120)
      this.timer.unref()
    }
  }

  /** Erase the current transient line without discarding a suspended steering draft. */
  clear(): void {
    this.active = false
    if (!this.visible) return
    process.stderr.write('\r\x1b[2K')
    this.visible = false
  }

  /** Clear any visible spinner or draft line and dispose the background timer. */
  stop(): void {
    this.clear()
    this.draftLine = ''
    this.queuedCount = 0
    this.lineSafe = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  private render(): void {
    if (!this.enabled || !this.lineSafe) return
    if (this.draftLine) {
      process.stderr.write(`\r\x1b[2K${this.draftLine}`)
      this.visible = true
      return
    }
    const elapsed = Math.floor((performance.now() - this.startedAt) / 1000)
    const elapsedSuffix = elapsed >= 2 ? ` ${elapsed}s` : ''
    const queuedSuffix = this.queuedCount > 0 ? ` · ${this.queuedCount} queued` : ''
    const glyph = this.palette.cyan(FRAMES[this.frame] ?? FRAMES[0])
    const text = this.palette.dim(`${this.label}${elapsedSuffix}${queuedSuffix}`)
    process.stderr.write(`\r\x1b[2K${glyph} ${text}`)
    this.visible = true
  }
}
