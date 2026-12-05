/* A page session: one Effect UI root rendered on the remote host, with the
   browser's posts applied in order and the session's state ready to
   snapshot and restore.

   This is what replaces packages/core's Foldkit session. The HTTP side
   (page, stream and event routes, limits, snapshot storage) stays with the
   server; it talks to a session through this interface. */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { Effect, Exit, Schema, Scope } from 'effect'
import { type Component, MessageLog, Renderer } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import * as RemoteHost from './remote-host.ts'

// ---------------------------------------------------------------------------
// Restore: Effect UI's internal hydration state, without DOM adoption
// ---------------------------------------------------------------------------

/* `hydrating(state)` makes a mount start every instance from its entry in
   `state` instead of `init`. The remote host has no `hydration`, so nothing
   is adopted: the host builds fresh nodes from the restored Models.
   Upstream ask: a public restore. effect's exports map hides internals, so
   the file is resolved next to `effect/ui`. */
const hydrateRun: { hydrating: (state: Renderer.State) => unknown } = await import(
  pathToFileURL(join(dirname(createRequire(import.meta.url).resolve('effect/ui')), 'internal', 'hydrateRun.js')).href
)

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Every instance's Model, JSON-encoded, by instance path. */
export type State = Readonly<Record<string, unknown>>

/** What a session needs to start: fresh, or from a snapshot. */
export interface Start<Props> {
  readonly props: Props
  /** A snapshot's state: every instance starts from its saved Model. */
  readonly state?: State | undefined
  /** The next batch number to expect; a restored session continues from
      its snapshot's, so a retried batch is not applied twice. */
  readonly position?: number | undefined
  /** The root's events. Called after the update that emitted them. */
  readonly onEvent?: ((event: unknown) => void) | undefined
}

/** A batch the browser posts: `i` numbers it, `b` holds its messages. */
export interface Batch {
  readonly i: number
  readonly b: ReadonlyArray<RemoteHost.Inbound>
}

export interface Session<Props> {
  readonly id: string
  /** The whole page body, for the page GET and a stream that connects. */
  readonly html: () => string
  /** Called with what changed, after every render. One listener. */
  readonly onFlush: (listener: (flush: RemoteHost.Flush) => void) => void
  /** Applies a batch: in order, one message per render, a repeat dropped.
      Completes once applied (or dropped). */
  readonly receive: (batch: Batch) => Effect.Effect<void>
  /** Called after any instance's Model changed, in the update loop. */
  readonly onUpdate: (listener: () => void) => void
  /** Every live instance's Model, encoded, and the next batch expected. */
  readonly snapshot: () => { readonly state: State; readonly position: number }
  readonly setProps: (props: Props) => void
  /** Sizes for metrics. */
  readonly retained: () => { readonly instances: number }
  readonly close: Effect.Effect<void>
}

// ---------------------------------------------------------------------------
// Snapshot log
// ---------------------------------------------------------------------------

interface Live {
  readonly codec: Schema.Codec<unknown, unknown>
  readonly instance: number
  model: unknown
}

/** A MessageLog sink that keeps the latest Model of each live instance. */
const snapshotLog = (onChange: () => void) => {
  const live = new Map<string, Live>()
  const log: MessageLog.MessageLog = {
    enabled: true,
    record: entry => {
      const e = entry as {
        readonly _tag: string
        readonly path: string
        readonly instance: number
        readonly model?: unknown
        readonly component?: { readonly model: Schema.Top }
      }
      if ((e._tag === 'Mounted' || e._tag === 'Update') && e.component !== undefined) {
        live.set(e.path, {
          codec: Schema.toCodecJson(e.component.model as Schema.Codec<unknown, unknown>),
          instance: e.instance,
          model: e.model,
        })
        onChange()
      } else if (e._tag === 'Unmounted' && live.get(e.path)?.instance === e.instance) {
        live.delete(e.path)
        onChange()
      }
    },
  }
  const state = (): State => {
    const out: Record<string, unknown> = {}
    for (const [path, { codec, model }] of live) out[path] = Schema.encodeUnknownSync(codec)(model)
    return out
  }
  return { log, state, live }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

/** After the microtasks and the renderer's scheduled work. */
const settled = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

const CONTAINER_ID = 'hyper-root'

/** Mounts `component` for one page. The returned session owns its scope:
    `close` ends it. Services the component needs come from `R`. */
export const make = <Props, R>(
  component: Component.Any & { readonly name: string },
  id: string,
  start: Start<Props>,
): Effect.Effect<Session<Props>, never, R> =>
  Effect.gen(function* () {
    const remote = RemoteHost.make(CONTAINER_ID)
    const scope = Scope.makeUnsafe()
    let updateListener: (() => void) | undefined
    const snapshots = snapshotLog(() => updateListener?.())
    const options: Record<string, unknown> = { head: false }
    const onEvent = start.onEvent
    // Root events can arrive inside an update; hand them over after it.
    if (onEvent !== undefined) options['onEmit'] = (event: unknown) => queueMicrotask(() => onEvent(event))
    if (start.state !== undefined) options['hydrate'] = hydrateRun.hydrating(start.state as Renderer.State)
    const context = yield* Effect.context<R>()
    const root = yield* (Renderer.mount(component as never, start.props as never, remote.container, options as never) as Effect.Effect<
      Renderer.Root<unknown, unknown, Props>,
      never,
      Renderer.Renderer | Html.Host | Scope.Scope
    >).pipe(
      Effect.provide(Renderer.layer(remote.host)),
      Effect.provideService(Html.Host, remote.htmlHost),
      Effect.provideService(HtmlSubscription.GlobalEvents, remote.globalEvents),
      Effect.provideService(MessageLog.MessageLog, snapshots.log),
      Effect.provideService(Scope.Scope, scope),
      Effect.provide(context),
    )

    let position = start.position ?? 1
    // Batches are applied one at a time, in the order they arrive.
    let queue: Promise<void> = Promise.resolve()
    const apply = async (batch: Batch): Promise<void> => {
      if (batch.i < position) {
        // A retry of a batch already applied: answer it again.
        remote.ack(batch.i)
        return
      }
      position = batch.i + 1
      for (const message of batch.b) {
        remote.receive(message)
        await settled()
      }
      remote.ack(batch.i)
    }

    return {
      id,
      html: remote.render,
      onFlush: remote.onFlush,
      receive: batch =>
        Effect.promise(() => {
          queue = queue.then(() => apply(batch))
          return queue
        }),
      onUpdate: listener => {
        updateListener = listener
      },
      snapshot: () => ({ state: snapshots.state(), position }),
      setProps: props => root.setProps(props),
      retained: () => ({ instances: snapshots.live.size }),
      close: Scope.close(scope, Exit.void),
    }
  })
