/** Project-local Session discovery and exclusive Agent ownership. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type AgentHandle, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-llm'
import { SANDBOX_MODES } from '@deepseek-ai/dsh-sandbox-policy'
import { SessionSeq, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-working-directory'
import { UsageError } from './options.ts'

/**
 * Resolve a provider-qualified model id or keep the current provider for a bare id.
 * @param ctx - Live provider registry.
 * @param current - Configured or recorded selection.
 * @param value - Model requested by the user.
 * @returns Model selection without carrying effort settings across different models.
 */
export function chooseModel(ctx: Context, current: ModelSelection, value: string): ModelSelection {
  const split = value.indexOf(':')
  const provider = split < 0 ? current.provider : value.slice(0, split)
  const model = value.slice(split + 1)
  if (!model || /\s/u.test(model) || !provider) throw new UsageError('Expected [provider:]model')
  if (!ctx.llm.listProviders().some(entry => entry.id === provider)) {
    throw new UsageError(`Unknown provider ${provider}. Use /model to see available providers.`)
  }
  if (provider === current.provider && model === current.model) return current
  return { provider, model }
}

function local(header: SessionHeader): boolean {
  // After /cd the header still names the original directory. Check the committed
  // workingDirectory projection for both discovery and admission under the lease.
  return header.cwd !== undefined && header.origin === undefined
    && (!header.isSeeded || header.id.startsWith('cli-fork-'))
}

const identity = ['agentPreset', 'workingDirectory', 'workingDirectoryHost'] as const
const recency = [...identity, 'sessionListMetadata'] as const
const summary = [...recency, 'title'] as const
type SessionRow = { id: SessionId; time: number; title: string | null }

async function metadata(ctx: Context, header: SessionHeader, signal: AbortSignal, mode: 'list' | 'resume') {
  const keys = mode === 'list' ? summary : recency
  // Checkpoints can lag the log. Only use them to display the list, never
  // to select the most recent conversation or decide whether it can open.
  if (mode === 'list' && !ctx.sessions.get(header.id)) {
    const cached = ctx.sessionProjections.getProjectionsFromCache(header, keys)?.values
    if (cached?.sessionListMetadata?.lastPromptAt != null && identity.every(key => key in cached)) return cached
  }
  using observed = await ctx.sessionQuery.observeSession(header.id, { signal, projectionMode: 'none' })
  const snapshot = ctx.sessionProjections.getProjections(observed.data, keys)
  if ('error' in snapshot) throw snapshot.error
  return snapshot.values
}

/**
 * Use the query service's blankness and human-prompt metadata, so opening an empty
 * prompt does not displace a useful conversation as the most recent Session.
 * @param ctx - CLI services.
 * @param cwd - Canonical project path.
 * @param signal - Cancellation of the read.
 * @param mode - Display the list or identify the latest prompt for resumption.
 * @returns CLI Sessions ordered by their last human prompt.
 */
export async function sessions(ctx: Context, cwd: string, signal: AbortSignal, mode: 'list' | 'resume'): Promise<SessionRow[]> {
  const records = await ctx.sessionQuery.listSessions(signal)
  const result: SessionRow[] = []
  for (const { header } of records) {
    signal.throwIfAborted()
    if (!header.id.startsWith('cli-') || !local(header)) continue
    const values = await metadata(ctx, header, signal, mode)
    if (values.agentPreset !== null || values.workingDirectory !== cwd || values.workingDirectoryHost) continue
    const time = values.sessionListMetadata?.lastPromptAt
    if (time != null) result.push({ id: header.id, time, title: values.title ?? null })
  }
  return result.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id))
}

async function resolveSessionId(ctx: Context, cwd: string, resume: string, signal: AbortSignal): Promise<string> {
  if (!resume) {
    const latest = (await sessions(ctx, cwd, signal, 'resume')).find(row => !ctx.agents.get(row.id))?.id
    if (!latest) throw new UsageError('No previous CLI session in this workspace')
    return latest
  }
  if (/^[1-9]\d*$/u.test(resume)) {
    const rows = await sessions(ctx, cwd, signal, 'list')
    const chosen = rows[Number(resume) - 1]
    if (!chosen) throw new UsageError(`No session at index ${resume}. Use /sessions to list sessions.`)
    return chosen.id
  }
  if (!/^[\w-]+$/u.test(resume)) throw new UsageError('Invalid session id')
  const rows = await sessions(ctx, cwd, signal, 'list')
  if (rows.some(row => row.id === resume)) return resume
  const matches = rows.filter(row => row.id.startsWith(resume) || row.id.startsWith('cli-' + resume))
  if (matches.length === 1 && matches[0]) return matches[0].id
  if (matches.length > 1) throw new UsageError(`Ambiguous session prefix ${resume} (${matches.length} matches)`)
  return resume
}

