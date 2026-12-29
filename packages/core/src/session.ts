/* A page session: one Effect UI root rendered on the remote host, with the
   browser's posts applied in order and its state ready to snapshot and
   restore.

   The HTTP side (page, stream and event routes, limits, snapshot storage)
   stays with the server; it talks to a session through this interface. */
import { type Context, Effect, Exit, Queue, Schema, Scope, Stream, SubscriptionRef } from 'effect'
import { type Component, MessageLog, Renderer } from 'effect/ui'
import { Html, HtmlServer, HtmlSubscription } from 'effect/ui/html'

import { Navigation, navigationCommands, PageContext, type PageRequest, type PageServices } from './page.ts'
import * as Payloads from './payloads.ts'
import * as RemoteHost from './remote-host.ts'

export const ROOT_ID = 'hyper-root'
export const TITLE_ID = 'hyper-title'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Every instance's Model, JSON-encoded, by instance path. */
export type State = Readonly<Record<string, unknown>>

/** What a session needs to start: fresh, or from a snapshot. */
export interface Start<Props> {
  readonly sessionLog?: Effect.Effect<MessageLog.MessageLog, never, Scope.Scope> | undefined
  readonly props: Props
  readonly request: PageRequest
  /** A snapshot's state: every instance starts from its saved Model. */
  readonly state?: State | undefined
  /** The next batch number to expect; a restored session continues from
      its snapshot's, so a retried batch is not applied twice. */
  readonly position?: number | undefined
  /** The root's events. Called after the update that emitted them. */
  readonly onEvent?: ((event: unknown, context: PageContext['Service']) => Effect.Effect<void, never, never>) | undefined
}

/** A batch the browser posts: `i` numbers it, `b` holds its messages. */
export interface Batch {
  readonly i: number
  readonly b: ReadonlyArray<RemoteHost.Inbound>
}

export interface Session<Props> {
  readonly documentLanguage?: string
  readonly id: string
  /** The whole root (listeners and container), for the page GET and a
      stream that connects. */
  readonly html: () => string
  readonly title: () => string
  /** Called with what changed after every render, until the returned
      function is called. */
  readonly onFlush: (listener: (flush: RemoteHost.Flush) => void) => () => void
  /** Applies a batch: in order, one message per render, a repeat dropped.
      Completes once applied (or dropped). */
  readonly receive: (batch: Batch) => Effect.Effect<void>
  /** The last batch applied. */
  readonly acked: () => number
  /** Called after any instance's Model changed, in the update loop. */
  readonly onUpdate: (listener: () => void) => void
  /** Every live instance's Model, encoded, and the next batch expected. */
  readonly snapshot: () => { readonly state: State; readonly position: number }
  /** New props for the root, as after a navigation within the session. */
  readonly setProps: (props: Props, request: PageRequest) => void
  readonly request: () => PageRequest
  readonly setConnected: (isConnected: boolean) => Effect.Effect<void>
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
  const codecs = new WeakMap<object, Schema.Codec<unknown, unknown>>()
  const codecOf = (model: Schema.Top): Schema.Codec<unknown, unknown> => {
    let codec = codecs.get(model)
    if (codec === undefined) {
      codec = Schema.toCodecJson(model as Schema.Codec<unknown, unknown>)
      codecs.set(model, codec)
    }
    return codec
  }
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
        live.set(e.path, { codec: codecOf(e.component.model), instance: e.instance, model: e.model })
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

// The snapshot sink remains authoritative. Never let a failing diagnostic
// observer break an update or interfere with restoring a session.
const observe = (snapshots: MessageLog.MessageLog, observer: MessageLog.MessageLog): MessageLog.MessageLog => {
  if (!observer.enabled) return snapshots
  let active = true
  return {
    enabled: true,
    record(entry) {
      snapshots.record(entry)
      if (!active) return
      try {
        observer.record(entry)
      } catch {
        active = false
      }
    },
  }
}

/** After the microtasks and the renderer's scheduled work. */
const settled = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

/** Mounts `component` for one page. The returned session owns its scope:
    `close` ends it. Services the component needs come from `R`. */
export const make = <Props, R>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any page's component
  component: Component.Members<string, Props, any, any, any, R, any, any>,
  id: string,
  start: Start<Props>,
): Effect.Effect<Session<Props>, never, PageServices<R>> =>
  Effect.gen(function* () {
    const remote = RemoteHost.make(ROOT_ID)
    const scope = Scope.makeUnsafe()
    let updateListener: (() => void) | undefined
    const snapshots = snapshotLog(() => updateListener?.())
    const log = start.sessionLog === undefined
      ? snapshots.log
      : observe(snapshots.log, yield* start.sessionLog.pipe(
          Scope.provide(scope),
          Effect.catchDefect(() => Effect.succeed(MessageLog.noop)),
        ))
    let request = start.request
    const connected = yield* SubscriptionRef.make(false)
    let isConnected = false
    const context: PageContext['Service'] = {
      sessionId: id,
      request: () => request,
      isConnected: () => isConnected,
      connected: SubscriptionRef.changes(connected),
    }
    const navigation: Navigation['Service'] = {
      load: url => Effect.sync(() => remote.pageCommand({ op: 'load', url })),
      pushUrl: url => Effect.sync(() => remote.pageCommand({ op: 'pushUrl', url })),
      replaceUrl: url => Effect.sync(() => remote.pageCommand({ op: 'replaceUrl', url })),
    }
    // PageContext and Navigation come from the session itself, below.
    const services = (yield* Effect.context<PageServices<R>>()) as Context.Context<R>
    const options: Record<string, unknown> = {}
    const onEvent = start.onEvent
    // Root events can arrive inside an update; hand them over after it.
    if (onEvent !== undefined) {
      options['onEmit'] = (event: unknown) =>
        queueMicrotask(() => {
          Effect.runFork(onEvent(event, context).pipe(Effect.catchCause(cause => Effect.logError('Page event failed', cause))))
        })
    }
    const render = start.state === undefined
      ? Renderer.mount(component, start.props as never, remote.container, options)
      : Renderer.hydrate(component, {
          ...options,
          props: start.props as never,
          container: remote.container,
          state: start.state,
        })
    const root = yield* (render as Effect.Effect<
      Renderer.Root<unknown, unknown, Props>,
      never,
      Renderer.Renderer | Html.Host | Scope.Scope
    >).pipe(
      Effect.provide(Renderer.layer(remote.host)),
      Effect.provideService(Html.Host, remote.htmlHost),
      Effect.provideService(HtmlSubscription.GlobalEvents, remote.globalEvents),
      Effect.provideService(MessageLog.MessageLog, log),
      Effect.provideService(PageContext, context),
      Effect.provideService(Navigation, navigation),
      Effect.provide(navigationCommands(navigation)),
      Effect.provideService(Scope.Scope, scope),
      Effect.provide(services),
      Effect.onExit(exit => Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void),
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
        if (!Payloads.valid(message)) continue
        remote.receive(message)
        await settled()
      }
      remote.ack(batch.i)
    }

    return {
      id,
      html: remote.render,
      title: remote.title,
      onFlush: remote.onFlush,
      receive: batch =>
        Effect.promise(() => {
          queue = queue.then(() => apply(batch))
          return queue
        }),
      acked: remote.acked,
      onUpdate: listener => {
        updateListener = listener
      },
      snapshot: () => ({ state: snapshots.state(), position }),
      setProps: (props, next) => {
        request = next
        root.setProps(props)
      },
      request: () => request,
      setConnected: value =>
        Effect.suspend(() => {
          isConnected = value
          return SubscriptionRef.set(connected, value)
        }),
      retained: () => ({ instances: snapshots.live.size }),
      close: Scope.close(scope, Exit.void),
    }
  })

