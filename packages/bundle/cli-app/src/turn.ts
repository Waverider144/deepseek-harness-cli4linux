/** Stream one submission and wait for its entire Agent tree before returning the prompt. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { TokenUsageProjection } from '@deepseek-ai/dsh-token-meter'
import {
  UserQuestionError,
  type AskUserQuestionAnswerItem,
  type AskUserQuestionItem,
} from '@deepseek-ai/dsh-user-questions'
import { Activity } from './activity.ts'
import { MarkdownStream } from './markdown.ts'
import { UsageError, type Options } from './options.ts'
import { progress } from './progress.ts'
import { parseSteeringInput, renderSteeringDraft } from './steering.ts'
import { clipText, createPalette, type Palette } from './style.ts'
import { diagnostic, displayPath, printable, redact, type Terminal } from './terminal.ts'

/** Display the operation without dumping file contents or other tool parameters. */
function describe(call: SessionEvent<'tool/call'>['data']): string {
  let input: unknown
  try {
    input = JSON.parse(call.arguments)
  } catch (error) {
    if (error instanceof SyntaxError) return diagnostic(call.name)
    throw error
  }
  if (typeof input === 'object' && input !== null) {
    for (const [key, value] of Object.entries(input)) {
      if (['command', 'file_path', 'path', 'pattern'].includes(key) && typeof value === 'string') {
        return diagnostic(`${call.name} ${JSON.stringify(value)}`)
      }
    }
  }
  return diagnostic(call.name)
}

