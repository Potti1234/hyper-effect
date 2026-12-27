/* A server-side Effect UI host whose page lives in a browser.

   The renderer runs here, per session, and calls this host as it would call
   the browser's. The host keeps a small node tree and, after each change,
   serializes it to HTML that Datastar morphs into the page. What only a
   browser can do travels as data on the elements, read by the Datastar
   plugins in client.ts:

   - data-eui-n      the node's id, for events and commands
   - data-eui-on     the events the node has handlers for, with their options
   - data-eui-props  controlled properties (value, checked, open: "modal",
                     popoverOpen), applied through Effect UI's BrowserHost
   - data-eui-mount  mounts to run on the node: id, name, encoded args
   - data-eui-listen document/window listeners, on their own hidden element
                     next to the root

   A flush sends only what changed: every changed node is covered by the
   nearest element the browser can already find (one it was sent with
   `data-eui-n`, or the root), and each such element goes as its own patch
   with a selector.

   Ref commands (focus, scrollIntoView, select, requestSubmit) are queued and
   sent after the patch as a `datastar-eui-commands` event.

   The serializer follows effect/ui/html/internal/server.ts: void elements,
   text-only elements, escaping, controlled props as attributes, and the
   javascript:/vbscript: URL block. */
import { Effect, Schema, Stream } from 'effect'
import type { Renderer, View } from 'effect/ui'
import { Html, type HtmlSubscription } from 'effect/ui/html'

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

export interface SText {
  readonly kind: 'text'
  text: string
  parent: SElement | undefined
}

export interface SElement {
  readonly kind: 'element'
  readonly id: number
  readonly tag: string
  readonly attrs: Map<string, string>
  readonly props: Map<string, unknown>
  readonly children: Array<SNode>
  parent: SElement | undefined
  events:
    | {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each element's own Message type
        readonly handlers: Readonly<Record<string, View.Handler<unknown, any>>>
        readonly dispatch: Renderer.Dispatch
        readonly options: Readonly<Record<string, View.EventOptions>>
        /** Per key event with `preventDefault: true`: the keys whose handler
            produces a message, each with a bitmask of modifier combinations. */
        readonly keys: Readonly<Record<string, Readonly<Record<string, number>>>>
      }
    | undefined
  readonly mounts: Map<number, RemoteMount>
}

export type SNode = SText | SElement

interface RemoteMount {
  readonly id: number
  readonly name: string
  /** The args' field names: two kit mounts can share a name, not these. */
  readonly fields: string
  encodedArgs: unknown
  readonly send: (result: unknown) => Effect.Effect<void>
}

interface RemoteListener {
  readonly id: number
  readonly target: 'document' | 'window'
  readonly event: string
  readonly capture: boolean
  readonly custom: boolean
  readonly listener: (payload: unknown, preventDefault: () => void) => void
}

export type Command =
  | { readonly op: 'focus'; readonly n: number; readonly options: unknown }
  | { readonly op: 'blur'; readonly n: number }
  | { readonly op: 'scrollIntoView'; readonly n: number; readonly options: unknown }
  | { readonly op: 'select'; readonly n: number; readonly options: unknown }
  | { readonly op: 'requestSubmit'; readonly n: number }
  | { readonly op: 'showPicker'; readonly n: number }

/** What the page does with its address. Not tied to an element. */
export type PageCommand =
  | { readonly op: 'load'; readonly url: string }
  | { readonly op: 'pushUrl'; readonly url: string }
  | { readonly op: 'replaceUrl'; readonly url: string }

/** What the browser posts. */
export type Inbound =
  | { readonly n: number; readonly e: string; readonly p: unknown }
  | { readonly m: number; readonly r: unknown }
  | { readonly l: number; readonly p: unknown }

// ---------------------------------------------------------------------------
// The remote host
// ---------------------------------------------------------------------------

export interface Patch {
  /** A CSS selector for the element to morph; `undefined` matches by id. */
  readonly selector: string | undefined
  readonly html: string
}

