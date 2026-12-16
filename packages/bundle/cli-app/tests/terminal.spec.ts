import assert from 'node:assert/strict'
import { it } from 'vitest'
import { parseOptions, UsageError } from '../src/options.ts'
import { preview } from '../src/progress.ts'
import { diagnostic, printable, redact } from '../src/terminal.ts'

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
