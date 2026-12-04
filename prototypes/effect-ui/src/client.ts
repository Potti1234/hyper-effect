/* The browser half: Datastar plugins that let Effect UI's own BrowserHost do
   what only a browser can, on elements the server rendered.

   Datastar keeps the page in step (SSE stream, morphs, reconnects). Each
   plugin starts when an element with its attribute appears, re-runs when
   the attribute changes and cleans up when the element goes:

   - data-eui-on     BrowserHost.setEvents with stand-in handlers; its own
                     listeners build Effect UI's plain payloads, which are
                     posted to the session in order
   - data-eui-props  BrowserHost.setProp + commit: value, checked, open
                     ("modal" shows a modal dialog), popoverOpen
   - data-eui-mount  runs the named kit mount (TrackSelect, TrackDialog, ...)
                     from the patched registry, follows its args, posts
                     its results
   - data-eui-listen document/window listeners the session subscribed to

   A `datastar-eui-commands` SSE event runs focus, scrollIntoView, select
   and requestSubmit through BrowserHost.htmlHost after the patch. */
// @ts-expect-error -- served by the prototype server, not resolved by TypeScript
import { attribute, watcher } from '/datastar.js'
import { Effect, Fiber, ManagedRuntime, PubSub, Schema, Stream } from 'effect'
import { BrowserHost, HtmlSubscription } from 'effect/ui/html'
// The kit components this app uses. Evaluating them registers their mounts;
// a real build would generate this list from the pages.
import * as Kit from 'effect/ui/kit'

// Evaluating the kit registers its mount definitions (prototype patch).
const registry = (globalThis as any)[Symbol.for('effect/ui/Mount/registry')] as
  | Map<string, ReadonlyArray<any>>
  | undefined
if (registry === undefined || Object.keys(Kit).length === 0) {
  throw new Error('eui: the mount registry is missing; is the effect patch applied?')
}

const host = BrowserHost.makeHost(document)
const htmlHost = BrowserHost.htmlHost
const runtime = ManagedRuntime.make(BrowserHost.layer())
const endpoint = document.querySelector<HTMLMetaElement>('meta[name="eui-endpoint"]')!.content

// ---------------------------------------------------------------------------
// Posting, in order
// ---------------------------------------------------------------------------

type Outbound = { n: number; e: string; p: unknown } | { m: number; r: unknown } | { l: number; p: unknown }

let queue: Array<Outbound> = []
let queuedInputs: Array<Element> = []
let sending = false
/** Input events posted for an element and not yet answered. */
const pendingInputs = new Map<Element, number>()
const timings: Array<number> = []
const debug: Array<string> = []
;(window as any).__eui = { timings, registry, debug }
/** The last 500 lines of what the client did, for tests and debugging. */
const trace = (line: string): void => {
  debug.push(line)
  if (debug.length > 500) debug.splice(0, debug.length - 500)
}

let batchSeq = 0

const send = async (): Promise<void> => {
  if (sending || queue.length === 0) return
  sending = true
  const batch = queue
  const inputs = queuedInputs
  queue = []
  queuedInputs = []
  const id = ++batchSeq
  if (keyQueued) {
    keyQueued = false
    keyBatch = id
  }
  const startedAt = performance.now()
  try {
    await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ i: id, b: batch }) })
  } finally {
    timings.push(performance.now() - startedAt)
    sending = false
    for (const element of inputs) {
      const left = (pendingInputs.get(element) ?? 1) - 1
      if (left > 0) pendingInputs.set(element, left)
      else {
        pendingInputs.delete(element)
        // The server has seen every edit: its value is authoritative again.
        applyProps(element as HTMLElement)
      }
    }
    void send()
  }
}

const post = (message: Outbound, input?: Element): void => {
  queue.push(message)
  if (input !== undefined) {
    queuedInputs.push(input)
    pendingInputs.set(input, (pendingInputs.get(input) ?? 0) + 1)
  }
  queueMicrotask(() => void send())
}

