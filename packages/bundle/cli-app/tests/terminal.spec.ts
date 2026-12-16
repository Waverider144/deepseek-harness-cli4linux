import assert from 'node:assert/strict'
import { it } from 'vitest'
import { homedir } from 'node:os'
import { canonicalName, help } from '../src/catalog.ts'
import { commandLine } from '../src/input.ts'
import { matchingCommands } from '../src/menu.ts'
import { directoryArgument } from '../src/directory.ts'
import { Shortcuts } from '../src/keyboard.ts'
import { parseOptions, UsageError } from '../src/options.ts'
import { preview } from '../src/progress.ts'
import { diagnostic, displayPath, printable, redact } from '../src/terminal.ts'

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
})
