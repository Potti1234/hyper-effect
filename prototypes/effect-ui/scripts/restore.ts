/* Snapshot and restore: does a session survive a server restart with every
   instance's Model intact (the open dialog, the typed draft, the open select)?

   Snapshot: a MessageLog sink keeps the latest Model per instance path.
   Restore: mount again with the internal `hydrating(state)` and no DOM
   adoption, so the host builds fresh nodes from the restored Models. */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { Effect, Exit, Schema, Scope } from 'effect'
import { MessageLog, Renderer } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import { App } from '../src/app.ts'
import * as RemoteHost from '../src/remote-host.ts'

// effect's exports map hides internals; resolve the file next to its entry.
const effectDist = dirname(createRequire(import.meta.url).resolve('effect/ui'))
const hydrateRun: { hydrating: (state: Renderer.State) => unknown } = await import(
  pathToFileURL(join(effectDist, 'internal', 'hydrateRun.js')).href
)

interface Live {
  readonly component: { readonly model: Schema.Top }
  readonly instance: number
  model: unknown
}

const snapshotLog = () => {
  const live = new Map<string, Live>()
  const log: MessageLog.MessageLog = {
    enabled: true,
    record: entry => {
      const e = entry as any
      if (e._tag === 'Mounted' || e._tag === 'Update') {
        live.set(e.path, { component: e.component, instance: e.instance, model: e.model })
      } else if (e._tag === 'Unmounted' && live.get(e.path)?.instance === e.instance) {
        live.delete(e.path)
      }
    },
  }
  const state = (): Renderer.State => {
    const out: Record<string, unknown> = {}
    for (const [path, { component, model }] of live) {
      out[path] = Schema.encodeUnknownSync(Schema.toCodecJson(component.model as Schema.Codec<unknown, unknown>))(model)
    }
    return out
  }
  return { log, state, live }
}

const PROPS = { count: 3, fruit: 'Banana', notes: ['first'], tabs: 1 }

const start = (state?: Renderer.State) => {
  const remote = RemoteHost.make('eui-root')
  const snapshot = snapshotLog()
  const scope = Scope.makeUnsafe()
  const options: Record<string, unknown> = { head: false }
  if (state !== undefined) options['hydrate'] = hydrateRun.hydrating(state)
  return Effect.runPromise(
    Renderer.mount(App, PROPS, remote.container, options as never).pipe(
      Effect.provide(Renderer.layer(remote.host)),
      Effect.provideService(Html.Host, remote.htmlHost),
      Effect.provideService(HtmlSubscription.GlobalEvents, remote.globalEvents),
      Effect.provideService(MessageLog.MessageLog, snapshot.log),
      Effect.provideService(Scope.Scope, scope),
    ),
  ).then(() => ({ remote, snapshot, scope }))
}

const tick = () => new Promise(r => setTimeout(r, 30))
const nodeOf = (html: string, pattern: RegExp): number => {
  const m = pattern.exec(html)
  if (m === null) throw new Error(`no match for ${pattern}`)
  return Number(m[1])
}
/** Markup without the per-host numbering. */
const sortAttributes = (html: string) =>
  html.replace(/<(\w+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*>/g, (_, tag: string, attrs: string) =>
    `<${tag}${(attrs.match(/\s+[\w:-]+(?:="[^"]*")?/g) ?? []).map(a => a.trim()).sort().map(a => ' ' + a).join('')}>`)
const normalize = (html: string) =>
  sortAttributes(html).replace(/ data-eui-n="\d+"/g, '').replace(/&quot;i&quot;:\d+/g, '&quot;i&quot;:_').replace(/,&quot;i&quot;:\d+/g, '')

const first = await start()
await tick()
// Open the dialog, type a draft, open the select.
const pointer = { button: 0, buttons: 1, clientX: 0, clientY: 0, pointerType: 'mouse', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, detail: 1 }
let html = first.remote.render()
const dialogTrigger = nodeOf(html, /<button[^>]*aria-haspopup="dialog"[^>]*data-eui-n="(\d+)"/)
first.remote.receive({ n: dialogTrigger, e: 'click', p: pointer })
await tick()
html = first.remote.render()
const input = nodeOf(html, /<input[^>]*name="note"[^>]*data-eui-n="(\d+)"/)
first.remote.receive({ n: input, e: 'input', p: { value: 'half a thought', selectionStart: 14, selectionEnd: 14, selectionDirection: 'none', inputType: 'insertText', data: 't', composing: false } })
await tick()
html = first.remote.render()
const state = first.snapshot.state()
console.log('paths in snapshot:', Object.keys(state).length)
for (const [path, value] of Object.entries(state)) console.log(' ', path, JSON.stringify(value).slice(0, 100))
const before = normalize(html)
await Effect.runPromise(Scope.close(first.scope, Exit.void))

// "Restart": a new host and renderer, restored from the JSON snapshot.
const restored = await start(JSON.parse(JSON.stringify(state)))
await tick()
const after = normalize(restored.remote.render())
console.log('draft restored:', /value="half a thought"/.test(after))
console.log('dialog open restored:', /popoverOpen&quot;:true/.test(after) === /popoverOpen&quot;:true/.test(before), /popoverOpen&quot;:true/.test(after))
console.log('markup identical:', before === after)
if (before !== after) {
  let i = 0
  while (i < before.length && before[i] === after[i]) i++
  console.log('first difference at', i)
  console.log(' before:', before.slice(i - 80, i + 160))
  console.log(' after: ', after.slice(i - 80, i + 160))
}
process.exit(0)
