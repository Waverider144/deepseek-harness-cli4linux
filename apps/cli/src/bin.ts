#!/usr/bin/env node
/**
 * Command-line entry for dsh.
 * @module @deepseek-ai/dsh/bin
 */

/* v8 ignore file -- built-bin acceptance exercises this self-executing dispatch. */

import { resolve } from 'node:path'
import { getDshRuntimeVersion, loadLayeredEnv, StartupError } from '@deepseek-ai/dsh-app-boot'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { parseDshArgs, terminalWorkspace, wantsJson } from './args.ts'
import { reportStartupFailure } from './startup-diagnostics.ts'
import type { RunProfileOptions } from './profile-boot.ts'

/** Installation-owned dependencies supplied by a packaged CLI launcher. */
export type RunCliOptions = Pick<RunProfileOptions, 'packageManager'> & {
  /** Permit plugin commands for Desktop's existing profile; reserved for its installed carrier. */
  manageDesktopProfile?: boolean
}

function terminalError(message: string, json: boolean): void {
  process.stderr.write(`dsh: ${message}\n`)
  if (json) process.stdout.write(JSON.stringify({ code: 2, text: '', error: message }) + '\n')
  process.exitCode = 2
}

/**
 * Run the public dsh command-line interface.
 * @param options - Package runtime and Desktop profile access supplied by the installation.
 * @returns a promise that settles when the selected command mode finishes.
 */
export async function runCli(options: RunCliOptions = {}): Promise<void> {
  const version = getDshRuntimeVersion()
  const { manageDesktopProfile, ...profileOptions } = options
  const invocation = parseDshArgs(process.argv.slice(2), version, manageDesktopProfile)

  switch (invocation.mode) {
    case 'exit':
      process.exitCode = invocation.exitCode
      return
    case 'profile': {
      // Cwd determines the environment layer, filesystem and permission roots before plugins mount.
      const terminal = invocation.profile === 'cli'
      const json = terminal && wantsJson(invocation.args)
      if (terminal) {
        try {
          const { cwd, args } = terminalWorkspace(invocation.args)
          if (cwd !== undefined) {
            invocation.patches = invocation.patches.map(file => resolve(file))
            process.chdir(cwd)
          }
          invocation.args = args
        } catch (error) {
          const message = error instanceof Error && !('code' in error)
            ? error.message : 'Cannot open --cwd. Check the directory and its permissions.'
          terminalError(message, json)
          return
        }
        if (invocation.patches.length === 0 && invocation.fromDefaultProfile === undefined) {
          const end = invocation.args.indexOf('--')
          const flags = end < 0 ? invocation.args : invocation.args.slice(0, end)
          if (flags.includes('-h') || flags.includes('--help')) {
            const { HELP, parseOptions, diagnostic } = await import('@deepseek-ai/dsh-cli-app')
            try {
              const options = parseOptions(invocation.args)
              if (options.help) {
                process.stdout.write(json ? JSON.stringify({ code: 0, text: HELP }) + '\n' : HELP)
                return
              }
            } catch (error) {
              terminalError(diagnostic(error), json)
              return
            }
          }
        }
      }
      const { runProfile } = await import('./profile-boot.ts')
      try {
        await runProfile({
          environment: loadLayeredEnv('dsh'),
          profile: invocation.profile,
          fromDefaultProfile: invocation.fromDefaultProfile,
          patchFiles: invocation.patches,
          args: invocation.args,
          ...profileOptions,
        })
      } catch (error) {
        if (terminal) {
          // A raw startup report can contain secrets from plugin configuration.
          const failed = error instanceof StartupError
            ? error.entries.filter(entry => entry.required).map(entry => entry.id).join(', ') : ''
          const detail = failed ? ` (required plugins: ${failed})` : ''
          terminalError(`Could not start the cli profile${detail}. Check its configuration, patches and installation.`, json)
          return
        }
        if (!(error instanceof StartupError)) throw error
        await reportStartupFailure(error, { home: resolveDshHome(), version, profile: invocation.profile })
        process.exit(1)
      }
      break
    }
    case 'plugin': {
      const { runPlugin } = await import('./plugin.ts')
      process.exitCode = await runPlugin(invocation.profile, invocation.args, options.packageManager)
      break
    }
    case 'dump-config': {
      const { runDumpConfig } = await import('./dump-config.ts')
      runDumpConfig(
        invocation.profile,
        invocation.defaultOnly,
        invocation.patches,
        invocation.fromDefaultProfile,
      )
      break
    }
    case 'dump-config-schema': {
      const { runDumpConfigSchema } = await import('./dump-config-schema.ts')
      await runDumpConfigSchema(invocation.profile, invocation.patches, invocation.fromDefaultProfile)
      break
    }
    default:
      invocation satisfies never
      throw new Error(`dsh: unhandled invocation mode ${JSON.stringify(invocation)}`)
  }
}

if (import.meta.main) {
  await runCli()
}