const nodeId = (element: Element): number => Number(element.getAttribute('data-eui-n'))

// ---------------------------------------------------------------------------
// Keys wait for the answer to the previous press
// ---------------------------------------------------------------------------

/* Focus moves when the server's answer arrives: a focus command, or a kit
   mount that follows its args (the menu's highlighted item, a dialog that
   focuses its field once its own mount has reported back). A key pressed
   before then would go to the element that had focus, not the one the
   previous key or click moved it to.

   So after a press, until the page settles (no post in flight, and a quiet
   moment after the last answer for the mounts it started to run and post),
   keys on non-editable elements are held, and replayed on the focused
   element once it has. The window closes when the page settles, so later
   traffic (hover, positioning) never holds keys, and a held key is let go
   after a second whatever happens. Typing into a field that has focus is
   never held. */
let keyQueued = false
/** The batch holding the last press posted, and the last batch answered. */
let keyBatch = 0
let acked = 0
/** Until when a press may still move focus; 0 once the page has settled. */
let pressWindowUntil = 0
/** Until when the last answer's mounts may still be starting. */
let quietUntil = 0
const QUIET_MS = 50
const WINDOW_MS = 1000
/** Events that can move focus on the server's answer. */
const PRESSES: ReadonlySet<string> = new Set(['keydown', 'keyup', 'click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit'])
const held: Array<KeyboardEvent> = []
let replaying = false
let releaseTimer: ReturnType<typeof setTimeout> | undefined
let settleTimer: ReturnType<typeof setTimeout> | undefined

const editable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(target.type)))

const keyPending = (): boolean => keyQueued || acked < keyBatch
const unsettled = (): boolean =>
  keyPending() || queue.length > 0 || acked < batchSeq || performance.now() < quietUntil

/** Called when a press is posted. */
const pressed = (): void => {
  keyQueued = true
  pressWindowUntil = performance.now() + WINDOW_MS
}

const hold = (event: Event): void => {
  if (replaying || !(event instanceof KeyboardEvent) || !event.isTrusted) return
  if (held.length === 0) {
    if (editable(event.target) || event.key === 'Tab') return
    if (performance.now() > pressWindowUntil || !unsettled()) return
  }
  event.preventDefault()
  event.stopImmediatePropagation()
  held.push(event)
  trace(`${Math.round(performance.now())} hold ${event.type} ${event.key} on ${(event.target as Element).tagName}`)
  clearTimeout(releaseTimer)
  // An answer that never comes (a dropped stream) doesn't hold keys forever.
  releaseTimer = setTimeout(() => replay(true), WINDOW_MS)
}
window.addEventListener('keydown', hold, { capture: true })
window.addEventListener('keyup', hold, { capture: true })
// Focus moved into a field: the held keys are typing, give them to it now.
window.addEventListener('focusin', event => {
  if (held.length > 0 && editable(event.target)) setTimeout(() => replay(true), 0)
}, { capture: true })

const ACTIVATES = 'button, a[href], summary, input[type="checkbox"], input[type="radio"], input[type="submit"]'

