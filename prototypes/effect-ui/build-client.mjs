// Bundles src/client.ts for the browser. Datastar is served separately and
// imported from /datastar.js, so the plugins register with the same instance.
import { build } from 'esbuild'

import { mountPlugin } from '../../packages/core/src/mount-plugin.ts'

await build({
  plugins: [mountPlugin],
  entryPoints: ['src/client.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: 'dist/client.js',
  external: ['/datastar.js'],
  // Keep every kit module: their mount definitions register on evaluation.
  treeShaking: true,
  minify: true,
  metafile: true,
  logLevel: 'warning',
}).then(result => {
  const bytes = Object.values(result.metafile.outputs)[0].bytes
  console.log(`dist/client.js ${(bytes / 1024).toFixed(0)} KiB`)
})
