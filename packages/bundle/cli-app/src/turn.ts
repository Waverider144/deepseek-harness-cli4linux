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
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { UsageError, type Options } from './options.ts'
import { progress } from './progress.ts'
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

/** A message, or a registered command that can start its own turn. */
export type Submission = string | { readonly command: string }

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
 * @param terminal - Approval channel, absent for unattended runs.
 * @returns The final answer after Session flush.
 */
export async function submit(
  ctx: Context, agent: Agent, prompt: Submission, signal: AbortSignal, options: Options, terminal?: Terminal,
): Promise<Result> {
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
  const approval = { denied: false }
  let text = ''
  let streamed = ''
  let reason: SessionEvent<'turn/end'>['data']['reason'] | undefined
  let failure: { error: unknown } | undefined
  const newline = (): void => {
    if (!options.json && streamed && !streamed.endsWith('\n')) process.stdout.write('\n')
    streamed = ''
  }
  const stopStream = ctx.on('agent/assistant-stream', ({ agent: subject, frame }) => {
    if (subject !== agent || options.json) return
    if (frame.type === 'chunk' && frame.chunk.type === 'text-delta') {
      streamed += frame.chunk.text
      process.stdout.write(printable(frame.chunk.text))
    } else if (frame.type === 'end') {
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
        const answer = extractTextContent(event.data.message.content)
        if (answer) text = answer
        if (!options.json && answer.startsWith(streamed)) {
          process.stdout.write(printable(answer.slice(streamed.length)))
          streamed = answer
        }
        newline()
        return
      }
      case 'tool/call': {
        const operation = describe(event.data)
        calls.set(event.data.callId, event.data)
        process.stderr.write(`• ${operation.slice(0, 240)}\n`)
        return
      }
      case 'tool/result': {
        if (event.surfaceOp !== 'append') return
        const message = event.data.message
        const call = calls.get(message.toolCallId)
        calls.delete(message.toolCallId)
        if (!signal.aborted) process.stderr.write(progress(ctx, agent, call, event.data, options, !!terminal))
        return
      }
      case 'turn/end':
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
    const description = [
      `Approval required · ${diagnostic(request.toolName)}`,
      `Workspace · ${displayPath(ctx.workingDirectory.get(request.agent.session))}`,
      call && redact(call.arguments),
      details && diagnostic(details),
    ].filter(Boolean).join('\n')
    return terminal.approve(description, control)
  })
  const stopQuestions = ctx.on('user-questions/request', async (request, next) => {
    const [item] = request.questions
    if (!terminal || request.agent !== agent || request.questions.length !== 1 || item?.intent?.kind !== 'plan-review') {
      return next()
    }
    const control = request.signal ? AbortSignal.any([signal, request.signal]) : signal
    const description = ['Plan review', redact(item.detail ?? '')].join('\n')
    const answer = await terminal.approve(description, control, diagnostic(item.question) + ' [y/N] ')
    control.throwIfAborted()
    if (answer !== 'allowed-once') throw new UserQuestionError('Plan review dismissed', 'ASK_CANCELLED')
    return { answers: [{ id: item.id, selected: [item.intent.approve] }] }
  })
  try {
    if (typeof prompt === 'string') {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
    } else {
      // Some commands steer the agent immediately. Start listening before dispatch.
      const execution = await ctx.commands.execute(agent, prompt.command, [], signal)
      if (!execution) throw new UsageError('This command is unavailable. Type /help for commands.')
      const { result } = execution
      if (result.kind === 'error') {
        await ctx.sessions.flush(agent.session)
        return { code: 1, text, error: redact(result.text) }
      }
      if (result.text) process.stderr.write(redact(result.text) + '\n')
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
    stopQuestions()
    stopAsks()
    stopErrors()
    stopEvents()
    stopStream()
    signal.removeEventListener('abort', cancel)
    newline()
  }
}