/** An element's whole attribute list, applied as a morph would. */
export interface AttributePatch {
  readonly n: number
  readonly a: ReadonlyArray<readonly [string, string]>
}

export interface Flush {
  readonly patches: ReadonlyArray<Patch>
  readonly attributes: ReadonlyArray<AttributePatch>
  readonly commands: ReadonlyArray<Command>
  /** Commands for the page's address, run after `commands`. */
  readonly page: ReadonlyArray<PageCommand>
  /** The document title, when it changed. */
  readonly title: string | undefined
  /** The last browser batch this flush answers. */
  readonly ack: number
}

export interface RemoteHost {
  readonly host: Renderer.Host<SNode>
  readonly htmlHost: Html.Host['Service']
  readonly globalEvents: HtmlSubscription.GlobalEvents
  readonly container: SElement
  /** Applies one browser post: an event, a mount result or a listener event. */
  readonly receive: (inbound: Inbound) => void
  /** Marks browser batch `id` applied; the next flush tells the browser. */
  readonly ack: (id: number) => void
  /** Called after every change, coalesced to one call per microtask.
      Returns a function that stops the calls. */
  readonly onFlush: (f: (flush: Flush) => void) => () => void
  /** Queues a command for the page's address. */
  readonly pageCommand: (command: PageCommand) => void
  /** The document title the head folded last. */
  readonly title: () => string
  /** The last browser batch applied. */
  readonly acked: () => number
  /** The whole page: the listeners element and the container. */
  readonly render: () => string
  readonly stats: { flushes: number; patches: number; bytes: number; serializeMs: number }
}

/** A mount's args field names, sorted: tells apart mounts that share a name. */
export const fieldsOf = (schema: unknown): string =>
  Object.keys((schema as { fields?: object } | undefined)?.fields ?? {}).sort().join(',')

const CONTROLLED: ReadonlySet<string> = new Set(['value', 'checked', 'selected', 'open', 'popoverOpen'])

// ---------------------------------------------------------------------------
// Which keys a handler cancels
// ---------------------------------------------------------------------------

/* With `preventDefault: true` the browser cancels an event only when its
   handler produces a message, and the handler runs here, after the browser
   had to decide. Handlers are pure, so the host asks them up front: each
   key event handler is called with these keys under all 16 modifier
   combinations, and the browser gets the answers. `*` stands for any
   printable key. */
const PROBE_KEYS = [
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
  'Enter', ' ', 'Escape', 'Tab', 'Backspace', 'Delete', 'a',
]
const KEY_EVENTS: ReadonlySet<string> = new Set(['keydown', 'keyup'])
const codeOf = (key: string): string => (key === ' ' ? 'Space' : key.length === 1 ? `Key${key.toUpperCase()}` : key)

/* A handler from a headless part comes as a `Layered` (internal): one entry
   per layer that handles the event, each with its own handler and options.
   Only the layers set with `preventDefault: true` decide. */
interface Layer {
  readonly handler: unknown
  readonly options: View.EventOptions
}
const layersOf = (handler: unknown, options: View.EventOptions | undefined): ReadonlyArray<Layer> =>
  typeof handler === 'object' && handler !== null && '~fire' in handler && Array.isArray((handler as { layers?: unknown }).layers)
    ? (handler as unknown as { layers: ReadonlyArray<Layer> }).layers
    : [{ handler, options: options ?? {} }]

const produces = (layers: ReadonlyArray<Layer>, payload: unknown): boolean =>
  layers.some(
    ({ handler, options }) =>
      options.preventDefault === true &&
      (typeof handler === 'function' ? (handler as (p: unknown) => unknown)(payload) : handler) !== undefined,
  )

