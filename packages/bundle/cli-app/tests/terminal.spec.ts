import assert from 'node:assert/strict'
import { it } from 'vitest'
import { homedir } from 'node:os'
import { canonicalName, commandRequiresArgument, commandTakesArgument, help } from '../src/catalog.ts'
import { commandLine } from '../src/input.ts'
import { MarkdownStream } from '../src/markdown.ts'
import { matchingCommands } from '../src/menu.ts'
import { directoryArgument } from '../src/directory.ts'
import { Shortcuts } from '../src/keyboard.ts'
import { parseOptions, UsageError } from '../src/options.ts'
import { preview } from '../src/progress.ts'
import { parseSteeringInput, SteeringDraft } from '../src/steering.ts'
import { charWidth, clipText, createPalette, displayWidth } from '../src/style.ts'
import { diagnostic, displayPath, printable, redact } from '../src/terminal.ts'
import { formatApproval } from '../src/turn.ts'
import { colorizeDiff } from '../src/workspace.ts'

it('uses an optional id without consuming protected task text', () => {
  assert.equal(parseOptions([]).prompt, undefined)
  assert.equal(parseOptions(['']).prompt, '')
  assert.equal(parseOptions(['--resume']).resume, '')
  assert.equal(parseOptions(['--resume', '--json', 'task']).prompt, 'task')
  assert.equal(parseOptions(['--resume', 'cli-123']).resume, 'cli-123')
  const literal = parseOptions(['--resume', '--', '--resume', '--model', '--json'])
  assert.equal(literal.prompt, '--resume --model --json')
  assert.equal(literal.json, undefined)
})

it('rejects malformed or duplicate selections before opening a session', () => {
  for (const args of [
    ['--model='], ['--model', '  '], ['--resume='], ['--resume', ''],
    ['--resume', 'id', '--resume', 'other'], ['--model', 'a', '--model=b'],
  ]) {
    assert.throws(() => parseOptions(args), UsageError)
  }
  assert.throws(() => parseOptions(['--missing']))
  assert.equal(parseOptions(['--no-color']).color, false)
})

it('protects the terminal and keeps whitespace visible for approval review', () => {
  assert.equal(printable('\x1b[2Jabc\r\n\u202e项目'), 'abc\n项目')
  assert.equal(printable('a\x1b') + printable('[31mb'), 'a[31mb')
  assert.equal(redact('run  two   words'), 'run  two   words')
  assert.equal(displayPath('/a  b/c\nd\t'), '/a  b/c\\nd\\t')
  assert.equal(diagnostic('Authorization: Bearer private-value\nAPI_KEY=other'), 'Authorization: Bearer [redacted] API_KEY=[redacted]')
})

