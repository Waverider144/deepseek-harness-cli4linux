/** A confirmation belongs to one keyboard and expires without scheduling a timer. */
import type { Key } from 'node:readline'

type Shortcut = 'exit' | 'interrupt'

/** Interpret real key events, including two Escape bytes combined by Node's decoder. */
export class Shortcuts {
  private first: { action: Shortcut; time: number } | undefined

  /** Clear any pending first-press confirmation. */
  reset(): void {
    this.first = undefined
  }

  /**
   * Consume one key, retaining only an unconfirmed shortcut for the next press.
   * @param key - One decoded terminal key. Escape-prefixed arrows and Alt chords are ordinary keys.
   * @param now - Monotonic timestamp in milliseconds.
   * @returns A pending confirmation, confirmed action, or nothing for normal editing.
   */
  press(key: Key, now: number): Shortcut | 'confirm-exit' | 'confirm-interrupt' | undefined {
    const previous = this.first
    this.first = undefined
    // A following Enter can arrive inside the second Escape's decoder window.
    // Longer navigation sequences such as Alt+Up stay with readline.
    if (key.sequence?.startsWith('\x1b\x1b') && (key.name === 'escape' || (key.meta && key.sequence.length === 3))) return 'interrupt'
    const quit = key.ctrl && key.name === 'c' && !key.meta
    if (!quit && !(key.name === 'escape' && key.sequence === '\x1b')) return undefined
    const action = quit ? 'exit' : 'interrupt'
    if (previous?.action === action && now - previous.time <= 2_000) return action
    this.first = { action, time: now }
    return quit ? 'confirm-exit' : 'confirm-interrupt'
  }
}