const probeKeys = (handler: unknown, options: View.EventOptions | undefined, editable: boolean): Record<string, number> => {
  const layers = layersOf(handler, options)
  const out: Record<string, number> = {}
  for (const key of PROBE_KEYS) {
    let mask = 0
    for (let m = 0; m < 16; m++) {
      const payload = {
        key,
        code: codeOf(key),
        shift: (m & 1) !== 0,
        ctrl: (m & 2) !== 0,
        alt: (m & 4) !== 0,
        meta: (m & 8) !== 0,
        composing: false,
        repeat: false,
        editable,
        selectionStart: null,
        selectionEnd: null,
      }
      try {
        if (produces(layers, payload)) mask |= 1 << m
      } catch {
        // A handler that needs more than a key payload: leave the key alone.
      }
    }
    if (mask !== 0) out[key === 'a' ? '*' : key] = mask
  }
  return out
}

const isEditable = (node: SElement): boolean =>
  node.tag === 'textarea' ||
  (node.tag === 'input' && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(node.attrs.get('type') ?? 'text')) ||
  (node.attrs.has('contenteditable') && node.attrs.get('contenteditable') !== 'false')

export const make = (containerId: string): RemoteHost => {
  let nextId = 1
  const elements = new Map<number, SElement>()
  const mounts = new Map<number, RemoteMount & { node: SElement }>()
  const listeners = new Map<number, RemoteListener>()
  let commands: Array<Command> = []
  /** The last browser batch applied, sent back with the next flush. */
  let acked = 0
  let ackSent = 0
  let scheduled = false
  const flushListeners = new Set<(flush: Flush) => void>()
  let pageCommands: Array<PageCommand> = []
  let title = ''
  let titleDirty = false
  const stats = { flushes: 0, patches: 0, bytes: 0, serializeMs: 0 }
  /** Elements whose children or text changed since the last flush. */
  const dirty = new Set<SElement>()
  /** Elements whose own attributes may have changed. */
  const dirtySelf = new Set<SElement>()
  let listenersDirty = false
  /** Elements the browser has with `data-eui-n`, as of the last patch. */
  const addressed = new Set<number>()
  /** Elements that changed once: they carry `data-eui-n` from then on, so
      their next change is a patch of their own. */
  const promoted = new Set<number>()
  /** The attribute list last sent for an element, to skip repeats. */
  const sentAttributes = new Map<number, string>()
  const visit = (node: SElement, needsId: boolean): boolean => {
    sentAttributes.delete(node.id)
    const hasId = needsId || promoted.has(node.id)
    if (hasId) addressed.add(node.id)
    else addressed.delete(node.id)
    return hasId
  }
  /** Elements made since the last flush: they go out whole inside their
      parent's patch, so their own changes until then are not changes. */
  const created = new Set<SElement>()
  const markChildren = (node: SElement | undefined): void => {
    if (node !== undefined && !created.has(node)) dirty.add(node)
  }
  const markSelf = (node: SElement): void => {
    if (!created.has(node)) dirtySelf.add(node)
  }

  const element = (tag: string): SElement => {
    const node: SElement = {
      kind: 'element',
      id: nextId++,
      tag,
      attrs: new Map(),
      props: new Map(),
      children: [],
      parent: undefined,
      events: undefined,
      mounts: new Map(),
    }
    elements.set(node.id, node)
    created.add(node)
    return node
  }

  const container = element('div')
  container.attrs.set('id', containerId)

  const forget = (node: SNode): void => {
    if (node.kind === 'text') return
    elements.delete(node.id)
    addressed.delete(node.id)
    promoted.delete(node.id)
    dirty.delete(node)
    dirtySelf.delete(node)
    for (const child of node.children) forget(child)
  }

  const detach = (node: SNode): void => {
    const parent = node.parent
    if (parent === undefined) return
    const index = parent.children.indexOf(node)
    if (index >= 0) parent.children.splice(index, 1)
    node.parent = undefined
    markChildren(parent)
  }

  const timed = <A>(f: () => A): A => {
    const startedAt = performance.now()
    const result = f()
    stats.serializeMs += performance.now() - startedAt
    return result
  }

  const listenersHtml = (): string =>
    `<div id="${containerId}-listeners" hidden data-eui-listen="${escapeAttribute(
      json([...listeners.values()].map(l => ({ i: l.id, t: l.target, e: l.event, c: l.capture, x: l.custom }))),
    )}"></div>`

  /** The whole page, as on first load or when a stream connects. */
  const render = (): string =>
    timed(() => {
      dirty.clear()
      dirtySelf.clear()
      listenersDirty = false
      addressed.clear()
      created.clear()
      return listenersHtml() + serializeNode(container, visit)
    })

  const attached = (node: SElement): boolean => {
    let at: SElement | undefined = node
    while (at !== undefined && at !== container) at = at.parent
    return at === container
  }

  /** The changed parts, each under the nearest element the browser can find:
      a morph for changed children, the attribute list for an element whose
      own attributes changed. */
  const changes = (): { patches: Array<Patch>; attributes: Array<AttributePatch> } =>
    timed(() => {
      const patches: Array<Patch> = []
      const attributes: Array<AttributePatch> = []
      if (listenersDirty) {
        listenersDirty = false
        patches.push({ selector: undefined, html: listenersHtml() })
      }
      const anchors = new Set<SElement>()
      // An element the browser can't find takes its parent's morph.
      for (const node of dirtySelf) {
        if (!addressed.has(node.id) && node.parent !== undefined) dirty.add(node.parent)
        if (!addressed.has(node.id)) promoted.add(node.id)
      }
      for (const node of dirty) {
        if (!attached(node)) continue
        let anchor = node
        if (!addressed.has(node.id)) promoted.add(node.id)
        while (anchor !== container && !addressed.has(anchor.id)) anchor = anchor.parent!
        anchors.add(anchor)
      }
      dirty.clear()
      const tops = [...anchors].filter(anchor => {
        for (let up = anchor.parent; up !== undefined; up = up.parent) if (anchors.has(up)) return false
        return true
      })
      // Selectors first: they name what the browser has now.
      const selectors = tops.map(anchor => (anchor === container ? `#${containerId}` : `[data-eui-n="${anchor.id}"]`))
      tops.forEach((anchor, i) => patches.push({ selector: selectors[i], html: serializeNode(anchor, visit) }))
      const covered = (node: SElement): boolean => {
        for (let up: SElement | undefined = node; up !== undefined; up = up.parent) if (anchors.has(up)) return true
        return false
      }
      for (const node of dirtySelf) {
        if (!addressed.has(node.id) || !attached(node) || (covered(node) && !ignoresMorph(node))) continue
        const previous = sentAttributes.get(node.id)
        const next = attributeMap(node, visit)
        const written = json([...next])
        if (written === previous) {
          sentAttributes.set(node.id, written)
          continue
        }
        sentAttributes.set(node.id, written)
        attributes.push({ n: node.id, a: [...next] })
      }
      dirtySelf.clear()
      created.clear()
      return { patches, attributes }
    })

  const flush = (): void => {
    scheduled = false
    const { patches, attributes } = changes()
    const queued = commands
    commands = []
    const page = pageCommands
    pageCommands = []
    const changedTitle = titleDirty ? title : undefined
    titleDirty = false
    if (patches.length === 0 && attributes.length === 0 && queued.length === 0 && page.length === 0 && changedTitle === undefined && acked === ackSent) return
    ackSent = acked
    stats.flushes++
    stats.patches += patches.length + attributes.length
    for (const patch of patches) stats.bytes += patch.html.length
    for (const each of attributes) stats.bytes += json(each).length
    const flushed: Flush = { patches, attributes, commands: queued, page, title: changedTitle, ack: acked }
    for (const listener of flushListeners) listener(flushed)
  }

  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(flush)
  }

  const host: Renderer.Host<SNode> = {
    createElement: tag => element(tag),
    createText: text => ({ kind: 'text', text, parent: undefined }),
    setText: (node, text) => {
      if (node.kind !== 'text' || node.text === text) return
      node.text = text
      markChildren(node.parent)
    },
    setAttr: (node, name, value) => {
      if (node.kind !== 'element' || node.attrs.get(name) === value) return
      if (value === undefined) node.attrs.delete(name)
      else node.attrs.set(name, value)
      markSelf(node)
    },
    setProp: (node, name, value) => {
      if (node.kind !== 'element' || (node.props.has(name) && node.props.get(name) === value)) return
      node.props.set(name, value)
      markSelf(node)
    },
    insertBefore: (parent, node, ref) => {
      if (parent.kind !== 'element') return
      detach(node)
      const index = ref === undefined ? -1 : parent.children.indexOf(ref)
      if (index < 0) parent.children.push(node)
      else parent.children.splice(index, 0, node)
      node.parent = parent
      markChildren(parent)
    },
    remove: node => {
      detach(node)
      forget(node)
    },
    parentOf: node => node.parent,
    nextOf: node => {
      const parent = node.parent
      if (parent === undefined) return undefined
      return parent.children[parent.children.indexOf(node) + 1]
    },
    setEvents: (node, handlers, dispatch, options) => {
      if (node.kind !== 'element') return
      if (Object.keys(handlers).length === 0) {
        if (node.events !== undefined) markSelf(node)
        node.events = undefined
        return
      }
      const keys: Record<string, Record<string, number>> = {}
      for (const event of Object.keys(handlers)) {
        if (KEY_EVENTS.has(event) && options[event]?.preventDefault === true) {
          keys[event] = probeKeys(handlers[event], options[event], isEditable(node))
        }
      }
      const before = node.events === undefined ? undefined : onAttribute(node.events)
      node.events = { handlers, dispatch, options, keys }
      // Handlers are new closures on every render; only their data matters.
      if (onAttribute(node.events) !== before) markSelf(node)
    },
    elements: [Html.name],
    controlled: CONTROLLED,
    // Each mount runs in the browser. This stand-in lives as long as the
    // mount: it publishes the mount on its node, follows its args and takes
    // it off the node when the renderer interrupts it.
    runsMounts: ((record: Renderer.HostMount<SNode>, send: (result: unknown) => Effect.Effect<void>, changes: Stream.Stream<unknown>) =>
      Effect.gen(function* () {
        const node = record.node
        if (node.kind !== 'element') return yield* Effect.never
        const issued = record.mount as unknown as { name: string; args: unknown; argsSchema: Schema.Top }
        const encode = Schema.encodeUnknownSync(issued.argsSchema as Schema.Codec<unknown, unknown>)
        const mount = { id: nextId++, name: issued.name, fields: fieldsOf(issued.argsSchema), encodedArgs: encode(issued.args), send, node }
        mounts.set(mount.id, mount)
        node.mounts.set(mount.id, mount)
        markSelf(node)
        schedule()
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            mounts.delete(mount.id)
            node.mounts.delete(mount.id)
            markSelf(node)
            schedule()
          }),
        )
        yield* Stream.runForEach(changes, args =>
          Effect.sync(() => {
            const encoded = encode(args)
            if (json(encoded) === json(mount.encodedArgs)) return
            mount.encodedArgs = encoded
            markSelf(node)
            schedule()
          }),
        )
        return yield* Effect.never
      }).pipe(Effect.scoped)) as Renderer.Host<SNode>['runsMounts'],
    commit: schedule,
    // The head the renderer folded: only the title is sent; the page's head
    // itself (stylesheets, scripts) belongs to the server.
    head: (head: { readonly title?: string | undefined }) => {
      const next = head.title ?? ''
      if (next === title) return
      title = next
      titleDirty = true
      schedule()
    },
  }

  const command = (element: unknown, make: (n: number) => Command): void => {
    const node = element as SNode
    if (node.kind !== 'element') return
    commands.push(make(node.id))
    schedule()
  }

  // The element operations of the ref Commands. The kit only uses the
  // fire-and-forget ones; `measure` has no browser to ask synchronously.
  const htmlHost: Html.Host['Service'] = {
    focus: (element, options) => command(element, n => ({ op: 'focus', n, options })),
    blur: element => command(element, n => ({ op: 'blur', n })),
    scrollIntoView: (element, options) => command(element, n => ({ op: 'scrollIntoView', n, options })),
    measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
    select: (element, options) => command(element, n => ({ op: 'select', n, options })),
    requestSubmit: element => {
      command(element, n => ({ op: 'requestSubmit', n }))
      return true
    },
    showPicker: element => {
      command(element, n => ({ op: 'showPicker', n }))
      return true
    },
  }

  const globalEvents: HtmlSubscription.GlobalEvents = {
    listen: (target, event, options, listener) => {
      const id = nextId++
      listeners.set(id, {
        id,
        target,
        event,
        capture: options.capture,
        custom: options.custom === true,
        listener,
      })
      listenersDirty = true
      schedule()
      return () => {
        listeners.delete(id)
        listenersDirty = true
        schedule()
      }
    },
  }

  const receive = (inbound: Inbound): void => {
    if ('n' in inbound) {
      const node = elements.get(inbound.n)
      const events = node?.events
      const handler = events?.handlers[inbound.e]
      if (events === undefined || handler === undefined) return
      events.dispatch(inbound.e, handler, inbound.p)
    } else if ('m' in inbound) {
      const mount = mounts.get(inbound.m)
      if (mount !== undefined) Effect.runFork(mount.send(inbound.r))
    } else {
      listeners.get(inbound.l)?.listener(inbound.p, () => {})
    }
  }

  return {
    host,
    htmlHost,
    globalEvents,
    container,
    receive,
    ack: id => {
      acked = Math.max(acked, id)
      schedule()
    },
    onFlush: f => {
      flushListeners.add(f)
      return () => {
        flushListeners.delete(f)
      }
    },
    pageCommand: command => {
      pageCommands.push(command)
      schedule()
    },
    title: () => title,
    acked: () => acked,
    render,
    stats,
  }
}

