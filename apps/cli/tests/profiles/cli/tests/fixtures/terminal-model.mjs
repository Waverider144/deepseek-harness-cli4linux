/** Keyless provider. Its observations come from the actual request and tool replies. */
import { randomUUID } from 'node:crypto'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'

function * tool(name, args) {
  const id = randomUUID()
  const input = JSON.stringify(args)
  yield { type: 'block-start', index: 0, blockType: 'tool-call' }
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: input }
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: input } }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

function content(message) {
  return message.content.filter(item => item.type === 'text').map(item => item.text).join('')
}

class TerminalModel extends LlmAdapter {
  async listModels(provider) {
    return Promise.all(['test-model', 'reasoning'].map(model => this.resolveModel(provider, model)))
  }

  async resolveModel(provider, model) {
    const info = { provider, id: model, name: model, context: { contextWindow: 128000 }, defaultMaxTokens: 2048 }
    if (model === 'reasoning') info.reasoning = {
      efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low',
    }
    return info
  }

  async * stream({ messages, signal, model }) {
    const index = messages.findLastIndex(message => message.role === 'user' && message.source.kind === 'user')
    const prompt = index >= 0 ? content(messages[index]) : ''
    const results = messages.slice(index + 1).filter(message => message.role === 'tool')
    let text = `Reply ${model} · ${prompt}`
    if (prompt === 'recall') text = messages.slice(0, index).some(message =>
      message.role === 'user' && content(message).includes('松树')) ? 'remembered' : 'forgotten'
    if (prompt === 'failure') throw new LlmError('offline connection reset', 'SERVER')
    if (prompt === 'redact') throw new LlmError('Authorization: Bearer fixture-private-value', 'AUTH')
    if (prompt === 'credential') throw new LlmError('Set DEEPSEEK_API_KEY in your environment', 'MISSING_CREDENTIAL')
    if (messages.some(item => item.source.kind === 'agent-message' && content(item).includes('inspect-fixture-child'))) {
      text = 'offline child finished'
    }
    if (prompt === '/checkone hello') {
      const skill = messages.find(message => message.source.kind === 'skill-invocation' && message.source.name === 'checkone')
      text = skill && content(skill).includes('Fixture skill test') ? 'project skill loaded' : 'missing skill'
    }
    if (prompt === 'propose') {
      if (!results.length) return yield * tool('exit_plan_mode', { plan: '# Offline plan\nRead the files.' })
      text = results.map(content).join('\n')
    }
    if (prompt === 'mcp') {
      if (!results.length) return yield * tool('mcp__fixture__greet', { name: '松树' })
      text = results.map(content).join('\n')
    }
    if (prompt === 'delegate') {
      if (!results.length) return yield * tool('subagent', { description: 'Inspect fixture child', prompt: 'inspect-fixture-child' })
      const notice = messages.slice(index + 1).find(item => item.source.kind === 'subagent-settled')
      if (!notice && results.length === 1 && !results[0].isError) return yield * tool('wait_agent', { timeout_ms: 10000 })
      text = notice ? content(notice) : results.map(content).join('\n')
    }
    if (prompt === 'project') {
      if (!results.length) return yield * tool('glob', { pattern: '*.txt' })
      if (results.length === 1) return yield * tool('grep', { pattern: '秋天', include: '*.txt' })
      if (results.length === 2) return yield * tool('bash', {
        command: 'git status --short -- example.txt && node --test check.cjs && echo TEST_RUN_OK',
        description: 'Check the temporary repository and run its tests',
      })
      text = results.map(content).join('\n')
    }
    if (prompt === 'files') {
      if (!results.length) return yield * tool('write', { file_path: 'example.txt', content: '春天' })
      if (results.length === 1) return yield * tool('read', { file_path: 'example.txt' })
      if (results.length === 2) return yield * tool('edit', { file_path: 'example.txt', old_string: '春天', new_string: '秋天' })
      if (results.length === 3) return yield * tool('bash', { command: 'pwd && cat example.txt', description: 'Read the edited file' })
      text = results.map(content).join('\n')
    }
    if (prompt === 'ask') {
      if (!results.length) return yield * tool('bash', {
        command: 'printf approved > decision.txt', description: 'Record the decision',
        sandbox_permissions: 'danger-full-access', justification: 'Exercise one-operation approval',
      })
      text = results[0].isError ? 'declined' : 'granted'
    }
    if (prompt === 'question') {
      if (!results.length) return yield * tool('ask_user_question', {
        questions: [{
          id: 'mode',
          header: 'Mode',
          question: 'Choose output mode',
          options: [
            { label: 'Fast', description: 'Quick summary' },
            { label: 'Deep', description: 'Full analysis' },
          ],
        }],
      })
      text = results.map(content).join('\n')
    }
    let textIndex = 0
    if (prompt === 'think') {
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: 0, text: 'hidden-cot-step' }
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'hidden-cot-step' } }
      text = 'thought-done'
      textIndex = 1
    }
    if (prompt === 'steerable') {
      if (!results.length) return yield * tool('bash', {
        command: 'sleep 0.45 && echo STEP1_DONE', description: 'Run steerable step',
      })
      text = 'unsteered'
    }
    const prevUserIdx = messages.slice(0, Math.max(0, index)).findLastIndex(
      message => message.role === 'user' && message.source.kind === 'user',
    )
    if (prevUserIdx >= 0 && content(messages[prevUserIdx]) === 'steerable'
      && messages.slice(prevUserIdx + 1, index).some(m => m.role === 'tool' && content(m).includes('STEP1_DONE'))) {
      text = `steered: ${prompt}`
    }
    if (prompt === 'slow-ask') {
      if (!results.length) return yield * tool('bash', {
        command: 'sleep 0.35 && echo PREP_DONE', description: 'Prepare approval',
      })
      if (results.length === 1) return yield * tool('bash', {
        command: 'printf approved > steer-approval.txt', description: 'Record steering isolation',
        sandbox_permissions: 'danger-full-access', justification: 'Verify steering draft isolation',
      })
      text = results[1].isError ? 'declined' : 'granted'
    }
    yield { type: 'block-start', index: textIndex, blockType: 'text' }
    if (prompt === 'wait') {
      yield { type: 'text-delta', index: textIndex, text: 'interruptible' }
      await new Promise(resolve => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', resolve, { once: true })
      })
      signal.throwIfAborted()
    }
    for (const part of [text.slice(0, 3), text.slice(3)]) yield { type: 'text-delta', index: textIndex, text: part }
    yield { type: 'block-end', index: textIndex, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 7, outputTokens: 3 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** Fixture Cordis name. */
export const name = 'terminal-model'
/** Registry dependency. */
export const inject = ['llm']

/**
 * Install the scripted provider for the test profile.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Test profile context.
 */
export function apply(ctx) {
  ctx.llm.registerAdapter(['fixture'], new TerminalModel())
}
