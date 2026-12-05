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
   and requestSubmit through BrowserHost.htmlHost after the patch, sets the
   title, runs page commands (load, pushUrl, replaceUrl) and acknowledges
   the last batch the session applied. `page.ts` handles navigation. */
// The server's Datastar bundle, resolved to its URL when the client is built.
// @ts-expect-error -- resolved by the client build, not by TypeScript
import { attribute, watcher } from 'hyper-effect:datastar'
import { Effect, Fiber, ManagedRuntime, PubSub, Scheduler, Schema, Stream } from 'effect'
import { BrowserHost, HtmlSubscription } from 'effect/ui/html'

import { installPage } from './page.ts'

/* eslint-disable @typescript-eslint/no-explicit-any -- mount definitions,
   handlers and payloads come from Effect UI's registry and the DOM untyped;
   each is checked where it is used. */

/* Mount definitions register themselves under their name when their module
   is evaluated (the effect patch). The app's client entry imports the kit
   modules and its own mounts, then calls `start`. */
const registry = (): Map<string, ReadonlyArray<any>> => {
  const found = (globalThis as any)[Symbol.for('effect/ui/Mount/registry')] as Map<string, ReadonlyArray<any>> | undefined
  if (found === undefined) throw new Error('hyper-effect: the mount registry is missing; is the effect patch applied?')
  return found
}

/** Datastar plugins, registered by `start`. */
const attributes: Array<object> = []
const watchers: Array<object> = []

const host = BrowserHost.makeHost(document)
const htmlHost = BrowserHost.htmlHost
const runtime = ManagedRuntime.make(BrowserHost.layer())
const CONTROL_ID = 'hyper-control'
/** The session the page shows: a soft navigation swaps it. */
const endpointNow = (): string | undefined =>
  document.getElementById(CONTROL_ID)?.getAttribute('data-hyper-endpoint') ?? undefined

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
;(window as any).__eui = { timings, debug }
/** The last 500 lines of what the client did, for tests and debugging. */
const trace = (line: string): void => {
  debug.push(line)
  if (debug.length > 500) debug.splice(0, debug.length - 500)
}

let batchSeq = 0
let batchEndpoint: string | undefined

/* Files cannot travel in JSON: a batch with files goes as multipart, the
   batch as `b` with each file replaced by {"$file": index}, the files as
   `f` parts in that order. */
const bodyOf = (batch: { i: number; b: Array<Outbound> }): { body: BodyInit; type: string | undefined } => {
  const files: Array<File> = []
  const json = JSON.stringify(batch, (_key, value) => {
    if (value instanceof File) {
      files.push(value)
      return { $file: files.length - 1 }
    }
    return value
  })
  if (files.length === 0) return { body: json, type: 'application/json' }
  const form = new FormData()
  form.set('b', json)
  for (const file of files) form.append('f', file, file.name)
  return { body: form, type: undefined }
}

// A worker can lose its connection after applying a batch. Keep the same
// batch number and finish this request before sending any later batch.
const eventRetryDelays = [150, 300, 600, 1200, 2400, 4800]
const postBatch = async (endpoint: string, request: RequestInit): Promise<Response | undefined> => {
  for (let attempt = 0; endpointNow() === endpoint; attempt++) {
    let response: Response | undefined
    try {
      response = await fetch(endpoint, request)
    } catch (error) {
      if (attempt === eventRetryDelays.length) throw error
    }
    const delay = eventRetryDelays[attempt]
    if (response !== undefined && (delay === undefined || ![502, 503, 504].includes(response.status))) return response
    await response?.body?.cancel().catch(() => undefined)
    await new Promise(resolve => setTimeout(resolve, delay))
  }
}

