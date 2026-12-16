/** Terminal-only options and UTF-8 pipe input. The launcher selects the workspace before loading .env. */
import { addAbortSignal } from 'node:stream'
import { text } from 'node:stream/consumers'
import { isatty } from 'node:tty'
import { parseArgs } from 'node:util'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Config } from './index.ts'

/** Argument and local configuration failures use exit status 2. */
export class UsageError extends HarnessError {
  constructor(message: string) {
    super(message, 'CLI_USAGE')
  }
}

/** Text shared by help and the CLI documentation example. */
export const HELP = `DeepSeek Harness CLI

Usage
  dsh cli [options] [prompt]
  deepseek [options] [prompt]

Without a prompt, start a terminal session or read piped input.
A prompt or pipe runs once. Approval requests fail closed.

Credentials
  For the DeepSeek API, set DEEPSEEK_API_KEY in ~/.dsh/.env
  (or $DSH_HOME/.env if configured) and restart the CLI.
  Keep the file private. Never paste a key into the prompt.

Options
  --cwd <directory>       Run in a project directory
  --resume [session-id]   Reopen a session (default: last in this project)
  --model <[provider:]id> Choose a model for this session
  --json                  Write one JSON result for a single task
  --verbose               Show session, tool and token details on stderr
  --no-color              Disable colors (also respects NO_COLOR)
  -h, --help              Show this help
  -V, --version           Show the version

Examples
  deepseek
  deepseek --resume
  deepseek --resume -- "Continue the review"
  git diff | deepseek --json "Review the changes"

In the terminal
  / or /help              Browse commands, use Tab to complete
  cd <directory> or /cd   Change directory, use cd - to return
  pwd or /pwd             Show the working directory
  Esc twice               Interrupt the task or discard input
  Ctrl+C twice            Exit the CLI

Press twice within 2 seconds. Ctrl+D exits on an empty line.
End a line with \\ to continue it.
`

const flags = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
  model: { type: 'string' },
  resume: { type: 'string' },
  json: { type: 'boolean' },
  verbose: { type: 'boolean' },
  'no-color': { type: 'boolean' },
} as const

type ParsedOptions = ReturnType<typeof parseArgs<{ options: typeof flags }>>['values'] & {
  prompt: string | undefined
  color: boolean
}

/**
 * Parse an optional resume id without consuming a following option or a protected prompt.
 * @param args - Launcher arguments after workspace selection.
 * @returns Validated flags and optional prompt.
 */
export function parseOptions(args: readonly string[]): ParsedOptions {
  const argv = [...args]
  const end = argv.indexOf('--')
  const resume = argv.indexOf('--resume')
  const next = argv[resume + 1]
  if (resume >= 0 && (end < 0 || resume < end) && (next === undefined || next.startsWith('-'))) {
    argv[resume] = '--resume='
  }
  const { values, positionals, tokens } = parseArgs({
    args: argv, allowPositionals: true, tokens: true, options: flags,
  })
  for (const name of ['resume', 'model']) {
    if (tokens.filter(token => token.kind === 'option' && token.name === name).length > 1) {
      throw new UsageError(`Use --${name} only once`)
    }
  }
  if (values.model !== undefined && !values.model.trim()) throw new UsageError('Specify a model after --model')
  if (values.resume === '' && (resume < 0 || next === '' || (end >= 0 && resume >= end))) {
    throw new UsageError('Invalid empty session id')
  }
  return {
    ...values, prompt: positionals.length ? positionals.join(' ') : undefined,
    color: !values['no-color'] && process.env.NO_COLOR === undefined && isatty(process.stderr.fd) && process.env.TERM !== 'dumb',
  }
}

/** Parsed terminal command. */
export type Options = ParsedOptions & Config

/**
 * Read stdin only when redirected, preserving line breaks and split UTF-8 characters.
 * @param prompt - Optional task preceding piped context.
 * @param signal - Profile shutdown while the pipe is still open.
 * @returns One user message, or an empty string when no task was supplied.
 */
export async function taskInput(prompt: string, signal: AbortSignal): Promise<string> {
  if (process.stdin.isTTY) return prompt
  const input = await text(addAbortSignal(signal, process.stdin))
  if (!input || !prompt) return prompt || input
  return `${prompt}\n\n${input}`
}
