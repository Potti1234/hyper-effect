import { Cause, Effect, Exit, Schema, type Scope } from 'effect'
import { BrowserHost } from 'effect/ui/html'

import { type FromFrame, type IslandSpec, toFrame } from './contract.ts'

/* Inside the frame: mounts an extension's island, an Effect UI component,
   when the page sends its first props, gives it new props with `setProps`,
   sends its events and its height to the page, and reports a failure. The
   island module calls `runIsland` at its top level:

     runIsland(Heatmap, HeatmapComponent)

   where `HeatmapComponent` is an `Html.component(...)` whose props are the
   contract's Props and whose events (what it emits) are its Event. It
   needs no services.

   The frame is sandboxed (an opaque origin: no cookies, no storage, no
   access to the page) and its content security policy allows no network,
   so the page is the island's only way out, through its events. */

/** What an island runs: an Effect UI component whose props are the
 *  island's Props and whose events are its Event. It needs no services. */
// The component's Model, Message and view types are its own.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type IslandComponent<Props, Event> = Parameters<typeof BrowserHost.mountEffect<string, Props, any, any, Event, never, any>>[0]

export const runIsland = <Props, Event>(spec: IslandSpec<Props, Event>, component: IslandComponent<Props, Event>): void => {
  const decodeProps = Schema.decodeUnknownSync(Schema.toCodecJson(spec.Props))
  const encodeEvent = Schema.encodeUnknownSync(Schema.toCodecJson(spec.Event))
  const send = (message: FromFrame) => window.parent.postMessage(message, '*')
  let failed = false
  const fail = (error: unknown) => {
    if (failed) return
    failed = true
    const text = Cause.isCause(error) ? Cause.pretty(error) : error instanceof Error ? error.message : String(error)
    send({ type: 'error', message: text.slice(0, 1000) })
  }
  window.addEventListener('error', event => fail(event.error ?? event.message))
  window.addEventListener('unhandledrejection', event => fail(event.reason))

  let started = false
  let setProps: ((props: Props) => void) | undefined
  /** Props that came while the component was mounting. */
  let pending: { readonly props: Props } | undefined
  const start = (props: Props) => {
    const container = document.getElementById('island') ?? document.body.appendChild(document.createElement('div'))
    const fiber = Effect.runFork(
      Effect.scoped(
        Effect.gen(function* () {
          // The component needs no services (IslandComponent says so).
          const root = yield* (BrowserHost.mountEffect(component, props as never, container, {
            head: false,
            key: spec.name,
            onEmit: event => {
              try {
                send({ type: 'event', detail: encodeEvent(event) })
              } catch (error) {
                fail(error)
              }
            },
            // The root failed (its init, update or view): the page shows
            // its own note instead of the frame.
            fallback: (failure, h) => {
              queueMicrotask(() => fail(failure.cause))
              return h.div()
            },
          }) as Effect.Effect<{ readonly setProps: (props: Props) => void }, never, Scope.Scope>)
          setProps = next => root.setProps(next)
          if (pending !== undefined) root.setProps(pending.props)
          pending = undefined
          return yield* Effect.never
        }),
      ),
    )
    fiber.addObserver(exit => {
      if (Exit.isFailure(exit)) fail(exit.cause)
    })
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent) return
    const message = toFrame(event.data)
    if (message === null) return
    if (message.type === 'theme') {
      document.documentElement.classList.toggle('dark', message.dark)
      return
    }
    try {
      const props = decodeProps(message.props)
      if (!started) {
        started = true
        start(props)
      } else if (setProps === undefined) pending = { props }
      else setProps(props)
    } catch (error) {
      fail(error)
    }
  })

  // The page sizes the frame to its content.
  let last = 0
  new ResizeObserver(() => {
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height)
    if (height !== last) {
      last = height
      send({ type: 'height', height })
    }
  }).observe(document.documentElement)
  send({ type: 'ready' })
}