const send = async (): Promise<void> => {
  if (sending || queue.length === 0) return
  const endpoint = endpointNow()
  if (endpoint === undefined) return
  if (endpoint !== batchEndpoint) {
    // Another session (a soft navigation): its batches start at 1.
    batchEndpoint = endpoint
    batchSeq = 0
    acked = 0
    keyBatch = 0
    awaitingAck.clear()
    pendingInputs.clear()
  }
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
  pending(true)
  let applied = false
  try {
    const { body, type } = bodyOf({ i: id, b: batch })
    const response = await postBatch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Datastar-Request': 'true', ...(type === undefined ? {} : { 'Content-Type': type }) },
      body,
    })
    if (response === undefined || endpointNow() !== endpoint) return
    // 410: the session is gone (and has no snapshot); 200: the server sends
    // the page elsewhere (signed out). A reload shows what is right now.
    applied = response.status === 204
    if (response.status === 410) location.reload()
    else if (response.status === 200) {
      const answer = (await response.json().catch(() => ({}))) as { load?: unknown }
      if (typeof answer.load === 'string') location.assign(answer.load)
      else location.reload()
    } else if (!response.ok) console.warn(`hyper-effect: event refused (${response.status})`)
  } catch {
    console.warn('hyper-effect: event failed')
  } finally {
    pending(false)
    timings.push(performance.now() - startedAt)
    sending = false
    // Typed values stay the browser's until the stream acknowledges the
    // batch: the acknowledgement comes after the batch's patches, while the
    // POST's answer can come before them.
    if (applied && id > acked) awaitingAck.set(id, inputs)
    else release(inputs)
    void send()
  }
}

/** Inputs of batches the session applied, until the stream acknowledges
    them. */
const awaitingAck = new Map<number, ReadonlyArray<Element>>()

