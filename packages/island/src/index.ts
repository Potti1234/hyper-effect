import { Effect, Option, Queue, Schema, type Scope, Stream } from 'effect'
import { Component, Mount } from 'effect/ui'
import { BrowserHost, type Html } from 'effect/ui/html'

/* Islands: Effect UI components that run in the browser inside a page the
   server renders, for the parts that need it: maps, canvases, charts with
   hover, drag and drop, anything with high-frequency input or browser-only
   APIs.

   An island is a Mount. The server renders an empty element with the
   island's props as the Mount's args; the browser loads the component (a
   dynamic import, so it is its own chunk), mounts it into a child of that
   element with `BrowserHost.mountEffect`, and passes new props to it with
   `setProps` whenever a render changes them. What the component emits goes
   to the page as the Mount's result, encoded as JSON, and the page decodes
   it with the island's Event Schema before it becomes a Message.

   Everything else (camera position, hover, animation) stays in the
   component's own Model and never touches the network.

   This module is shared: the server renders islands with `view`, the
   browser registers them by importing the module that `make`s them and
   passing it to `start` from `@hyper-effect/core/client`. */

/** What an island runs: an Effect UI component whose props are the island's
 *  Props and whose events are its Event. It needs no services. */
// The component's Model, Message and view types are its own.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type IslandComponent<Props, Event> = Parameters<typeof BrowserHost.mountEffect<string, Props, any, any, Event, never, any>>[0]

export interface Island<Name extends string, Props, Event> {
  readonly name: Name
  readonly Props: Schema.Codec<Props, unknown>
  readonly Event: Schema.Codec<Event, unknown>
  /** The Mount; `view` uses it. */
  readonly mount: Mount.Factory<{ readonly props: Props; readonly emits: boolean }, unknown>
}

/** Defines an island. `component` loads its component in the browser: a
 *  dynamic import (`() => import('./chart.client.ts').then(m => m.Chart)`)
 *  keeps it out of the server and of pages that don't show it. */
export const make = <const Name extends string, Props, Event>(
  name: Name,
  options: {
    readonly Props: Schema.Codec<Props, unknown>
    readonly Event: Schema.Codec<Event, unknown>
    readonly component: () => Promise<IslandComponent<Props, Event>>
  },
): Island<Name, Props, Event> => {
  const encodeEvent = Schema.encodeUnknownSync(Schema.toCodecJson(options.Event))
  const mount = Mount.makeStream(
    `island:${name}`,
    { args: { props: Schema.toCodecJson(options.Props), emits: Schema.Boolean } },
    // Any element: `view` renders a custom element or a div.
    (node: unknown, args, changes) =>
      Stream.callback<unknown>(queue =>
        Effect.gen(function* () {
          const component = yield* Effect.promise(options.component)
          // A child of its own: the server renders the element empty and
          // never patches inside it.
          const container = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const child = document.createElement('div')
              child.setAttribute('data-island-root', '')
              child.style.height = '100%'
              return (node as HTMLElement).appendChild(child)
            }),
            child => Effect.sync(() => child.remove()),
          )
          // The component needs no services (IslandComponent says so).
          const root = yield* (BrowserHost.mountEffect(component, args.props as Component.PropsInput<Props>, container, {
            head: false,
            key: (node as HTMLElement).id === '' ? name : (node as HTMLElement).id,
            onEmit: event => {
              if (args.emits) Queue.offerUnsafe(queue, encodeEvent(event))
            },
          }) as Effect.Effect<{ readonly setProps: (props: Props) => void }, never, Scope.Scope>)
          yield* changes.pipe(
            Stream.runForEach(next => Effect.sync(() => root.setProps(next.props))),
            Effect.forkScoped,
          )
        }),
      ),
  )
  return { name, Props: options.Props, Event: options.Event, mount }
}

export type ViewConfig<Props, Event, Msg> = Readonly<{
  /** Stable on the page: the island lives as long as its element. */
  id: string
  props: Props
  /** Turns the island's events into Messages (undefined drops one). They
   *  come from the browser: check them in update. Without it, the island
   *  sends nothing. */
  onEvent?: (event: Event) => Msg | undefined
  class?: string
}>

/** Renders an island's element; the browser mounts the component inside. */
export const view = <Msg, Name extends string, Props, Event>(
  h: Html.H<Msg>,
  island: Island<Name, Props, Event>,
  config: ViewConfig<Props, Event, Msg>,
) => {
  const decodeEvent = Schema.decodeUnknownOption(Schema.toCodecJson(island.Event))
  const onEvent = config.onEvent
  // An island named like a custom element (app-chart) renders as one, so
  // pages and tests can find it by its name.
  return h
    .el(island.name.includes('-') ? island.name : 'div')
    .key(config.id)
    .attrs({ id: config.id, 'data-island': island.name, class: config.class ?? 'block' })
    .onMount(
      Mount.map(island.mount({ props: config.props, emits: onEvent !== undefined }), raw =>
        Option.match(decodeEvent(raw), {
          onNone: () => Component.noop,
          onSome: event => onEvent?.(event) ?? Component.noop,
        }),
      ),
    )
}
