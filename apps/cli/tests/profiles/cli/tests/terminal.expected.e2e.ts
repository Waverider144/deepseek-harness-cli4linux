/** Keyless Linux profile acceptance through the public launcher in a real PTY. */
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { expect, it } from 'vitest'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'

it.skipIf(process.platform !== 'linux')('keeps project sessions, streams tools and handles terminal decisions', async () => {
  const fixture = (path: string): string => fileURLToPath(new URL(path, import.meta.url))
  const launch = resolveExampleLaunch({
    srcBin: fixture('../../../../src/bin.ts'),
    tsconfigPath: fixture('../../../../../../tsconfig.json'),
    sourceImport: 'tsx/esm',
    configArgs: ['cli', '--patch', fixture('./fixtures/terminal.patch.yml')],
  })
  const { stdout } = await execa('python3', [fixture('./terminal.py'), launch.command, ...launch.args], {
    env: launch.env, timeout: 210_000,
  })
  expect(stdout).toBe('Terminal profile passed')
}, 225_000)
