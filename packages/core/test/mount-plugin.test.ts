import { execFileSync } from 'node:child_process'

import { assert, it } from '@effect/vitest'
import { Effect } from 'effect'
import { build } from 'esbuild'

import { mountPlugin } from '../src/mount-plugin'

// Execute the minified client code in a fresh process. Includes private kit
// factories, the UI barrel and direct imports of the Mount subpath.
it.live('collects kit and app mounts in the client and keeps same-name definitions', () =>
  Effect.gen(function* () {
    const bundle = yield* Effect.promise(() => build({
      bundle: true,
      minify: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      plugins: [mountPlugin],
      stdin: {
        resolveDir: import.meta.dirname,
        contents: `
          import { registry } from 'hyper-effect:mounts'
          import { Mount } from 'effect/ui'
          import { makeStream } from 'effect/ui/Mount'
          import * as Select from 'effect/ui/kit/Select'
          import * as Dialog from 'effect/ui/kit/Dialog'

          const one = Mount.make('shared', {}, () => {})
          const two = makeStream('shared', {}, () => {})
          const found = registry.get('shared')
          console.log(JSON.stringify([
            Object.keys(Select).length > 0 && registry.get('TrackSelect')?.length,
            Object.keys(Dialog).length > 0 && registry.get('TrackDialog')?.length,
            found?.length, found?.[0] === one, found?.[1] === two,
            Symbol.for('effect/ui/Mount/registry') in globalThis
          ]))
        `,
      },
    }))
    const output = execFileSync(process.execPath, ['--input-type=module'], {
      input: bundle.outputFiles[0]!.contents,
      encoding: 'utf8',
    })
    assert.deepStrictEqual(JSON.parse(output), [1, 1, 2, true, true, false])
  }),
)
