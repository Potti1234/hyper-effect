/* Drives one session without a browser: mounts the app on a RemoteHost,
   posts events the way client.ts does, and prints what the browser would get. */
import { Effect, Scope } from 'effect'
import { Renderer } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import { App } from '../src/app.ts'
import * as RemoteHost from '../src/remote-host.ts'

const remote = RemoteHost.make('eui-root')
const flushes: Array<RemoteHost.Flush> = []
remote.onFlush(f => flushes.push(f))
const scope = Scope.makeUnsafe()
await Effect.runPromise(
  Renderer.mount(App, { count: 0, fruit: 'Banana', notes: [], tabs: 1 }, remote.container, { head: false }).pipe(
    Effect.provide(Renderer.layer(remote.host)),
    Effect.provideService(Html.Host, remote.htmlHost),
    Effect.provideService(HtmlSubscription.GlobalEvents, remote.globalEvents),
    Effect.provideService(Scope.Scope, scope),
  ),
)
const tick = () => new Promise(r => setTimeout(r, 20))
const find = (pattern: RegExp): number => {
  const m = pattern.exec(remote.render())
  if (m === null) throw new Error(`no match for ${pattern}`)
  return Number(m[1])
}
const key = (key: string) => ({ key, code: key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, composing: false })

await tick()
const trigger = find(/<button[^>]*role="combobox"[^>]*data-eui-n="(\d+)"/)
const pointer = { button: 0, buttons: 1, clientX: 0, clientY: 0, pointerType: 'mouse', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, detail: 1 }
for (const e of ['mousedown', 'mouseup', 'click']) remote.receive({ n: trigger, e, p: pointer })
await tick()
console.log('after click: commands', JSON.stringify(flushes.flatMap(f => f.commands)))
if (process.env['SHOW'] === '1') {
  for (const m of remote.render().matchAll(/<(\w+)([^>]*data-eui-n="(\d+)"[^>]*)>/g)) {
    const attr = (name: string) => (new RegExp(`${name}="([^"]*)"`).exec(m[2]!) ?? [])[1]?.replace(/&quot;/g, '') ?? ''
    console.log(m[1], m[3], attr('role'), attr('data-eui-on'), attr('data-eui-mount').slice(0, 80), attr('data-eui-props'))
  }
}
for (const m of remote.render().matchAll(/<(w+)([^>]*data-eui-n="(d+)"[^>]*)>/g)) console.log(m[1], m[3], (/role="(w+)"/.exec(m[2]) ?? [])[1] ?? "", (/data-eui-on="([^"]*)"/.exec(m[2]) ?? [])[1]?.replace(/&quot;/g, "") ?? "", (/data-eui-mount="([^"]*)"/.exec(m[2]) ?? [])[1]?.replace(/&quot;/g, "").slice(0, 60) ?? "")
flushes.length = 0
const listbox = find(/role="listbox"[^>]*data-eui-n="(\d+)"/)
for (const k of process.argv.slice(2).length ? process.argv.slice(2) : ['ArrowDown', 'ArrowDown']) {
  remote.receive({ n: listbox, e: 'keydown', p: key(k) })
}
await tick()
console.log('after keys: commands', JSON.stringify(flushes.flatMap(f => f.commands)))
console.log('highlighted', /data-highlighted[^>]*>([^<]*)/.exec(remote.render())?.[1])
process.exit(0)