function formatApprovalArguments(rawArgs: string, palette: Palette): string[] {
  try {
    const parsed: unknown = JSON.parse(rawArgs)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const lines: string[] = []
      for (const [key, value] of Object.entries(parsed)) {
        const label = palette.dim(`  ${diagnostic(key)}:`)
        if (typeof value === 'string') {
          if (value.includes('\n')) {
            lines.push(label)
            for (const part of redact(value).split('\n')) lines.push('    ' + part)
          } else {
            lines.push(`${label} ${redact(value)}`)
          }
        } else {
          lines.push(`${label} ${redact(JSON.stringify(value))}`)
        }
      }
      if (lines.length) return lines
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return [redact(rawArgs)]
}

/**
 * Format an approval request with readable, unclipped parameters and credential redaction.
 * @param toolName - Tool requesting authorization.
 * @param workspace - Active Session workspace path.
 * @param rawArgs - Serialized tool arguments, if available.
 * @param details - Optional reason supplied by the approval policy.
 * @param color - Whether ANSI color is enabled.
 * @returns Multiline approval summary printed before confirmation.
 */
export function formatApproval(
  toolName: string, workspace: string, rawArgs: string | undefined, details: string | undefined, color: boolean,
): string {
  const palette = createPalette(color)
  const lines = [
    palette.warn(`Approval required · ${diagnostic(toolName)}`),
    palette.key('Workspace', 11) + displayPath(workspace),
  ]
  if (rawArgs) lines.push(...formatApprovalArguments(rawArgs, palette))
  if (details) lines.push(palette.yellow(diagnostic(details)))
  return lines.join('\n')
}

async function promptQuestion(
  terminal: Terminal, item: AskUserQuestionItem, signal: AbortSignal, palette: Palette,
): Promise<AskUserQuestionAnswerItem> {
  const header = item.header ? palette.accent(diagnostic(item.header)) + '  ' : ''
  const lines = [header + palette.bold(diagnostic(item.question))]
  if (item.detail) lines.push(palette.dim(redact(item.detail)))
  if (item.options?.length) {
    for (const [index, option] of item.options.entries()) {
      const desc = option.description ? palette.dim(' — ' + diagnostic(option.description)) : ''
      lines.push(`  ${palette.cyan(`${index + 1}.`)} ${diagnostic(option.label)}${desc}`)
    }
  }
  const askLabel = item.options?.length
    ? (item.multiSelect ? 'Select (e.g. 1,2) or type answer: ' : `Select [1-${item.options.length}] or type answer: `)
    : 'Answer: '
  const raw = await terminal.ask(lines.join('\n'), signal, askLabel)
  signal.throwIfAborted()
  if (!raw) throw new UserQuestionError('Question dismissed', 'ASK_CANCELLED')
  const options = item.options
  if (!options?.length) return { id: item.id, selected: [], custom: raw }
  if (item.multiSelect) {
    const tokens = raw.split(/[,\s]+/u).filter(Boolean)
    const indices = tokens.map(token => (/^\d+$/u.test(token) ? Number(token) : 0))
    if (tokens.length && indices.every(num => num >= 1 && num <= options.length)) {
      const selected = indices
        .map(num => options[num - 1]?.label)
        .filter((label): label is string => label !== undefined)
      return { id: item.id, selected: [...new Set(selected)] }
    }
    return { id: item.id, selected: [], custom: raw }
  }
  if (/^\d+$/u.test(raw)) {
    const chosen = options[Number(raw) - 1]
    if (chosen) return { id: item.id, selected: [chosen.label] }
  }
  const exact = options.find(opt => opt.label.toLowerCase() === raw.toLowerCase())
  if (exact) return { id: item.id, selected: [exact.label] }
  return { id: item.id, selected: [], custom: raw }
}

/** A message, a registered command that can start its own turn, or explicit steering input. */
export type Submission = string | { readonly command: string } | { readonly steer: string }

/** Final committed answer and status for one submission. */
export interface Result {
  code: number
  text: string
  error?: string
  sessionId?: Agent['id']
  usage?: TokenUsageProjection | undefined
}

/**
 * Send a user message through the official loop. Subscribe before followup so fast adapters
 * cannot outrun the terminal. A committed message fills in text missing from the live feed.
 * @param ctx - The app's service context.
 * @param agent - The active root.
 * @param prompt - Complete user input.
 * @param signal - Interrupt or terminal shutdown.
 * @param options - Output options.
 * @param terminal - Approval and mid-turn steering channel, absent for unattended runs.
 * @returns The final answer after Session flush.
 */
export async function submit(
  ctx: Context, agent: Agent, prompt: Submission, signal: AbortSignal, options: Options, terminal?: Terminal,
): Promise<Result> {
  const palette = createPalette(options.color)
  const interactive = Boolean(terminal)
  const spinner = interactive && !options.json && process.stderr.isTTY && process.env.TERM !== 'dumb'
  const activity = new Activity(spinner, options.color)
  const markdown = new MarkdownStream(options.color && process.stdout.isTTY && !options.json)

  const tree = ctx.get('subagents')
  const owns = (subject: Agent): boolean => subject === agent || tree?.rootOf(subject) === agent
  const cancel = (): void => {
    for (const subject of ctx.agents.list()) {
      if (owns(subject)) subject.cancel({ kind: 'user' })
    }
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })

  const calls = new Map<string, SessionEvent<'tool/call'>['data']>()
  const steeredIds = new Set<string>()
  const pendingNotices: string[] = []
  const approval = { denied: false }
  let text = ''
  let streamed = ''
  let reasoningOpen = false
  let toolSpacePending = false
  let stdoutAtLineStart = true
  let reason: SessionEvent<'turn/end'>['data']['reason'] | undefined
  let failure: { error: unknown } | undefined

  const endReasoning = (): void => {
    if (!reasoningOpen) return
    process.stderr.write('\n')
    reasoningOpen = false
  }
  const flushNotices = (): void => {
    if (!stdoutAtLineStart || !pendingNotices.length) return
    activity.clear()
    endReasoning()
    for (const notice of pendingNotices.splice(0)) process.stderr.write(notice + '\n')
  }
  const emitNotice = (line: string): void => {
    if (stdoutAtLineStart) {
      activity.clear()
      endReasoning()
      process.stderr.write(line + '\n')
    } else {
      pendingNotices.push(line)
    }
  }
  const flushMarkdown = (): void => {
    const tail = markdown.flush()
    if (tail) process.stdout.write(tail)
  }
  const newline = (): void => {
    if (!options.json && streamed && !streamed.endsWith('\n')) process.stdout.write('\n')
    streamed = ''
    stdoutAtLineStart = true
    activity.setLineSafe(true)
    flushNotices()
  }
  const writeAssistant = (chunk: string): void => {
    if (!chunk) return
    activity.clear()
    endReasoning()
    if (toolSpacePending && interactive && !options.json) {
      process.stdout.write('\n')
      toolSpacePending = false
    }
    const formatted = markdown.write(printable(chunk))
    if (formatted) {
      process.stdout.write(formatted)
      stdoutAtLineStart = formatted.endsWith('\n')
      activity.setLineSafe(stdoutAtLineStart)
      if (stdoutAtLineStart) flushNotices()
    }
  }

  const enqueueSteering = (messageText: string): void => {
    const message = createUserMessage({ content: [{ type: 'text', text: messageText }], source: { kind: 'user' } })
    steeredIds.add(message.id)
    agent.steer(message)
    const count = agent.inbox.nextStep.length
    activity.setQueued(count)
    emitNotice(`${palette.cyan('↳')} ${palette.dim(`Queued steering (${count}):`)} ${clipText(diagnostic(messageText), 72)}`)
  }

  const stopSteering = terminal && !options.json
    ? terminal.beginTurn({
      onDraftChange(draft) {
        const width = (process.stderr.columns || 80) - 1
        activity.setDraft(draft ? renderSteeringDraft(draft, width, agent.inbox.nextStep.length, options.color) : '')
      },
      onSubmit(raw) {
        const parsed = parseSteeringInput(raw)
        switch (parsed.kind) {
          case 'empty':
            return
          case 'list': {
            const pending = agent.inbox.nextStep
            if (!pending.length) {
              emitNotice(palette.dim('No pending steering messages'))
              return
            }
            const lines = pending.map((entry, idx) =>
              `${palette.cyan(`${idx + 1}.`)} ${clipText(diagnostic(extractTextContent(entry.content)), 72)}`)
            emitNotice(`${palette.bold('Pending steering')} (${pending.length})\n` + lines.join('\n'))
            return
          }
          case 'clear': {
            const removed = agent.inbox.splice('next-step', 0, agent.inbox.nextStep.length, [])
            for (const item of removed) steeredIds.delete(item.id)
            activity.setQueued(0)
            emitNotice(removed.length
              ? `${palette.yellow('↳')} ${palette.dim(`Cleared ${removed.length} pending steering message(s)`)}`
              : palette.dim('No pending steering messages'))
            return
          }
          case 'send':
            enqueueSteering(parsed.text)
            return
        }
      },
    })
    : undefined

  const stopClaimed = ctx.on('agent/inbox/claimed', ({ agent: subject, message }) => {
    if (subject !== agent || !steeredIds.delete(message.id)) return
    activity.setQueued(agent.inbox.nextStep.length)
    flushMarkdown()
    newline()
    const summary = clipText(diagnostic(extractTextContent(message.content)), 72)
    emitNotice(`${palette.cyan('↳')} ${palette.dim('Steering applied:')} ${summary}`)
    toolSpacePending = true
  })
  const stopDiscarded = ctx.on('agent/inbox/discarded', ({ agent: subject, message }) => {
    if (subject !== agent || !steeredIds.delete(message.id)) return
    activity.setQueued(agent.inbox.nextStep.length)
  })

  const stopStream = ctx.on('agent/assistant-stream', ({ agent: subject, frame }) => {
    if (subject !== agent || options.json) return
    if (frame.type === 'chunk') {
      if (frame.chunk.type === 'reasoning-delta') {
        if (options.verbose) {
          const delta = printable(frame.chunk.text)
          if (delta) {
            activity.clear()
            process.stderr.write(palette.dim(delta))
            reasoningOpen = !delta.endsWith('\n')
          }
        } else {
          activity.start('Thinking…')
        }
      } else if (frame.chunk.type === 'text-delta') {
        streamed += frame.chunk.text
        writeAssistant(frame.chunk.text)
      }
    } else if (frame.type === 'end') {
      flushMarkdown()
      newline()
    }
  })
  const stopEvents = ctx.on('session/event', (session, event) => {
    // A 'never' policy records a rejection without dispatching a question.
    if (!terminal && event.type === 'approval/decided' && event.data.outcome !== 'allowed-once') {
      const subject = ctx.agents.get(session.id)
      if (subject && owns(subject)) {
        approval.denied = true
        // Let the decision commit before cancelling retries and descendant work.
        queueMicrotask(cancel)
      }
    }
    if (session !== agent.session) return
    switch (event.type) {
      case 'turn/start':
        reason = undefined
        return
      case 'assistant/message': {
        activity.clear()
        endReasoning()
        const answer = extractTextContent(event.data.message.content)
        if (answer) text = answer
        if (!options.json && answer.startsWith(streamed)) {
          const missing = answer.slice(streamed.length)
          writeAssistant(missing)
          streamed = answer
        }
        flushMarkdown()
        newline()
        return
      }
      case 'tool/call': {
        activity.clear()
        endReasoning()
        flushMarkdown()
        newline()
        const operation = describe(event.data).slice(0, 240)
        const space = operation.indexOf(' ')
        const name = space < 0 ? operation : operation.slice(0, space)
        const arg = space < 0 ? '' : operation.slice(space + 1)
        calls.set(event.data.callId, event.data)
        process.stderr.write(`${palette.cyan('•')} ${palette.bold(name)}${arg ? ' ' + palette.dim(arg) : ''}\n`)
        toolSpacePending = true
        activity.start(`Running ${diagnostic(event.data.name)}…`)
        return
      }
      case 'tool/result': {
        if (event.surfaceOp !== 'append') return
        activity.clear()
        const message = event.data.message
        const call = calls.get(message.toolCallId)
        calls.delete(message.toolCallId)
        if (!signal.aborted) {
          process.stderr.write(progress(ctx, agent, call, event.data, options, interactive))
          flushNotices()
          activity.start('Thinking…')
        }
        return
      }
      case 'turn/end':
        activity.clear()
        endReasoning()
        reason = event.data.reason
        failure = undefined
        return
      default:
        // Other plugin events have no terminal output.
        return
    }
  })
  const stopErrors = ctx.on('agent/error', ({ agent: subject, error }) => {
    if (subject === agent) failure = { error }
  })
  const stopAsks = ctx.on('approval/request', async (request, next) => {
    if (!owns(request.agent)) return next()
    if (!terminal) {
      approval.denied = true
      return 'rejected'
    }
    activity.clear()
    endReasoning()
    const control = request.signal ? AbortSignal.any([signal, request.signal]) : signal
    let call = request.callId && request.agent === agent ? calls.get(request.callId) : undefined
    if (request.callId && !call) {
      const events = await request.agent.session.readEvents()
      const event = events.findLast(item => item.type === 'tool/call' && item.data.callId === request.callId)
      if (event?.type === 'tool/call') call = event.data
    }
    const details = request.displayReason?.en ?? request.reason
    // Show all arguments, including the working directory and escalation scope.
    // Never use the truncated progress line as the basis for authorization.
    const description = formatApproval(
      request.toolName,
      ctx.workingDirectory.get(request.agent.session),
      call?.arguments,
      details,
      options.color,
    )
    return terminal.approve(description, control)
  })
  const stopQuestions = ctx.on('user-questions/request', async (request, next) => {
    if (!terminal || request.agent !== agent || !request.questions.length) return next()
    activity.clear()
    endReasoning()
    const control = request.signal ? AbortSignal.any([signal, request.signal]) : signal
    const [item] = request.questions
    if (request.questions.length === 1 && item?.intent?.kind === 'plan-review') {
      const description = [palette.warn('Plan review'), redact(item.detail ?? '')].filter(Boolean).join('\n')
      const answer = await terminal.approve(description, control, diagnostic(item.question) + ' [y/N] ')
      control.throwIfAborted()
      if (answer !== 'allowed-once') throw new UserQuestionError('Plan review dismissed', 'ASK_CANCELLED')
      return { answers: [{ id: item.id, selected: [item.intent.approve] }] }
    }
    if (request.questions.length === 1 && item?.intent?.kind === 'approval') {
      const promptText = item.intent.display?.question.en ?? item.question
      const detail = item.intent.display?.detail?.en ?? item.detail ?? ''
      const description = [palette.warn(diagnostic(promptText)), detail && redact(detail)].filter(Boolean).join('\n')
      const answer = await terminal.approve(description, control)
      control.throwIfAborted()
      if (answer === 'cancelled') throw new UserQuestionError('Approval cancelled', 'ASK_CANCELLED')
      return { answers: [{ id: item.id, selected: [answer === 'allowed-once' ? item.intent.approve : item.intent.reject] }] }
    }
    const answers: AskUserQuestionAnswerItem[] = []
    for (const question of request.questions) {
      answers.push(await promptQuestion(terminal, question, control, palette))
    }
    return { answers }
  })
  try {
    if (interactive) activity.start('Thinking…')
    if (typeof prompt === 'string') {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
    } else if ('steer' in prompt) {
      const message = createUserMessage({ content: [{ type: 'text', text: prompt.steer }], source: { kind: 'user' } })
      steeredIds.add(message.id)
      agent.steer(message)
    } else {
      // Some commands steer the agent immediately. Start listening before dispatch.
      const execution = await ctx.commands.execute(agent, prompt.command, [], signal)
      if (!execution) throw new UsageError('This command is unavailable. Type /help for commands.')
      const { result } = execution
      if (result.kind === 'error') {
        await ctx.sessions.flush(agent.session)
        return { code: 1, text, error: redact(result.text) }
      }
      if (result.text) {
        activity.clear()
        process.stderr.write(redact(result.text) + '\n')
      }
    }
    for (;;) {
      await agent.whenIdle()
      if (signal.aborted && !terminal) return { code: 130, text, error: 'Interrupted' }
      const seq = agent.session.seq
      if (!await tree?.waitForTreeWork(agent) && agent.status === 'idle' && agent.session.seq === seq) break
    }
    await ctx.sessions.flush(agent.session)
    if (failure) throw failure.error
    if (signal.aborted) return { code: 130, text, error: 'Interrupted' }
    if (approval.denied) return { code: 1, text, error: 'Approval required. Run dsh cli interactively to review the request.' }
    if (!reason && typeof prompt !== 'string') return { code: 0, text }
    if (reason?.kind === 'completed') return { code: 0, text }
    if (reason?.kind === 'error') {
      const { code, message } = reason.error
      const config = [
        'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'AUTH', 'NO_CREDENTIAL_STORE', 'ACCOUNT_SIGN_IN_REQUIRED',
        'ACCOUNT_TOKEN_INVALID', 'NO_ADAPTER', 'INVALID_CONFIG', 'MODEL_UNSUPPORTED', 'UNKNOWN_MODEL',
      ].includes(code)
      const hint = code === 'MISSING_CREDENTIAL'
        ? ' For credentials supplied by environment variable, edit ~/.dsh/.env (or $DSH_HOME/.env) and restart the CLI.'
        : ''
      return { code: config ? 2 : 1, text, error: diagnostic(`${code} · ${message}${hint}`) }
    }
    return { code: 1, text, error: `Turn ended · ${reason?.kind ?? 'no result'}` }
  } finally {
    stopSteering?.()
    activity.stop()
    endReasoning()
    flushMarkdown()
    newline()
    stopQuestions()
    stopAsks()
    stopErrors()
    stopEvents()
    stopStream()
    stopDiscarded()
    stopClaimed()
    signal.removeEventListener('abort', cancel)
  }
}