it('shows applied edits without printing unchanged lines or raw secrets', () => {
  const edits = [{ path: '例子.md', oldText: 'same\nfoo\n', newText: 'same\nbar\n' }]
  assert.equal(preview(edits, 3, false), '\n    例子.md\n    - foo\n    + bar')
  assert.equal(preview(edits, 0, true), '')
  assert.match(preview(edits, 3, true), /\x1b\[32m\+ bar/u)
  const created = [{ path: 'new', oldText: null, newText: 'API_KEY=private-value\nline 2\nline 3' }]
  assert.equal(preview(created, 3, false), '\n    new\n    + API_KEY=[redacted]\n    …')
})

it('requires two consecutive presses of the same shortcut within two seconds', () => {
  const keys = new Shortcuts()
  const ctrlC = { name: 'c', ctrl: true, sequence: '\x03' }
  const escape = { name: 'escape', sequence: '\x1b', meta: true }
  assert.equal(keys.press(ctrlC, 100), 'confirm-exit')
  assert.equal(keys.press(ctrlC, 2_101), 'confirm-exit')
  assert.equal(keys.press(ctrlC, 2_102), 'exit')
  assert.equal(keys.press(ctrlC, 2_103), 'confirm-exit')
  assert.equal(keys.press(escape, 2_104), 'confirm-interrupt')
  assert.equal(keys.press({ name: 'up', sequence: '\x1b[A' }, 2_105), undefined)
  assert.equal(keys.press(escape, 2_106), 'confirm-interrupt')
  assert.equal(keys.press(escape, 4_106), 'interrupt')
  assert.equal(keys.press({ ...escape, sequence: '\x1b\x1b' }, 4_107), 'interrupt')
  assert.equal(keys.press({ name: 'c', ctrl: true, meta: true }, 4_108), undefined)
  assert.equal(keys.press({ name: 'enter', meta: true, sequence: '\x1b\x1b\n' }, 4_109), 'interrupt')
  assert.equal(keys.press({ name: 'up', sequence: '\x1b\x1b[A' }, 4_110), undefined)
})

it('parses cd paths as data and keeps shell expansions literal', () => {
  assert.equal(directoryArgument(''), homedir())
  assert.equal(directoryArgument('~/项目 A'), homedir() + '/项目 A')
  assert.equal(directoryArgument('-', '/first'), '/first')
  assert.equal(directoryArgument('"../项目 A"'), '../项目 A')
  assert.equal(directoryArgument("'a b'"), 'a b')
  assert.equal(directoryArgument('a\\ b'), 'a b')
  assert.equal(directoryArgument('$(touch .sentinel)'), '$(touch .sentinel)')
  for (const path of ['-', '"missing', '""', 'a\nb']) assert.throws(() => directoryArgument(path), UsageError)
})

it('only treats explicit directory and slash commands as local input', () => {
  assert.equal(commandLine(' cd ../我的目录 '), '/cd ../我的目录')
  assert.equal(commandLine('cd'), '/cd')
  assert.equal(commandLine('pwd'), '/pwd')
  assert.equal(commandLine(' /pwd '), '/pwd')
  assert.equal(commandLine('cdrom'), undefined)
  assert.equal(commandLine('please cd into the directory'), undefined)
  assert.equal(commandLine('explain\ncd example'), undefined)
})

it('filters the active menu and keeps aliases on the same command path', () => {
  const commands = new Map([['/cd', 'Change directory'], ['/config', 'Show settings'], ['/pwd', 'Show working directory']])
  assert.deepEqual(matchingCommands(commands, '/'), [...commands.keys()])
  assert.deepEqual(matchingCommands(commands, '/C'), ['/cd', '/config'])
  assert.deepEqual(matchingCommands(commands, '/cd /tmp'), [])
  assert.deepEqual(matchingCommands(commands, '/work/dir'), [])
  assert.match(help(commands, 'settings'), /\/config +Show settings/u)
  assert.match(help(commands, '/cd'), /\/cd +Change directory/u)
  assert.doesNotMatch(help(commands, 'cd'), /Show working directory/u)
  assert.match(help(commands, 'foo'), /No command matches/u)
  for (const name of ['/permission', '/approval', '/approvals']) assert.equal(canonicalName(name), '/permissions')
  assert.equal(commandTakesArgument('[id]  Open a saved session'), true)
  assert.equal(commandTakesArgument('<title>  Rename'), true)
  assert.equal(commandTakesArgument('Show settings'), false)
  assert.equal(commandRequiresArgument('<title>  Rename'), true)
  assert.equal(commandRequiresArgument('[id]  Open'), false)

  const grouped = new Map([
    ['/cd', '[dir]  Change dir'],
    ['/new', 'Start new'],
    ['/very-long-command', 'Extra command description'],
  ])
  const full = help(grouped, '', false)
  assert.match(full, /Navigation\n\/cd/u)
  assert.match(full, /Session\n\/new/u)
  assert.match(full, /Profile\n\/very-long-command  Extra command description/u)
  assert.match(help(grouped, '', true), /\x1b\[1mNavigation\x1b\[0m/u)
})

it('computes display widths, clips text, and styles palettes consistently', () => {
  assert.equal(charWidth('a'), 1)
  assert.equal(charWidth('▸'), 1)
  assert.equal(charWidth('中'), 2)
  assert.equal(displayWidth('\x1b[36m▸ 中文\x1b[0m'), 6)
  assert.equal(clipText('▸ hello world', 8), '▸ hello…')
  assert.equal(clipText('中文测试', 5), '中文…')
  const plain = createPalette(false)
  assert.equal(plain.key('Model', 8), 'Model   ')
  assert.equal(plain.warn('alert'), 'alert')
  const colored = createPalette(true)
  assert.equal(colored.key('Model', 8), '\x1b[2mModel\x1b[0m   ')
  assert.equal(colored.warn('alert'), '\x1b[1;33malert\x1b[0m')
})

it('formats incremental markdown streams across chunk boundaries without cursor rewinds', () => {
  const plain = new MarkdownStream(false)
  assert.equal(plain.write('**bold** `code`'), '**bold** `code`')
  assert.equal(plain.flush(), '')

  const md = new MarkdownStream(true)
  const chunks = ['# Ti', 'tle\n- ', 'item *', '*bold** and `in', 'line`\n```ts\nconst x = 1\n```\n']
  const rendered = chunks.map(part => md.write(part)).join('') + md.flush()
  assert.match(rendered, /\x1b\[1;36mTitle\x1b\[0m/u)
  assert.match(rendered, /\x1b\[36m•\x1b\[39m item \x1b\[1mbold\x1b\[22m and \x1b\[36minline\x1b\[39m/u)
  assert.match(rendered, /\x1b\[2m  ── ts ──\x1b\[0m/u)
  assert.match(rendered, /  \x1b\[36mconst x = 1\x1b\[0m/u)
})

it('renders workspace-relative diff previews, colorized git diffs, and readable approvals', () => {
  const edits = [{ path: '/repo/src/app.ts', oldText: 'a\n', newText: 'b\n' }]
  assert.equal(preview(edits, 5, false, '/repo'), '\n    src/app.ts\n    - a\n    + b')
  assert.equal(preview(edits, 5, false, '/other'), '\n    /repo/src/app.ts\n    - a\n    + b')

  const diff = '?? extra.txt\ndiff --git a/x b/x\n@@ -1 +1 @@\n-old\n+new'
  assert.equal(colorizeDiff(diff, false), diff)
  const coloredDiff = colorizeDiff(diff, true)
  assert.match(coloredDiff, /\x1b\[33m\?\?\x1b\[0m extra\.txt/u)
  assert.match(coloredDiff, /\x1b\[36m@@ -1 \+1 @@\x1b\[0m/u)
  assert.match(coloredDiff, /\x1b\[31m-old\x1b\[0m/u)
  assert.match(coloredDiff, /\x1b\[32m\+new\x1b\[0m/u)

  const approval = formatApproval(
    'bash',
    '/repo',
    JSON.stringify({ command: 'echo TOKEN=secret', justification: 'Check output' }),
    'Allow full access',
    false,
  )
  assert.match(approval, /^Approval required · bash/u)
  assert.match(approval, /Workspace  \/repo/u)
  assert.match(approval, /  command: echo TOKEN=\[redacted\]/u)
  assert.match(approval, /  justification: Check output/u)
  assert.match(approval, /Allow full access$/u)
})

it('parses natural or /steering inputs and manages UTF-8 steering drafts', () => {
  assert.equal(canonicalName('/steer'), '/steering')
  assert.deepEqual(parseSteeringInput('   '), { kind: 'empty' })
  assert.deepEqual(parseSteeringInput('改用最小改动'), { kind: 'send', text: '改用最小改动' })
  assert.deepEqual(parseSteeringInput('/steering 关注测试'), { kind: 'send', text: '关注测试' })
  assert.deepEqual(parseSteeringInput('/steer  先看报错 '), { kind: 'send', text: '先看报错' })
  assert.deepEqual(parseSteeringInput('/steering'), { kind: 'list' })
  assert.deepEqual(parseSteeringInput('/steer list'), { kind: 'list' })
  assert.deepEqual(parseSteeringInput('/steering clear'), { kind: 'clear' })

  const draft = new SteeringDraft()
  assert.equal(draft.empty, true)
  draft.append('hello 中文🌲')
  assert.equal(draft.text, 'hello 中文🌲')
  assert.equal(draft.backspace(), true)
  assert.equal(draft.text, 'hello 中文')
  assert.equal(draft.deleteWord(), true)
  assert.equal(draft.text, 'hello ')
  assert.equal(draft.deleteWord(), true)
  assert.equal(draft.text, '')
  draft.append('very long steering prompt tail')
  const previewLine = draft.render(24, 1, false)
  assert.match(previewLine, /^↳ steer \(1 queued\): …/u)
  assert.equal(previewLine.endsWith('tail'), true)
  assert.equal(draft.take(), 'very long steering prompt tail')
  assert.equal(draft.empty, true)
})