const replay = (force = false): void => {
  if (!force && unsettled()) return
  if (!unsettled()) pressWindowUntil = 0
  while (held.length > 0) {
    const original = held.shift()!
    const target = document.activeElement ?? document.body
    const copy = new KeyboardEvent(original.type, {
      key: original.key,
      code: original.code,
      location: original.location,
      repeat: original.repeat,
      shiftKey: original.shiftKey,
      ctrlKey: original.ctrlKey,
      altKey: original.altKey,
      metaKey: original.metaKey,
      bubbles: true,
      cancelable: true,
      composed: true,
    })
    trace(`${Math.round(performance.now())} replay ${copy.type} ${copy.key} on ${target.tagName}${force ? ' (forced)' : ''}`)
    replaying = true
    const allowed = target.dispatchEvent(copy)
    replaying = false
    // A synthetic key has no default action; give back the ones that matter.
    if (allowed && target instanceof HTMLElement) {
      const plain = !original.ctrlKey && !original.metaKey && !original.altKey
      if (target.matches(ACTIVATES)) {
        if ((original.type === 'keydown' && original.key === 'Enter') || (original.type === 'keyup' && original.key === ' ')) target.click()
      } else if (original.type === 'keydown' && plain && editable(target)) {
        // execCommand is deprecated but is the one way to type that keeps
        // undo and fires the input events a real key would.
        if (original.key.length === 1) document.execCommand('insertText', false, original.key)
        else if (original.key === 'Backspace') document.execCommand('delete')
        else if (original.key === 'Enter' && target instanceof HTMLInputElement) target.form?.requestSubmit()
      }
    }
    // A key the server must answer first: the next waits for that answer.
    // Keys typed into a field go on, as typing is never held.
    if (!force && keyPending() && !editable(target)) break
  }
  if (held.length === 0) clearTimeout(releaseTimer)
}

/** After an answer: its patch and commands have run; its mounts get a
    quiet moment to start and post before held keys are replayed. */
