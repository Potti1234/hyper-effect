import { dirname } from 'node:path'

import type { Plugin } from 'esbuild'

/** Kit components keep their Mount factories private. Capture them as the
 *  browser evaluates those components, alongside the app's own factories.
 *  Each client bundle owns one registry, shared across its lazy chunks. */
export const mountPlugin: Plugin = {
  name: 'hyper-effect-mounts',
  setup(builder) {
    builder.onResolve({ filter: /^hyper-effect:mounts$/ }, () => ({ path: 'registry', namespace: 'hyper-mounts' }))
    builder.onLoad({ filter: /.*/, namespace: 'hyper-mounts' }, () => ({
      contents: 'export const registry = new Map()',
    }))

    // App code can import the public subpath. The UI barrel and kit modules
    // use relative imports. Only intercept Effect's own resolved Mount module.
    builder.onResolve({ filter: /^(?:effect\/ui\/Mount|.*\/Mount\.js)$/ }, async args => {
      if (args.namespace === 'hyper-mount-factories' || args.pluginData === mountPlugin) return
      const resolved = await builder.resolve(args.path, {
        kind: args.kind,
        resolveDir: args.resolveDir,
        importer: args.importer,
        pluginData: mountPlugin,
      })
      if (resolved.external || !/[\\/]effect[\\/]dist[\\/]ui[\\/]Mount\.js$/.test(resolved.path)) return
      return { path: resolved.path, namespace: 'hyper-mount-factories' }
    })
    builder.onLoad({ filter: /.*/, namespace: 'hyper-mount-factories' }, ({ path }) => {
      return {
        resolveDir: dirname(path),
        contents: `
          import * as Mount from './Mount.js'
          export * from './Mount.js'
          import { registry } from 'hyper-effect:mounts'

          function register(factory) {
            const named = registry.get(factory.name)
            if (named) named.push(factory)
            else registry.set(factory.name, [factory])
            return factory
          }

          export const make = (...args) => register(Mount.make(...args))
          export const makeStream = (...args) => register(Mount.makeStream(...args))
        `,
      }
    })
  },
}
