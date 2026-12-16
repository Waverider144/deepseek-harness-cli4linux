/** One command catalog drives discovery, selection and help for the active agent. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-commands'
import { diagnostic } from './terminal.ts'

const local = {
  '/help': '[command]  List commands and keyboard shortcuts',
  '/cd': '[directory|-]  Change the working directory',
  '/pwd': 'Show the current working directory',
  '/diff': '[--stat|--staged]  Inspect Git changes locally',
  '/review': '[focus]  Ask the agent to review changes',
  '/init': '[focus]  Ask the agent to prepare AGENTS.md',
  '/new': 'Start a new session here',
  '/resume': '[id]  Open a saved session',
  '/sessions': 'List sessions in this workspace',
  '/fork': 'Branch the current conversation',
  '/rename': '<title>  Rename this conversation',
  '/history': '[count]  Show recent user prompts',
  '/model': '[[provider:]id]  Show or select a model',
  '/models': '[provider]  List advertised models',
  '/effort': '[level|default]  Inspect or set reasoning effort',
  '/context': 'Show context use and remaining capacity',
  '/usage': 'Show cumulative token counts',
  '/status': 'Show the workspace, model and session',
  '/config': 'Show active terminal settings',
  '/permissions': '[preset]  Inspect or change session permissions',
  '/mcp': 'List connected servers and their tools',
  '/tools': '[filter]  List available tools',
  '/skills': '[filter]  Discover /skill-name shortcuts',
  '/agents': 'List this session’s subagents',
  '/tasks': 'Show background jobs for this session',
  '/clear': 'Clear the screen and keep this session',
  '/exit': 'Save and exit',
  '/quit': 'Save and exit',
}

/**
 * Resolve aliases before applying command-specific permission and argument checks.
 * @param name - Command token with its leading slash.
 * @returns Primary name or the original token if it has no alias.
 */
export function canonicalName(name: string): string {
  switch (name) {
    case '/':
    case '/?': return '/help'
    case '/approval':
    case '/approvals':
    case '/permission': return '/permissions'
    case '/settings': return '/config'
    case '/jobs':
    case '/ps': return '/tasks'
    case '/agent': return '/agents'
    case '/switch': return '/resume'
    default: return name
  }
}

/**
 * Include the command handlers actually visible in this agent's scoped registry.
 * @param ctx - Profile services.
 * @param agent - Owner of the command namespace.
 * @returns Terminal-safe command names and short descriptions.
 */
export function catalog(ctx: Context, agent: Agent): ReadonlyMap<string, string> {
  const entries = new Map<string, string>(Object.entries(local))
  for (const { name, description, input } of ctx.commands.list(agent)) {
    const key = '/' + name
    if (entries.has(canonicalName(key))) continue
    const hint = input?.hint ? diagnostic(input.hint) + '  ' : ''
    entries.set(key, hint + diagnostic(description))
  }
  return entries
}

/**
 * Render the help page or a focused command lookup.
 * @param commands - Commands visible to the current agent.
 * @param query - Optional name or search text.
 * @returns Discoverable commands followed by interaction hints.
 */
export function help(commands: ReadonlyMap<string, string>, query: string): string {
  const term = query.replace(/^\//u, '').toLowerCase()
  const exact = canonicalName('/' + term)
  const rows = [...commands].filter(([name, description]) => {
    if (!term) return true
    if (commands.has(exact)) return name === exact
    return (name + ' ' + description).toLowerCase().includes(term)
  })
  if (!rows.length) return 'No command matches ' + diagnostic(query) + '. Type /help to see all commands.'
  return [
    ...rows.map(([name, description]) => name.padEnd(16) + description),
    '',
    'Type / to browse · ↑↓ select · Tab completes commands and paths · \\ continues a line',
    'cd and pwd also work without / · cd - returns to the previous directory',
    'Within 2 seconds · Esc twice interrupts · Ctrl+C twice exits · Ctrl+D exits on an empty line',
    'Aliases  /permission /approvals · /settings · /agent · /ps /jobs · /switch',
  ].join('\n')
}