/**
 * Open a fresh Agent or resume under the live writer lease. Validate recorded
 * policy and directory before publishing the resumed Agent or accepting follow-ups.
 * @param ctx - Application services.
 * @param cwd - Canonical workspace path.
 * @param resume - Omitted for a new Agent, empty for the latest, a 1-based index, prefix, or exact id.
 * @param model - Explicit model override, if any.
 * @param signal - Startup cancellation.
 * @returns The exclusively owned Agent handle.
 */
export async function openSession(
  ctx: Context, cwd: string, resume: string | undefined, model: string | undefined, signal: AbortSignal,
): Promise<AgentHandle> {
  if (!ctx.get('sessionPersistence')) throw new UsageError('The cli profile needs Session persistence to save and resume tasks')
  const defaults = ctx.agentDefaultModel.currentSelection()
  if (resume === undefined) {
    const agentOptions = model === undefined ? defaults : chooseModel(ctx, defaults, model)
    return ctx.agents.create({
      sessionId: brandString<SessionId>(`cli-${randomUUID()}`),
      meta: { cwd }, agentOptions, signal,
      setup: (scope) => { installModelSelection(scope) },
    })
  }
  const id = await resolveSessionId(ctx, cwd, resume, signal)
  const sessionId = brandString<SessionId>(id)
  if (ctx.agents.get(sessionId)) throw new UsageError('Session already open')
  const incompatible = (): UsageError => new UsageError(`Session ${id} is not a standalone session in this workspace`)
  // Release the read handle before taking the writer lease. Recheck its identity in setup.
  {
    using observed = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
    const snapshot = ctx.sessionProjections.getProjections(observed.data, identity)
    if ('error' in snapshot) throw snapshot.error
    const { values } = snapshot
    if (!local(observed.header) || values.agentPreset !== null
      || values.workingDirectory !== cwd || values.workingDirectoryHost) throw incompatible()
  }
  return ctx.agents.resume({
    resumeSessionId: sessionId, agentOptions: defaults, signal,
    setup(scope, agent) {
      const { session } = agent
      if (!local(session.header) || ctx.agentPresets.presetForSession(session) !== null
        || ctx.workingDirectory.get(session) !== cwd || ctx.workingDirectory.host(session)) throw incompatible()
      const sandbox = ctx.sandboxPolicy
      const override = sandbox.overrideOf(session)
      if (override !== undefined && SANDBOX_MODES.indexOf(override) > SANDBOX_MODES.indexOf(sandbox.defaultMode)) {
        throw new UsageError('This session requires broader file access than the current profile allows')
      }
      if (model !== undefined) agent.model.select(chooseModel(ctx, agent.model.current() ?? defaults, model))
      installModelSelection(scope)
    },
  })
}

/**
 * Fork an idle CLI conversation with the official persisted Session seed. The
 * caller keeps ownership of the original until the new handle is ready.
 * @param ctx - Application services.
 * @param agent - Source root.
 * @param signal - User cancellation.
 * @returns A new, independently writable root in the current workspace.
 */
export async function forkSession(ctx: Context, agent: Agent, signal: AbortSignal): Promise<AgentHandle> {
  const boundary = ctx.agents.turnBoundaryOf(agent.session)
  if (agent.status !== 'idle' || !boundary.lastTurn || boundary.openTurnStartSeq !== null) {
    throw new UsageError('Finish a turn before using /fork')
  }
  await ctx.sessions.flush(agent.session)
  using source = await ctx.sessionQuery.observeSession(agent.id, { signal, projectionMode: 'none' })
  signal.throwIfAborted()
  const id = brandString<SessionId>(`cli-fork-${randomUUID()}`)
  const child = await source.data.fork(id, {
    at: SessionSeq(source.data.seq - 1),
    meta: { cwd: ctx.workingDirectory.get(agent.session) },
  })
  return await ctx.agents.createFromData(child, {
    mode: 'create', signal, agentOptions: selection(ctx, agent),
    setup: (scope) => { installModelSelection(scope) },
  })
}

/**
 * Read the live route including any pending selection.
 * @param ctx - App context.
 * @param agent - Active root.
 * @returns The selected route or the profile default.
 */
export function selection(ctx: Context, agent: Agent): ModelSelection {
  return agent.model.current() ?? ctx.agentDefaultModel.currentSelection()
}

/**
 * Quiesce descendants and persist outstanding command changes before releasing the writer.
 * @param ctx - Application context.
 * @param handle - Owned Agent.
 */
export async function releaseSession(ctx: Context, handle: AgentHandle): Promise<void> {
  try {
    await ctx.get('subagents')?.drainDescendants([handle.agent])
    await ctx.sessions.flush(handle.agent.session)
  } finally {
    await handle.dispose()
  }
}