/** The page as a prefetch shows it: rendered once, with no session. No
 *  Command runs and only query watches subscribe (`HtmlServer.renderToHtml`),
 *  so a link that is never followed costs one render. The markup has no
 *  node ids; the stream sends the whole page when the followed page opens
 *  it, and that session runs `init` for real. */
export const preview = <Props, R>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any page's component
  component: Component.Members<string, Props, any, any, any, R, any, any>,
  props: Props,
  request: PageRequest,
): Effect.Effect<Readonly<{ html: string; title: string }>, never, PageServices<R>> =>
  Effect.gen(function* () {
    const services = (yield* Effect.context<PageServices<R>>()) as Context.Context<R>
    const context: PageContext['Service'] = {
      sessionId: '',
      request: () => request,
      isConnected: () => false,
      connected: Stream.empty,
    }
    const navigation: Navigation['Service'] = { load: () => Effect.void, pushUrl: () => Effect.void, replaceUrl: () => Effect.void }
    const rendered = yield* (HtmlServer.renderToHtml(component as never, props as never, { budget: 0 }) as Effect.Effect<
      HtmlServer.Rendered<unknown>,
      never,
      R
    >).pipe(
      Effect.provideService(PageContext, context),
      Effect.provideService(Navigation, navigation),
      Effect.provide(navigationCommands(navigation)),
      Effect.provide(services),
    )
    const title = /<title[^>]*>([\s\S]*?)<\/title>/.exec(rendered.head)?.[1] ?? ''
    return {
      html: `<div id="${ROOT_ID}-listeners" hidden data-eui-listen="[]"></div><div id="${ROOT_ID}">${rendered.html}</div>`,
      title: unescapeText(title),
    }
  })

const unescapeText = (text: string): string =>
  text.replace(/&(lt|gt|quot|#39|amp);/g, (_, name: string) =>
    name === 'lt' ? '<' : name === 'gt' ? '>' : name === 'quot' ? '"' : name === '#39' ? "'" : '&',
  )

/** The session's flushes as a stream, from now on. */
export const flushes = <Props>(session: Session<Props>): Stream.Stream<RemoteHost.Flush> =>
  Stream.callback<RemoteHost.Flush>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => session.onFlush(flush => Queue.offerUnsafe(queue, flush))),
      stop => Effect.sync(stop),
    ),
  )
