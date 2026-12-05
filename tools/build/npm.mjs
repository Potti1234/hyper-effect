import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'

/** Run npm without a shell so paths and arguments work on Windows too. */
export const npm = (args, options) => {
  const cli = process.env.npm_execpath
  if (cli !== undefined || process.platform === 'win32') {
    const entry = cli ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    return execFileSync(process.execPath, [entry, ...args], options)
  }
  return execFileSync('npm', args, options)
}