const answered = (id: number): void => {
  acked = Math.max(acked, id)
  quietUntil = performance.now() + QUIET_MS
  if (held.length > 0) trace(`${Math.round(performance.now())} ack ${id} of ${batchSeq}, queued ${queue.length}, keyPending ${keyPending()}`)
  clearTimeout(settleTimer)
  settleTimer = setTimeout(() => replay(), QUIET_MS + 1)
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/* The handler runs on the server, after the browser had to decide whether
   to cancel the event. `preventDefault: true` cancels only when the handler
   produces a message. For key events the server sends `k`: the keys its
   handler answers, each with a bitmask over the modifier combinations
   (shift 1, ctrl 2, alt 4, meta 8); `*` is any printable key. Other events
   with `preventDefault: true` are always cancelled. */
interface On {
  readonly preventDefault?: boolean | 'always'
  readonly k?: Readonly<Record<string, number>>
}

const cancels = (options: On | undefined, payload: any): boolean => {
  if (options?.preventDefault === 'always') return true
  if (options?.preventDefault !== true) return false
  const keys = options.k
  if (keys === undefined) return true
  if (payload?.composing === true || typeof payload?.key !== 'string') return false
  const key: string = payload.key
  const bits = keys[key] ?? (key.length === 1 ? keys['*'] : undefined)
  if (bits === undefined) return false
  const mask = (payload.shift ? 1 : 0) | (payload.ctrl ? 2 : 0) | (payload.alt ? 4 : 0) | (payload.meta ? 8 : 0)
  return ((bits >> mask) & 1) === 1
}

/** The latest handlers set per element; a stale cleanup leaves them alone. */
const eventsOwner = new WeakMap<Element, object>()

attribute({
  name: 'eui-on',
  requirement: { key: 'denied', value: 'must' },
  apply({ el, value }: { el: HTMLElement; value: string }) {
    const owner = {}
    eventsOwner.set(el, owner)
    const on = JSON.parse(value) as Record<string, On>
    const handlers: Record<string, string> = {}
    for (const event of Object.keys(on)) handlers[event] = event
    host.setEvents(
      el,
      handlers,
      (event, _handler, payload: any, onMessage) => {
        const isInput = (event === 'input' || event === 'change') && typeof payload?.value === 'string' && el.hasAttribute('data-eui-props')
        if (isInput) {
          // Keep the typed value: BrowserHost restores a controlled value
          // after the event, and the server's answer is still on its way.
          host.setProp(el, 'value', payload.value)
        }
        if (PRESSES.has(event)) pressed()
        post({ n: nodeId(el), e: event, p: payload }, isInput ? el : undefined)
        if (cancels(on[event], payload)) onMessage?.(on[event] as any)
        return true
      },
      on as any,
    )
    // When the attribute changes, Datastar may run the old cleanup after
    // the new apply.
    return () => {
      if (eventsOwner.get(el) !== owner) return
      eventsOwner.delete(el)
      host.setEvents(el, {}, () => false, {})
    }
  },
})

// ---------------------------------------------------------------------------
// Controlled properties
// ---------------------------------------------------------------------------

function applyProps(el: HTMLElement): void {
  const raw = el.getAttribute('data-eui-props')
  if (raw === null) return
  const props = JSON.parse(raw) as Record<string, unknown>
  const typing = (pendingInputs.get(el) ?? 0) > 0
  for (const [name, value] of Object.entries(props)) {
    if (name === 'value' && typing) continue
    host.setProp(el, name, value)
  }
  host.commit?.()
}

attribute({
  name: 'eui-props',
  requirement: { key: 'denied', value: 'must' },
  apply({ el }: { el: HTMLElement }) {
    applyProps(el)
  },
})

// ---------------------------------------------------------------------------
// Mounts
// ---------------------------------------------------------------------------

interface Running {
  readonly fiber: Fiber.Fiber<unknown, unknown>
  /** Broadcast: a mount body may read its changes more than once
   *  (TrackSelect merges its own watcher with trackPosition). */
  readonly changes: PubSub.PubSub<unknown>
  args: string
}

const running = new WeakMap<Element, Map<number, Running>>()

const stop = (el: Element, id: number): void => {
  const mounts = running.get(el)
  const mount = mounts?.get(id)
  if (mount === undefined) return
  trace(`stop #${id}`)
  mounts!.delete(id)
  Effect.runFork(Fiber.interrupt(mount.fiber))
}

/** Two kit mounts can share a name; their args' field names tell them apart. */
const definitionOf = (name: string, fields: string): any => {
  const named = registry.get(name) ?? []
  const matching = named.filter(d => Object.keys(d.args?.fields ?? {}).sort().join(',') === fields)
  if (matching.length > 1) console.warn(`eui: ${matching.length} mounts are named ${name} with args (${fields}); using the first`)
  return matching[0]
}

const start = (el: HTMLElement, id: number, name: string, fields: string, encoded: unknown): Running | undefined => {
  const definition = definitionOf(name, fields)
  if (definition === undefined) {
    console.warn(`eui: no mount named ${name} with args (${fields})`)
    return undefined
  }
  const decode = Schema.decodeUnknownSync(definition.args)
  const args = decode(encoded)
  const changes = Effect.runSync(PubSub.unbounded<unknown>())
  const issued = definition(args)
  const body = issued.run(el, args, Stream.fromPubSub(changes), (result: unknown) =>
    Effect.sync(() => post({ m: id, r: result })),
  ) as Effect.Effect<unknown, never, never>
  const fiber = runtime.runFork(
    Effect.scoped(body).pipe(
      Effect.catchCause(cause => Effect.sync(() => console.error(`eui: mount ${name} failed`, cause))),
    ),
  )
  return { fiber, changes, args: JSON.stringify(encoded) }
}

attribute({
  name: 'eui-mount',
  requirement: { key: 'denied', value: 'must' },
  apply({ el, value }: { el: HTMLElement; value: string }) {
    const specs = JSON.parse(value) as ReadonlyArray<{ i: number; name: string; f: string; args: unknown }>
    let mounts = running.get(el)
    if (mounts === undefined) running.set(el, (mounts = new Map()))
    const keep = new Set<number>()
    for (const spec of specs) {
      keep.add(spec.i)
      const current = mounts.get(spec.i)
      if (current === undefined) {
        trace(`start ${spec.name}#${spec.i}`)
        const started = start(el, spec.i, spec.name, spec.f, spec.args)
        if (started !== undefined) mounts.set(spec.i, started)
      } else {
        const args = JSON.stringify(spec.args)
        trace(`apply ${spec.name}#${spec.i} ${args === current.args ? "same" : "changed"}`)
        if (args !== current.args) {
          current.args = args
          const definition = definitionOf(spec.name, spec.f)
          Effect.runSync(PubSub.publish(current.changes, Schema.decodeUnknownSync(definition.args)(spec.args)))
        }
      }
    }
    for (const id of [...mounts.keys()]) if (!keep.has(id)) stop(el, id)
    return () => {
      // Datastar cleans up before it re-applies a changed attribute; only
      // stop what is really gone.
      queueMicrotask(() => {
        if (el.isConnected && el.hasAttribute('data-eui-mount')) return
        for (const id of [...(running.get(el)?.keys() ?? [])]) stop(el, id)
      })
    }
  },
})

// ---------------------------------------------------------------------------
// Document and window listeners
// ---------------------------------------------------------------------------

const globalEvents = runtime.runSync(
  Effect.gen(function* () {
    return yield* HtmlSubscription.GlobalEvents
  }),
)
const listening = new Map<number, () => void>()

attribute({
  name: 'eui-listen',
  requirement: { key: 'denied', value: 'must' },
  apply({ value }: { value: string }) {
    const specs = JSON.parse(value) as ReadonlyArray<{ i: number; t: 'document' | 'window'; e: string; c: boolean; x: boolean }>
    const keep = new Set(specs.map(s => s.i))
    for (const [id, off] of listening) if (!keep.has(id)) (off(), listening.delete(id))
    for (const spec of specs) {
      if (listening.has(spec.i)) continue
      listening.set(
        spec.i,
        globalEvents.listen(spec.t, spec.e, { capture: spec.c, custom: spec.x }, payload => post({ l: spec.i, p: payload })),
      )
    }
  },
})

// ---------------------------------------------------------------------------
// Attribute patches
// ---------------------------------------------------------------------------

/* An element whose own attributes changed comes as its attribute list, not
   as a morph of its subtree. Applied as Datastar's morph would: attributes
   not in the list go, the rest are set, and the ones named in
   `data-preserve-attr` stay as the browser has them. Datastar sees the
   changes to its own attributes and re-applies their plugins. */
watcher({
  name: 'datastar-eui-attrs',
  apply(_ctx: unknown, args: { attrs?: string }) {
    for (const { n, a } of JSON.parse(args.attrs ?? '[]') as ReadonlyArray<{ n: number; a: ReadonlyArray<[string, string]> }>) {
      const el = document.querySelector(`[data-eui-n="${n}"]`)
      if (el === null) continue
      const next = new Map(a)
      const preserved = new Set(
        `${next.get('data-preserve-attr') ?? ''} ${el.getAttribute('data-preserve-attr') ?? ''}`.split(' ').filter(Boolean),
      )
      for (const { name } of [...el.attributes]) {
        if (!next.has(name) && !preserved.has(name)) el.removeAttribute(name)
      }
      for (const [name, value] of next) {
        if (preserved.has(name) && el.hasAttribute(name)) continue
        if (el.getAttribute(name) !== value) el.setAttribute(name, value)
      }
    }
  },
})

// ---------------------------------------------------------------------------
// Ref commands
// ---------------------------------------------------------------------------

watcher({
  name: 'datastar-eui-commands',
  apply(_ctx: unknown, args: { commands?: string; ack?: string }) {
    for (const command of JSON.parse(args.commands ?? '[]')) {
      const el = document.querySelector(`[data-eui-n="${command.n}"]`)
      if (el === null) continue
      switch (command.op) {
        case 'focus':
          htmlHost.focus(el, command.options ?? {})
          break
        case 'blur':
          htmlHost.blur(el)
          break
        case 'scrollIntoView':
          htmlHost.scrollIntoView(el, command.options ?? {})
          break
        case 'select':
          htmlHost.select(el, command.options)
          break
        case 'requestSubmit':
          htmlHost.requestSubmit(el)
          break
        case 'showPicker':
          htmlHost.showPicker(el)
          break
      }
    }
    if (args.ack !== undefined) answered(Number(args.ack))
  },
})
