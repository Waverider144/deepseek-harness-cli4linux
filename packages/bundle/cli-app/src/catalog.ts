/** One command catalog drives discovery, selection and help for the active agent. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-commands'
import { createPalette, type Palette } from './style.ts'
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
  '/steering': '[message|list|clear]  Queue steering input or manage queued steering',
  '/exit': 'Save and exit',
  '/quit': 'Save and exit',
}

const HELP_GROUPS: ReadonlyArray<{ title: string; names: readonly string[] }> = [
  { title: 'Navigation', names: ['/cd', '/pwd', '/diff'] },
  { title: 'Session', names: ['/new', '/resume', '/sessions', '/fork', '/rename', '/history', '/clear'] },
  { title: 'Model & Permissions', names: ['/model', '/models', '/effort', '/permissions', '/config'] },
  { title: 'Inspect', names: ['/status', '/context', '/usage', '/tools', '/mcp', '/skills', '/agents', '/tasks'] },
  { title: 'Workflow', names: ['/steering', '/review', '/init', '/plan', '/goal', '/compact', '/feedback'] },
  { title: 'General', names: ['/help', '/exit', '/quit'] },
]

/**
 * Check whether a catalog entry accepts at least one optional or required argument.
 * @param description - Catalog description text.
 * @returns True when the description begins with an argument placeholder.
 */
export function commandTakesArgument(description: string): boolean {
  return /^(?:\[|<)/u.test(description)
}

/**
 * Check whether a catalog entry requires an argument before execution.
 * @param description - Catalog description text.
 * @returns True when the description begins with a required `<...>` placeholder.
 */
export function commandRequiresArgument(description: string): boolean {
  return /^</u.test(description)
}

/**
 * Split a catalog description into its optional argument hint and summary text.
 * @param description - Catalog description text.
 * @returns Argument hint (without trailing spaces) and human summary.
 */
export function splitDescription(description: string): [hint: string, summary: string] {
  if (!commandTakesArgument(description)) return ['', description]
  const sep = description.indexOf('  ')
  if (sep < 0) return ['', description]
  return [description.slice(0, sep), description.slice(sep + 2)]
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
    case '/steer': return '/steering'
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

function formatEntry(name: string, description: string, palette: Palette): string {
  const pad = ' '.repeat(Math.max(2, 16 - name.length))
  const [hint, summary] = splitDescription(description)
  const tail = hint ? palette.dim(hint) + '  ' + summary : summary
  return palette.cyan(name) + pad + tail
}

/**
 * Render the help page or a focused command lookup.
 * @param commands - Commands visible to the current agent.
 * @param query - Optional name or search text.
 * @param color - Whether ANSI color is enabled.
 * @returns Discoverable commands followed by interaction hints.
 */
export function help(commands: ReadonlyMap<string, string>, query: string, color = false): string {
  const palette = createPalette(color)
  const term = query.replace(/^\//u, '').toLowerCase()
  const exact = canonicalName('/' + term)
  const rows = [...commands].filter(([name, description]) => {
    if (!term) return true
    if (commands.has(exact)) return name === exact
    return (name + ' ' + description).toLowerCase().includes(term)
  })
  if (!rows.length) return 'No command matches ' + diagnostic(query) + '. Type /help to see all commands.'

  const footer = [
    'Type / to browse · ↑↓ select · Tab completes commands and paths · \\ continues a line',
    'cd and pwd also work without / · cd - returns to the previous directory',
    'Within 2 seconds · Esc twice interrupts · Ctrl+C twice exits · Ctrl+D exits on an empty line',
    'Aliases  /permission /approvals · /settings · /agent · /ps /jobs · /switch',
  ].map(line => palette.dim(line))

  if (term) {
    return [
      ...rows.map(([name, description]) => formatEntry(name, description, palette)),
      '',
      ...footer,
    ].join('\n')
  }

  const remaining = new Map(rows)
  const sections: string[] = []
  for (const group of HELP_GROUPS) {
    const lines: string[] = []
    for (const name of group.names) {
      const description = remaining.get(name)
      if (description === undefined) continue
      remaining.delete(name)
      lines.push(formatEntry(name, description, palette))
    }
    if (lines.length) {
      sections.push(palette.bold(group.title) + '\n' + lines.join('\n'))
    }
  }
  if (remaining.size) {
    const extra = [...remaining].map(([name, description]) => formatEntry(name, description, palette))
    sections.push(palette.bold('Profile') + '\n' + extra.join('\n'))
  }
  return [
    sections.join('\n\n'),
    '',
    ...footer,
  ].join('\n')
}