const release = (inputs: ReadonlyArray<Element>): void => {
  for (const element of inputs) {
    const left = (pendingInputs.get(element) ?? 1) - 1
    if (left > 0) pendingInputs.set(element, left)
    else {
      pendingInputs.delete(element)
      // The server has seen every edit: its value is authoritative again.
      applyProps(element as HTMLElement)
    }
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

/* A thin progress bar while a post is in flight (styled by the page, shown
   only after 150 ms). */
let inFlight = 0
const pending = (started: boolean): void => {
  inFlight = Math.max(0, inFlight + (started ? 1 : -1))
  document.documentElement.toggleAttribute('data-hyper-pending', inFlight > 0)
}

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

// A value set by script with only a `change` event (some password managers
// and older autofill) never fires `input`, and kit fields listen to `input`.
// Send an `input` first when a `change` brings a value no `input` reported.
const reported = new WeakMap<EventTarget, string>()
const textual = (target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && !['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image'].includes(target.type))
window.addEventListener('input', event => {
  if (textual(event.target)) reported.set(event.target, event.target.value)
}, { capture: true })
window.addEventListener('change', event => {
  const target = event.target
  if (textual(target) && reported.get(target) !== target.value) {
    reported.set(target, target.value)
    target.dispatchEvent(new Event('input', { bubbles: true }))
  }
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
  for (const [batch, inputs] of awaitingAck) {
    if (batch > acked) continue
    awaitingAck.delete(batch)
    release(inputs)
  }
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

attributes.push({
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
  scheduleCommit()
}

/* One commit for every element a morph touched: the host opens the dialogs
   and popovers of one commit in document order, so a menu's popup stays
   above its backdrop. Datastar applies the elements in its own order, and a
   commit per element would stack them in that order instead. */
let commitScheduled = false
function scheduleCommit(): void {
  if (commitScheduled) return
  commitScheduled = true
  queueMicrotask(() => {
    commitScheduled = false
    host.commit?.()
  })
}

attributes.push({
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
  const named = registry().get(name) ?? []
  const matching = named.filter(d => Object.keys(d.args?.fields ?? {}).sort().join(',') === fields)
  if (matching.length > 1) console.warn(`eui: ${matching.length} mounts are named ${name} with args (${fields}); using the first`)
  return matching[0]
}

/* Mount fibers resume on microtasks, not on the default macrotask. A mount
   that answers an event (the list's J/K selection) then posts before the
   browser dispatches the next event, so the server sees the two in the order
   the user made them. */
const mountScheduler = new Scheduler.MixedScheduler('async', task => {
  let cancelled = false
  queueMicrotask(() => {
    if (!cancelled) task()
  })
  return () => {
    cancelled = true
  }
})

const startMount = (el: HTMLElement, id: number, name: string, fields: string, encoded: unknown): Running | undefined => {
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
    { scheduler: mountScheduler },
  )
  return { fiber, changes, args: JSON.stringify(encoded) }
}

attributes.push({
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
        const started = startMount(el, spec.i, spec.name, spec.f, spec.args)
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

attributes.push({
  name: 'eui-listen',
  requirement: { key: 'denied', value: 'must' },
  apply({ value }: { value: string }) {
    const specs = JSON.parse(value) as ReadonlyArray<{ i: number; t: 'document' | 'window'; e: string; c: boolean; x: boolean }>
    const keep = new Set(specs.map(s => s.i))
    for (const [id, off] of listening) {
      if (!keep.has(id)) {
        off()
        listening.delete(id)
      }
    }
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

/* The browser owns every attribute the server never set. Code running in
   the browser (kit mounts, MapLibre) sets attributes of its own: inline
   positions, `hidden`, `data-map-state`. A morph would remove them, as they
   are not in the server's markup, so before a patch reaches Datastar's
   morph, each addressed element lists the attributes the browser added in
   `data-preserve-attr`. The client remembers which attribute names the
   server last sent for each element to tell them apart. Elements the
   server cannot address are morphed as sent. */
const serverAttributes = new Map<number, ReadonlySet<string>>()

const namesOf = (el: Element): Set<string> => new Set([...el.attributes].map(attribute => attribute.name))

const record = (el: Element): void => {
  const n = Number(el.getAttribute('data-eui-n'))
  if (n > 0) {
    serverAttributes.set(n, namesOf(el))
    serverStyles.set(n, el.getAttribute('style') ?? '')
  }
}

/* An element with a mount keeps its `style` through morphs: mounts such as
   TrackPosition write inline positions. Its server-side declarations still
   change (a menu's positioner drops `pointer-events:none` once started), so
   those are merged one by one: a declaration the server changed is set, one
   it dropped is removed, and the rest of the live style stays as the
   browser left it. */
const serverStyles = new Map<number, string>()
const styleProbe = document.createElement('div')

const declarations = (style: string): Map<string, readonly [string, string]> => {
  styleProbe.setAttribute('style', style)
  const out = new Map<string, readonly [string, string]>()
  for (let i = 0; i < styleProbe.style.length; i++) {
    const name = styleProbe.style.item(i)
    out.set(name, [styleProbe.style.getPropertyValue(name), styleProbe.style.getPropertyPriority(name)])
  }
  return out
}

const mergeStyle = (n: number, live: Element, next: string): void => {
  const sent = serverStyles.get(n) ?? ''
  if (sent === next || !(live instanceof HTMLElement || live instanceof SVGElement)) return
  const before = declarations(sent)
  const after = declarations(next)
  for (const name of before.keys()) if (!after.has(name)) live.style.removeProperty(name)
  for (const [name, [value, priority]] of after) {
    const old = before.get(name)
    if (old === undefined || old[0] !== value || old[1] !== priority) live.style.setProperty(name, value, priority)
  }
}

const preservesStyle = (...lists: ReadonlyArray<string | null | undefined>): boolean =>
  lists.some(list => (list ?? '').split(' ').includes('style'))

/** Attributes of the live element the server never sent. */
const browserOwned = (n: number, live: Element, next: ReadonlySet<string>): Array<string> => {
  const known = serverAttributes.get(n)
  if (known === undefined) return []
  return [...live.attributes].map(attribute => attribute.name).filter(name => !known.has(name) && !next.has(name))
}

const mergePatch = (html: string): string => {
  const template = document.createElement('template')
  template.innerHTML = html
  for (const el of template.content.querySelectorAll('[data-eui-n]')) {
    const n = Number(el.getAttribute('data-eui-n'))
    const next = namesOf(el)
    const live = document.querySelector(`[data-eui-n="${n}"]`)
    if (live !== null) {
      const owned = browserOwned(n, live, next)
      if (owned.length > 0) {
        const preserved = el.getAttribute('data-preserve-attr')
        el.setAttribute('data-preserve-attr', [preserved, ...owned].filter(Boolean).join(' '))
      }
      if (preservesStyle(el.getAttribute('data-preserve-attr'), live.getAttribute('data-preserve-attr'))) {
        mergeStyle(n, live, el.getAttribute('style') ?? '')
      }
    }
    serverAttributes.set(n, next)
    serverStyles.set(n, el.getAttribute('style') ?? '')
  }
  if (serverAttributes.size > 20_000) {
    for (const n of serverAttributes.keys()) {
      if (document.querySelector(`[data-eui-n="${n}"]`) === null) {
        serverAttributes.delete(n)
        serverStyles.delete(n)
      }
    }
  }
  return template.innerHTML
}

/* Patches come as `datastar-eui-patch` and go on to Datastar's own
   `datastar-patch-elements` once merged. */
watchers.push({
  name: 'datastar-eui-patch',
  apply(_ctx: unknown, args: { selector?: string; elements?: string }) {
    const elements = mergePatch(args.elements ?? '')
    document.dispatchEvent(
      new CustomEvent('datastar-fetch', {
        detail: {
          type: 'datastar-patch-elements',
          argsRaw: args.selector === undefined ? { elements } : { selector: args.selector, mode: 'outer', elements },
        },
      }),
    )
  },
})

/* An element whose own attributes changed comes as its attribute list, not
   as a morph of its subtree, applied as the morph would: attributes the
   server sent before and no longer does go, the rest are set, and the ones
   named in `data-preserve-attr` or set by the browser stay. Datastar sees
   the changes to its own attributes and re-applies their plugins. */
watchers.push({
  name: 'datastar-eui-attrs',
  apply(_ctx: unknown, args: { attrs?: string }) {
    for (const { n, a } of JSON.parse(args.attrs ?? '[]') as ReadonlyArray<{ n: number; a: ReadonlyArray<[string, string]> }>) {
      const el = document.querySelector(`[data-eui-n="${n}"]`)
      if (el === null) continue
      const next = new Map(a)
      const owned = new Set(browserOwned(n, el, new Set(next.keys())))
      const preserved = new Set(
        `${next.get('data-preserve-attr') ?? ''} ${el.getAttribute('data-preserve-attr') ?? ''}`.split(' ').filter(Boolean),
      )
      if (preserved.has('style')) mergeStyle(n, el, next.get('style') ?? '')
      for (const { name } of [...el.attributes]) {
        if (!next.has(name) && !preserved.has(name) && !owned.has(name)) el.removeAttribute(name)
      }
      for (const [name, value] of next) {
        if (preserved.has(name) && el.hasAttribute(name)) continue
        if (el.getAttribute(name) !== value) el.setAttribute(name, value)
      }
      serverAttributes.set(n, new Set(next.keys()))
      serverStyles.set(n, next.get('style') ?? '')
    }
  },
})

// ---------------------------------------------------------------------------
// Ref commands
// ---------------------------------------------------------------------------

watchers.push({
  name: 'datastar-eui-commands',
  apply(_ctx: unknown, args: { commands?: string; ack?: string; title?: string; page?: string }) {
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
    if (args.title !== undefined) document.title = JSON.parse(args.title)
    if (args.page !== undefined) page.run(JSON.parse(args.page))
    if (args.ack !== undefined) answered(Number(args.ack))
  },
})

const page = installPage(CONTROL_ID)

// The server's stylesheets changed (StylesheetChanges).
watchers.push({
  name: 'datastar-hyper-styles',
  apply(_ctx: unknown, args: { hrefs?: string }) {
    if (args.hrefs !== undefined) page.setStyles(JSON.parse(args.hrefs))
  },
})

let started = false

/** Starts the client. Pass the modules whose mounts the pages use (kit
    components, the app's own): evaluating them registers their mount
    definitions, and passing them keeps the bundler from dropping them as
    unused (effect is marked free of side effects). */
export const start = (...modules: ReadonlyArray<object>): void => {
  if (modules.some(module => Object.keys(module).length === 0)) console.warn('hyper-effect: start() got an empty module')
  if (started) return
  started = true
  // What the server rendered, before any mount changes it.
  for (const el of document.querySelectorAll('[data-eui-n]')) record(el)
  for (const plugin of attributes) attribute(plugin)
  for (const plugin of watchers) watcher(plugin)
  page.connect()
}
