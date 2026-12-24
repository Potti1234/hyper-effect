/* The page's client bundle: hyper-effect's client, the kit modules and the
   app's own mounts, built with esbuild when the server starts.

   An app names its entry (`Options.client`), a module that imports the kit
   components and mounts its pages use and then calls `start()` from
   `@hyper-effect/core/client`. Without one, the default entry imports the
   whole kit. Datastar stays a separate script: the bundle imports it from
   the URL the page loads it from, so the plugins register with the same
   instance.

   The build splits code, so a mount that imports a large library
   dynamically (MapLibre) loads it only when it runs. Two Vite conventions
   the crease components use are understood: `import url from
   './worker.js?worker&url'` (the worker is bundled on its own and the
   import gives its URL) and importing a CSS file (it is bundled on its own
   and linked into the page when the importing module runs). Every file is
   served under `/_hyper/client/` with its content hash in its name, cached
   as immutable. */
import { createHash } from 'node:crypto'
import { basename, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Effect } from 'effect'

import { mountPlugin } from './mount-plugin.ts'

export const CLIENT_PATH = '/_hyper/client/'

export interface ClientFile {
  readonly source: Uint8Array
  readonly contentType: string
}

export interface ClientBundle {
  /** The entry the page loads, `/_hyper/client/<name>-<hash>.js`. */
  readonly path: string
}

export type ClientOptions =
  | {
      /** The bundle's entry module (a file path). */
      readonly entry: string
      /** Minified unless false. */
      readonly minify?: boolean
    }
  | {
      /** A client built and served elsewhere: the URL of its entry. For a
       *  server that can't run esbuild, such as a sandboxed process whose
       *  pages a host serves (the host builds the client and serves it). */
      readonly path: string
    }

export const DEFAULT_ENTRY = fileURLToPath(
  new URL(`./client/default${extname(fileURLToPath(import.meta.url))}`, import.meta.url),
)

/** Every file of every client built in this process, by name. */
const files = new Map<string, ClientFile>()

export const clientFile = (name: string): ClientFile | undefined => files.get(name)

const builds = new Map<string, Promise<ClientBundle>>()

const hashOf = (bytes: Uint8Array | string): string =>
  createHash('sha256').update(bytes).digest('base64url').slice(0, 12).replace(/[-_]/g, 'x')

const contentType = (name: string): string =>
  name.endsWith('.css')
    ? 'text/css; charset=utf-8'
    : name.endsWith('.map')
      ? 'application/json'
      : 'text/javascript; charset=utf-8'

/** Adds a file under its content hash and gives its URL. */
const addFile = (stem: string, extension: string, source: Uint8Array | string): string => {
  const bytes = typeof source === 'string' ? new TextEncoder().encode(source) : source
  const name = `${stem}-${hashOf(bytes)}${extension}`
  files.set(name, { source: bytes, contentType: contentType(name) })
  return CLIENT_PATH + name
}

const build = async (entry: string, datastarUrl: string, minify: boolean): Promise<ClientBundle> => {
  // esbuild is only needed by servers that build the client.
  const esbuild = await import('esbuild')
  /** A file bundled on its own (a worker, a stylesheet), by its path. */
  const separate = async (path: string, loader: 'js' | 'css'): Promise<string> => {
    const result = await esbuild.build({
      entryPoints: [path],
      bundle: true,
      write: false,
      minify,
      logLevel: 'warning',
      ...(loader === 'js' ? { format: 'esm' as const, platform: 'browser' as const, target: 'es2022' } : {}),
      // Fonts and images a stylesheet names travel inline.
      loader: { '.woff': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl' },
      outdir: dirname(path),
    })
    const output = result.outputFiles.find(file => file.path.endsWith(loader === 'css' ? '.css' : '.js'))
    if (output === undefined) throw new Error(`hyper-effect: bundling ${path} wrote nothing`)
    return addFile(basename(path, extname(path)).replace(/[^a-z0-9-]/gi, '-'), loader === 'css' ? '.css' : '.js', output.contents)
  }
  const result = await esbuild.build({
    entryPoints: { client: entry },
    bundle: true,
    write: false,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify,
    legalComments: 'none',
    logLevel: 'warning',
    outdir: 'out',
    entryNames: '[name]-[hash]',
    chunkNames: 'chunk-[hash]',
    plugins: [
      mountPlugin,
      {
        name: 'hyper-effect-client',
        setup: builder => {
          builder.onResolve({ filter: /^hyper-effect:datastar$/ }, () => ({ path: datastarUrl, external: true }))
          // Vite's `?worker&url`: the worker bundled on its own, its URL.
          builder.onResolve({ filter: /\?worker&url$/ }, async args => {
            const resolved = await builder.resolve(args.path.replace(/\?worker&url$/, ''), {
              kind: 'import-statement',
              resolveDir: args.resolveDir,
            })
            if (resolved.errors.length > 0) return { errors: resolved.errors }
            return { path: resolved.path, namespace: 'hyper-worker-url' }
          })
          builder.onLoad({ filter: /.*/, namespace: 'hyper-worker-url' }, async args => ({
            contents: `export default ${JSON.stringify(await separate(args.path, 'js'))}`,
            loader: 'js',
          }))
          // A stylesheet imported by a module: linked when the module runs.
          builder.onLoad({ filter: /\.css$/ }, async args => {
            const url = await separate(args.path, 'css')
            return {
              contents:
                `const url = ${JSON.stringify(url)}\n` +
                `if (!document.querySelector('link[href="' + url + '"]')) {\n` +
                `  const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = url; document.head.append(link)\n` +
                `}\nexport default url\n`,
              loader: 'js',
            }
          })
        },
      },
    ],
  })
  let path: string | undefined
  for (const output of result.outputFiles) {
    // Chunks import each other by relative path: their names stay as built.
    const name = basename(output.path)
    files.set(name, { source: output.contents, contentType: contentType(name) })
    if (name.startsWith('client-') && name.endsWith('.js')) path = CLIENT_PATH + name
  }
  if (path === undefined) throw new Error('hyper-effect: the client build wrote no entry')
  return { path }
}

/** Builds the client bundle once per entry and Datastar URL. */
export const clientBundle = (options: ClientOptions, datastarUrl: string): Effect.Effect<ClientBundle> =>
  Effect.promise(() => {
    if ('path' in options) return Promise.resolve({ path: options.path })
    const minify = options.minify ?? true
    const key = `${options.entry}\n${datastarUrl}\n${minify}`
    let pending = builds.get(key)
    if (pending === undefined) {
      pending = build(options.entry, datastarUrl, minify)
      pending.catch(() => builds.delete(key))
      builds.set(key, pending)
    }
    return pending
  })