// ---------------------------------------------------------------------------
// Serializer
// ---------------------------------------------------------------------------

const VOID: ReadonlySet<string> = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
])
const TEXT_ONLY: ReadonlySet<string> = new Set([
  'textarea', 'title', 'script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript',
])
const ESCAPED_TEXT: ReadonlySet<string> = new Set(['textarea', 'title'])
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'data'])

const escapeText = (text: string): string =>
  /[&<>]/.test(text) ? text.replace(/[&<>]/g, c => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;')) : text

const escapeAttribute = (value: string): string =>
  /[&"<>]/.test(value)
    ? value.replace(/[&"<>]/g, c => (c === '&' ? '&amp;' : c === '"' ? '&quot;' : c === '<' ? '&lt;' : '&gt;'))
    : value

const blockedUrl = (value: string): boolean =>
  // eslint-disable-next-line no-control-regex
  /^(javascript|vbscript):/i.test(value.replace(/[\u0000- ]/g, ''))

const json = (value: unknown): string => JSON.stringify(value)

/** Props the browser applies through BrowserHost.setProp. JSON-safe only. */
const browserProps = (node: SElement): Record<string, unknown> | undefined => {
  let out: Record<string, unknown> | undefined
  for (const [name, value] of node.props) {
    if (typeof value === 'function' || typeof value === 'symbol') continue
    if (value !== undefined && typeof value === 'object' && !Array.isArray(value)) {
      try {
        JSON.stringify(value)
      } catch {
        continue
      }
    }
    ;(out ??= {})[name] = value
  }
  return out
}

/** The `data-eui-on` value: the events, their options, the probed keys. */
const onAttribute = (events: NonNullable<SElement['events']>): string => {
  const on: Record<string, View.EventOptions | {}> = {}
  for (const event of Object.keys(events.handlers)) {
    const keys = events.keys[event]
    on[event] = keys === undefined ? (events.options[event] ?? {}) : { ...events.options[event], k: keys }
  }
  return json(on)
}

/** Called per element as it is written: whether it carries `data-eui-n`. */
type Visit = (node: SElement, needsId: boolean) => boolean

/** Whether `node` or an ancestor has a mount: its DOM is shared with code
    running in the browser, which may set attributes and add children. */
const inMount = (node: SElement): boolean => {
  for (let at: SElement | undefined = node; at !== undefined; at = at.parent) if (at.mounts.size > 0) return true
  return false
}

/** An element inside a mount that the server leaves empty: the browser may
    fill it (MapLibre's canvas), so morphs of its ancestors skip it
    (`data-ignore-morph`). Its own attribute changes go as attribute lists. */
export const ignoresMorph = (node: SElement): boolean =>
  node.children.length === 0 && !VOID.has(node.tag) && !TEXT_ONLY.has(node.tag) && inMount(node)

const attributeMap = (node: SElement, visit: Visit): Map<string, string> => {
  const out = new Map<string, string>()
  for (const [name, value] of node.attrs) {
    if (URL_ATTRIBUTES.has(name.toLowerCase()) && blockedUrl(value)) continue
    out.set(name, value)
  }
  // Controlled props as the attributes that give the same first paint.
  for (const [name, value] of node.props) {
    if (name === 'value' && node.tag !== 'textarea' && node.tag !== 'select' && value !== undefined) {
      out.set('value', String(value))
    } else if ((name === 'checked' || name === 'selected' || name === 'open') && value === true) {
      out.set(name, '')
    }
  }
  const props = browserProps(node)
  // Elements inside a mount always carry their id: the client keeps the
  // attributes the browser set on them (see client `mergePatch`).
  // A declared region can receive a targeted patch on its first change,
  // before the usual promotion of previously changed elements.
  const needsId = node.events !== undefined || props !== undefined || node.attrs.has('data-hyper-region') || inMount(node)
  if (visit(node, needsId)) out.set('data-eui-n', String(node.id))
  if (ignoresMorph(node)) out.set('data-ignore-morph', '')
  if (node.events !== undefined) out.set('data-eui-on', onAttribute(node.events))
  if (props !== undefined) out.set('data-eui-props', json(props))
  const preserve: Array<string> = []
  if (node.mounts.size > 0) {
    out.set(
      'data-eui-mount',
      json([...node.mounts.values()].map(m => ({ i: m.id, name: m.name, f: m.fields, args: m.encodedArgs }))),
    )
    // Mounts such as TrackPosition write inline style in the browser.
    preserve.push('style')
  }
  // showModal()/show() add `open` in the browser; the morph must keep it.
  if (node.tag === 'dialog' || node.tag === 'details') preserve.push('open')
  // The props plugin owns controlled values: a morph must not write an
  // older echo over what the user is typing.
  for (const name of ['value', 'checked', 'selected']) if (node.props.has(name)) preserve.push(name)
  if (preserve.length > 0) out.set('data-preserve-attr', preserve.join(' '))
  return out
}

const attributesOf = (node: SElement, visit: Visit): string => {
  const out = attributeMap(node, visit)
  let written = ''
  for (const [name, value] of out) written += value === '' ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`
  return written
}

const textOf = (node: SNode): string =>
  node.kind === 'text' ? node.text : node.children.map(textOf).join('')

const serializeNode = (node: SNode, visit: Visit): string => {
  if (node.kind === 'text') return escapeText(node.text)
  const open = `<${node.tag}${attributesOf(node, visit)}>`
  if (VOID.has(node.tag)) return open
  let inner: string
  if (TEXT_ONLY.has(node.tag)) {
    const text = node.tag === 'textarea' && node.children.length === 0 ? String(node.props.get('value') ?? '') : textOf(node)
    inner = ESCAPED_TEXT.has(node.tag) ? escapeText(text) : text.replace(new RegExp(`</${node.tag}`, 'gi'), '')
  } else {
    inner = node.children.map(child => serializeNode(child, visit)).join('')
  }
  return `${open}${inner}</${node.tag}>`
}
