import { gzipSync } from 'node:zlib'
import {
  ByteSize,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Redacted,
  Schema,
  Semaphore,
  Stream,
} from 'effect'
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  Multipart,
} from 'effect/http'
import { KeyValueStore } from 'effect/persistence'

import * as Compression from './compression.ts'
import { CLIENT_PATH, clientBundle, clientFile, type ClientFile, type ClientOptions, DEFAULT_ENTRY } from './client-build.ts'
import { heartbeat, runOnce } from './datastar.ts'
import { DATASTAR_INTEGRITY, DATASTAR_SOURCE, DATASTAR_VERSION } from './datastar-bundle.ts'
import * as Metrics from './metrics.ts'
import { compilePaths, type Page, type PageRequest, type PageServices } from './page.ts'
import type * as RemoteHost from './remote-host.ts'
import * as Security from './security.ts'
import * as Session from './session.ts'
import { SessionIndex } from './session-index.ts'

/** What a request carries for authentication. */
export type RequestContext = Pick<PageRequest, 'cookies' | 'headers' | 'visitorId'>

export type Options<R = never> = Readonly<{
  /** Optional Effect UI observer, acquired separately in each page session's
   *  scope. Receives decoded application data. Only enable trusted observers. */
  sessionLog?: Session.Start<unknown>['sessionLog']
  /** Path pattern of the page, such as `/incidents/:id`. Defaults to `/`. */
  path?: string
  /** More patterns the same page serves. With the page's
   *  `onUrlChange`, the page moves between all of them within one session
   *  (links are taken on mousedown, back and forward work); each is also a
   *  page of its own. */
  paths?: ReadonlyArray<string>
  /** URL patterns (speculation rules `href_matches`, such as `/issue/*`)
   *  whose links the browser may prefetch when the pointer rests on them.
   *  A prefetch (`Sec-Purpose: prefetch`) renders the page without starting
   *  a session: none is left behind when the link is never followed, and the
   *  page's stream starts it from the URL when it is. */
  prefetch?: ReadonlyArray<string>
  /** URL patterns (as `prefetch`, such as `/*`) of other hyper-effect pages
   *  this page moves to without a page load: a link to one (outside this
   *  page's own paths) fetches that page and puts its body in place of
   *  this one's, keeping the stylesheets and scripts already loaded; the new
   *  page starts its session as on a load, and this page's stream ends with
   *  its body. A page that is not a hyper-effect page, or fails, is loaded
   *  as usual. Back and forward move the same way. For apps whose pages
   *  share a frame (a sidebar) across pages. */
  softNavigation?: ReadonlyArray<string>
  /** Stylesheets linked from the page head. */
  stylesheets?: ReadonlyArray<string>
  /** More module scripts loaded by the page. */
  scripts?: ReadonlyArray<string>
  /** The page's client bundle: hyper-effect's client with the kit modules
   *  and mounts the app's pages use, built with esbuild when the server
   *  starts (see `client-build.ts`). The entry imports them and calls
   *  `start` from `@hyper-effect/core/client`. By default every kit
   *  component's mounts are in it. `{ path }` loads a client built and
   *  served elsewhere instead. */
  client?: ClientOptions
  /** Datastar client bundle. By default the page loads the bundle shipped
   *  with hyper-effect from the app's own origin
   *  (`/_hyper/datastar-<version>.js`), so no third-party script runs. */
  datastarUrl?: string
  /** Subresource Integrity hash of `datastarUrl`; built in for the default. */
  datastarIntegrity?: string
  /** How long a session without an open stream is kept. */
  idleTimeout?: Duration.Input
  /** Origins allowed to post events besides the page's own host. */
  allowedOrigins?: ReadonlyArray<string>
  /** Who a request acts for, such as the user id in a verified session
   *  cookie, or undefined for nobody. A session is bound to the principal of
   *  the request that opened it. A later stream or event acting for anyone
   *  else (logged out, switched accounts) closes the session and reloads the
   *  page, so `props` decides again. */
  principal?: (request: RequestContext) => Effect.Effect<string | undefined, never, R>
  /** The page's Content-Security-Policy. On by default, with a per-response
   *  nonce for hyper-effect's inline script and style and the page's
   *  scripts. Add the sources the app loads from elsewhere (map tiles,
   *  fonts); false sends no policy. */
  contentSecurityPolicy?: Security.ContentSecurityPolicy | false
  /** Proxies in front of the server that append to `X-Forwarded-For` and
   *  `X-Forwarded-Host`. With 0, the default, both headers are ignored: the
   *  client address is the socket's, and posts must come from the origin in
   *  the Host header. */
  trustProxy?: number
  /** Names this process when several serve one app (cores or machines):
   *  its session ids start with it (`<node>.<uuid>`), so a router can send a
   *  session's stream and events to the process that holds it (see
   *  `nodeOfPath`). Lowercase letters and digits, at most 16. */
  node?: string
  /** Encrypts snapshots (AES-256-GCM, key derived from the secret), so the
   *  store can neither read Models nor forge them. With a list, the first
   *  secret encrypts and every one decrypts, for rotation. Without one,
   *  snapshots are plain Schema JSON. */
  snapshotSecret?: Security.Secret | ReadonlyArray<Security.Secret>
  /** How long a snapshot can bring its session back. Live sessions refresh
   *  theirs; older ones are discarded. */
  snapshotTtl?: Duration.Input
  /** Answer an event only once its effect is in the snapshot store (the
   *  default). A process that fails then loses no event its page was told
   *  about: the process taking over restores the session with all of them. With false, an event is answered once applied and the
   *  snapshot follows a quiet second later: fewer store writes, but a
   *  failing process loses up to a second of events. */
  durableEvents?: boolean
  /** Compress event streams (gzip), with one compressor per stream flushed
   *  after every patch, so each patch is encoded against the earlier ones.
   *  Off by
   *  default: it keeps about 165 kB per open page, and under a large fan-out
   *  patches leave a little later (see docs/performance.md). Worth it on the
   *  internet, where bytes cost time; a proxy may compress instead. */
  compression?: boolean
  limits?: Partial<Limits>
}>

/** Abuse limits. A session belongs to the browser that opened the page; these
 *  bound what one browser, or one session, can cost the server. */
export type Limits = Readonly<{
  /** Largest event body accepted (a batch of events, without files). */
  maxBodyBytes: number
  /** Most events one batch may carry. */
  maxBatchEvents: number
  /** Sustained events per second per session, and the burst above it. */
  eventsPerSecond: number
  eventBurst: number
  /** Live sessions per visitor; opening more closes their oldest. */
  sessionsPerVisitor: number
  /** Live sessions per program; beyond it pages answer 503. */
  maxSessions: number
  /** A page whose stream never connects (a crawler, a prefetch) is dropped
   *  after this, instead of after the idle timeout. */
  unconnectedTimeout: Duration.Input
  /** Sustained pages per second per client address, and the burst above
   *  it. Counts page GETs and sessions recreated after a restart, the two
   *  requests that run `props`. */
  pagesPerSecond: number
  pageBurst: number
  /** Largest batch with files (an input's `change`, a `drop`, a `paste`),
   *  and the most files it may carry. */
  maxUploadBytes: number
  maxUploadFiles: number
}>

const DEFAULT_LIMITS: Limits = {
  maxBodyBytes: 64 * 1024,
  maxBatchEvents: 64,
  eventsPerSecond: 20,
  eventBurst: 40,
  sessionsPerVisitor: 16,
  maxSessions: 20_000,
  unconnectedTimeout: '30 seconds',
  pagesPerSecond: 5,
  pageBurst: 50,
  maxUploadBytes: 10 * 1024 * 1024,
  maxUploadFiles: 10,
}

/** The versioned path of the bundled Datastar, cached as immutable. */
export const DATASTAR_PATH = `/_hyper/datastar-${DATASTAR_VERSION}.js`
const DATASTAR_HEADERS = {
  'cache-control': 'public, max-age=31536000, immutable',
  'x-content-type-options': 'nosniff',
  vary: 'accept-encoding',
}
let datastarGzip: Uint8Array | undefined
/** Routers already serving `DATASTAR_PATH`: every page layer of an app
 *  shares one router, and a route can be added only once. */
const servingDatastar = new WeakSet<object>()

const CONTROL_ID = 'hyper-control'
const NAVIGATE_PATH = '/nav'
const NAVIGATE = 'hyperNavigate'
const VISITOR_COOKIE = 'hyper-visitor'
const VISITOR_MAX_AGE = 60 * 60 * 24 * 365
/** Beyond this many tracked client addresses the page buckets start over. */
const MAX_TRACKED_CLIENTS = 100_000

/** Session ids are random UUIDs; anything else is rejected before it can
 *  reach a lookup or the snapshot store. */
const SESSION_ID =
  /^(?:[a-z0-9]{1,16}\.)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NODE = /^[a-z0-9]{1,16}$/

/** The node that holds the session a request is for, from its path: the
 *  prefix of the session id (`/_hyper/<program>/s/<node>.<uuid>…`). For a
 *  router in front of several processes; undefined for page requests and
 *  sessions without a node. */
export const nodeOfPath = (path: string): string | undefined =>
  path.match(/^\/_hyper\/[^/]+\/s\/([a-z0-9]{1,16})\.[0-9a-f-]{36}(?:[/?]|$)/)?.[1]

/* A thin progress bar while any event is in flight (the client marks the
   document); it only appears when the server is slower than 150 ms, so
   fast interactions do not flicker. */
const CLIENT_STYLE = `
html[data-hyper-pending] body::before {
  content: ''; position: fixed; inset: 0 0 auto 0; height: 2px; z-index: 9999;
  background: var(--color-primary, currentColor); transform-origin: left;
  animation: hyper-pending 900ms ease-out 150ms infinite both;
}
@keyframes hyper-pending { from { transform: scaleX(0); opacity: 1 } to { transform: scaleX(1); opacity: 0.2 } }
[aria-busy='true'] { cursor: progress }
`

const escapeText = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const escapeAttribute = (value: string): string =>
  escapeText(value).replace(/"/g, '&quot;')

const titleTag = (title: string): string =>
  `<title id="${Session.TITLE_ID}">${escapeText(title)}</title>`

type Entry<Props> = {
  readonly session: Session.Session<Props>
  snapshots: Fiber.Fiber<void> | undefined
  /** The browser the session belongs to. */
  readonly visitorId: string
  /** Who the session acts for (`Options.principal`). */
  readonly principal: string | undefined
  readonly createdAt: number
  connections: number
  everConnected: boolean
  lastSeen: number
  /** When the session's snapshot was last written. */
  snapshotAt: number
  /** Snapshot writes, one at a time: requested, and covered by a finished
   *  write. A request is covered by the first write that starts after it. */
  readonly saving: Semaphore.Semaphore
  saveRequests: number
  savedRequests: number
  closed: boolean
  /** Token bucket for the event rate limit. */
  readonly events: Security.Bucket
}

/** How a request for a session this node does not hold turns out. */
type Restored<Props> =
  | Readonly<{ _tag: 'Restored'; entry: Entry<Props> }>
  | Readonly<{ _tag: 'Refused' }>
  /** Held here, but for another browser. */
  | Readonly<{ _tag: 'Forbidden' }>
  /** The browser should go elsewhere; `location` undefined reloads the page. */
  | Readonly<{ _tag: 'Navigate'; location: string | undefined }>

const refused = { _tag: 'Refused' } as const

/** A batch of events as the client posts it. Each message is checked
 *  against its event's payload shape in the session (`payloads.ts`). */
const BatchJson = Schema.Struct({
  i: Schema.Int.check(Schema.isGreaterThan(0)),
  b: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
})
const decodeBatch = Schema.decodeUnknownEffect(BatchJson)
const decodeBatchString = Schema.decodeUnknownEffect(Schema.fromJsonString(BatchJson))
const decodeNavigation = Schema.decodeUnknownEffect(Schema.Struct({ u: Schema.String }))

/** Puts the files of a multipart batch back where the client took them
 *  out (`{"$file": index}`). An index that names no file is an error. */
const withFiles = (value: unknown, files: ReadonlyArray<File>): unknown => {
  if (Array.isArray(value)) return value.map(item => withFiles(item, files))
  if (typeof value !== 'object' || value === null) return value
  const record = value as Record<string, unknown>
  const index = record['$file']
  if (typeof index === 'number' && Object.keys(record).length === 1) {
    const file = files[index]
    if (file === undefined) throw new Error('hyper-effect: a batch names a file it does not carry')
    return file
  }
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(record)) out[key] = withFiles(item, files)
  return out
}

const notFound = HttpServerResponse.text(
  '<!doctype html><title>Not found</title><h1>Not found</h1>',
  { status: 404, contentType: 'text/html' },
)

const refuse = (status: number) => HttpServerResponse.empty({ status })

/** Headers of every event stream. Reverse proxies buffer responses by
 *  default (nginx does), which holds patches back until a buffer fills;
 *  `X-Accel-Buffering: no` turns that off for this response alone. */
const STREAM_HEADERS = { 'cache-control': 'no-cache', 'x-accel-buffering': 'no' }

/** Answers a stream request with a navigation instead: the page goes to
 *  `location`, or reloads without one. The location travels as a base64url
 *  literal, never inside the expression itself. */
const navigation = (location: string | undefined) =>
  HttpServerResponse.text(
    runOnce(
      `window.${NAVIGATE}('${
        location === undefined ? '' : Buffer.from(JSON.stringify(location)).toString('base64url')
      }')`,
    ),
    { contentType: 'text/event-stream', headers: STREAM_HEADERS },
  )

/** Answers an event post with a navigation: the client reloads, or loads
 *  `location`. */
const eventNavigation = (location: string | undefined) =>
  HttpServerResponse.jsonUnsafe(location === undefined ? {} : { load: location })

/** A morph as SSE: a `datastar-eui-patch` event, which the client merges
 *  with the attributes the browser set (see client `mergePatch`) before
 *  Datastar morphs it in. Without a selector, top-level elements are
 *  matched by id. */
const euiPatch = (html: string, selector?: string): string =>
  'event: datastar-eui-patch\n' +
  (selector === undefined ? '' : `data: selector ${selector}\n`) +
  html
    .split('\n')
    .map(line => `data: elements ${line}`)
    .join('\n') +
  '\n\n'

/** A flush as SSE: morphs, attribute lists, then commands, title, page
 *  commands and the ack in one `datastar-eui-commands` event. */
const flushEvents = (flush: RemoteHost.Flush): string => {
  let out = ''
  for (const patch of flush.patches) out += euiPatch(patch.html, patch.selector)
  if (flush.attributes.length > 0) out += `event: datastar-eui-attrs\ndata: attrs ${JSON.stringify(flush.attributes)}\n\n`
  out += `event: datastar-eui-commands\ndata: ack ${flush.ack}\n`
  if (flush.commands.length > 0) out += `data: commands ${JSON.stringify(flush.commands)}\n`
  if (flush.page.length > 0) out += `data: page ${JSON.stringify(flush.page)}\n`
  if (flush.title !== undefined) out += `data: title ${JSON.stringify(flush.title)}\n`
  return out + '\n'
}

const secretList = (
  secret: Security.Secret | ReadonlyArray<Security.Secret>,
): ReadonlyArray<Security.Secret> =>
  typeof secret === 'string' || Redacted.isRedacted(secret) ? [secret] : secret

/** Serves a page: the page itself (rendered on the server, works without
 *  JavaScript), the session's SSE stream that Datastar opens on load, and
 *  the event endpoint the client posts to.
 *
 *  Sessions are snapshotted to the `KeyValueStore` (each component
 *  instance's Model, Schema-encoded, and the page URL), so after a restart,
 *  or on another node with a shared store, the next request for a session
 *  restores it instead of starting over. Without a snapshot the page is
 *  started again from its URL.
 *
 *  Releasing the layer closes live sessions and completes in-flight and final
 *  snapshot writes before releasing the store. Snapshots remain available for
 *  the next server to restore. */
export const layer = <Props, R, Events>(
  page: Page<Props, R, Events>,
  options: Options<R> = {},
) => {
  const routes = pageRoutes(page, options)
  return HttpRouter.use(router =>
    Effect.gen(function* () {
      if ((options.datastarUrl ?? DATASTAR_PATH) === DATASTAR_PATH) yield* serveDatastar(router)
      yield* router.addAll(withoutServed(router, yield* routes))
    }),
  )
}

/** Client bundle paths each router serves already: pages of one app share
 *  their bundle, and a route can be added only once. */
const servedClients = new WeakMap<object, Set<string>>()

/** Whether `route` is a client bundle, which several pages share. */
export const isSharedRoute = (route: PageRoute): boolean => String(route.path).startsWith(CLIENT_PREFIX)

const withoutServed = (router: object, routes: ReadonlyArray<PageRoute>): ReadonlyArray<PageRoute> => {
  let served = servedClients.get(router)
  if (served === undefined) servedClients.set(router, (served = new Set()))
  const seen = served
  return routes.filter(route => {
    if (!isSharedRoute(route)) return true
    const path = String(route.path)
    if (seen.has(path)) return false
    seen.add(path)
    return true
  })
}

/** `routes` with each shared route once, for a router built from the
 *  routes of several pages. */
export const dedupeShared = (routes: ReadonlyArray<PageRoute>): ReadonlyArray<PageRoute> => {
  const seen = new Set<string>()
  return routes.filter(route => {
    if (!isSharedRoute(route)) return true
    const path = String(route.path)
    if (seen.has(path)) return false
    seen.add(path)
    return true
  })
}

/** Ends a page's open streams when the page closes while the server keeps
 *  running (a page host unmounting it). A failed stream breaks the
 *  connection, and Datastar reconnects as after a restart: to the page's
 *  next version, which restores the session from its snapshot. Datastar does
 *  not reconnect a stream that ends normally. */
class PageClosed extends Data.TaggedError('PageClosed')<{}> {}

/** The stylesheets of open pages, when they change while the server runs
 *  (an app that rebuilds its CSS for code loaded at run time). When it
 *  emits, every open page loads these stylesheets in place of the ones it
 *  has, those of `Options.stylesheets` included. Provide it where pages are
 *  built; by default nothing changes. */
export const StylesheetChanges = Context.Reference<Stream.Stream<ReadonlyArray<string>>>(
  '@hyper-effect/core/StylesheetChanges',
  { defaultValue: () => Stream.empty },
)

/** A route of a page, as `pageRoutes` returns it. */
export type PageRoute = HttpRouter.Route<never, HttpRouter.Provided>

/** The `GET DATASTAR_PATH` route: the Datastar bundle shipped with
 *  hyper-effect, gzipped when the browser accepts it. */
const datastarRoute: PageRoute = HttpRouter.route(
  'GET',
  DATASTAR_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (Compression.negotiate(request.headers['accept-encoding']) === 'gzip') {
      datastarGzip ??= gzipSync(DATASTAR_SOURCE)
      return HttpServerResponse.uint8Array(datastarGzip, {
        contentType: 'text/javascript; charset=utf-8',
        headers: { ...DATASTAR_HEADERS, 'content-encoding': 'gzip' },
      })
    }
    return HttpServerResponse.text(DATASTAR_SOURCE, {
      contentType: 'text/javascript; charset=utf-8',
      headers: DATASTAR_HEADERS,
    })
  }),
)

/** Adds `datastarRoute` to `router` unless it serves it already. */
export const serveDatastar = (router: HttpRouter.HttpRouter): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (servingDatastar.has(router)) return Effect.void
    servingDatastar.add(router)
    return router.addAll([datastarRoute])
  })

const CLIENT_PREFIX = CLIENT_PATH
const clientGzip = new WeakMap<ClientFile, Uint8Array>()

/** `GET /_hyper/client/:file`: the files of the client bundles built in
 *  this process, gzipped when the browser accepts it. Their names carry
 *  their content hash, so they are cached as immutable. */
const clientRoute: PageRoute = HttpRouter.route(
  'GET',
  /* eslint-disable-next-line @typescript-eslint/consistent-type-assertions */
  `${CLIENT_PATH}:file` as HttpRouter.PathInput,
  Effect.gen(function* () {
    const { file = '' } = yield* HttpRouter.params
    const found = clientFile(file)
    if (found === undefined) return notFound
    const request = yield* HttpServerRequest.HttpServerRequest
    if (Compression.negotiate(request.headers['accept-encoding']) === 'gzip') {
      let gzipped = clientGzip.get(found)
      if (gzipped === undefined) {
        gzipped = gzipSync(found.source)
        clientGzip.set(found, gzipped)
      }
      return HttpServerResponse.uint8Array(gzipped, {
        contentType: found.contentType,
        headers: { ...DATASTAR_HEADERS, 'content-encoding': 'gzip' },
      })
    }
    return HttpServerResponse.uint8Array(found.source, {
      contentType: found.contentType,
      headers: DATASTAR_HEADERS,
    })
  }),
)

/** The routes of a page, without adding them to a router: the page itself
 *  (one route per path pattern), its client bundle and its session
 *  endpoints under `/_hyper/<name>/`. Building them starts the page's
 *  bookkeeping in the current scope; closing that scope closes the page's
 *  live sessions and completes their snapshot writes, as releasing `layer`
 *  does.
 *
 *  `layer` adds them to the app's router once. A `PageHost` adds and removes
 *  them while the server runs. The Datastar bundle is not among them: see
 *  `serveDatastar`. */
export const pageRoutes = <Props, R, Events>(
  page: Page<Props, R, Events>,
  options: Options<R> = {},
) => Effect.map(servedPage(page, options), served => served.routes)

/** The URL of the client bundle a page with these options loads, built in
 *  this process and served by its pages' routes. For a host that serves
 *  pages for a process that can't build one: that process passes
 *  `client: { path }` with this URL. */
export const clientPath = (options: Pick<Options, 'client' | 'datastarUrl'>): Effect.Effect<string> =>
  Effect.map(clientBundle(options.client ?? { entry: DEFAULT_ENTRY }, options.datastarUrl ?? DATASTAR_PATH), bundle => bundle.path)

/** A page's routes, and `drain`: closes every live session with a final
 *  snapshot while the page keeps serving, so a session asked for again
 *  starts from that snapshot (here or in a newer version of the page). The
 *  page host drains a page before another takes over its requests. */
export const servedPage = <Props, R, Events>(
  program: Page<Props, R, Events>,
  options: Options<R> = {},
) => {
  if (options.node !== undefined && !NODE.test(options.node)) {
    throw new Error(`hyper-effect: node "${options.node}" must be 1–16 lowercase letters or digits.`)
  }
  return Effect.gen(function* () {
      const routes: Array<PageRoute> = []
      const route = {
        add: (
          method: PageRoute['method'],
          path: HttpRouter.PathInput,
          handler: PageRoute['handler'],
        ): Effect.Effect<void> =>
          Effect.sync(() => {
            routes.push(HttpRouter.route(method, path, handler))
          }),
      }
      // PageContext and Navigation come from each session, not the layer.
      const services = (yield* Effect.context<PageServices<R>>()) as Context.Context<R>
      const lifetime = yield* Effect.scope
      let shuttingDown = false
      const stopped = yield* Deferred.make<void>()
      const stylesheetChanges = yield* StylesheetChanges
      const store = KeyValueStore.prefix(
        yield* KeyValueStore.KeyValueStore,
        `hyper/${program.name}/`,
      )
      // A snapshot records whose session it is, so a restore stays bound to
      // the same browser and principal, and when it was written.
      const snapshotJson = Schema.fromJsonString(
        Schema.Struct({
          visitorId: Schema.String,
          principal: Schema.NullOr(Schema.String),
          savedAt: Schema.Number,
          /** The next batch number the session expected: a restored session
           *  continues from it, so a retried batch is not applied twice. */
          position: Schema.Number,
          /** The page's URL (path and query): a restore runs `props` for it. */
          url: Schema.String,
          /** Every component instance's Model, encoded, by instance path. */
          state: Schema.Record(Schema.String, Schema.Unknown),
        }),
      )
      type Snapshot = typeof snapshotJson.Type
      const encodeSnapshot = Schema.encodeEffect(snapshotJson)
      const decodeSnapshot = Schema.decodeUnknownEffect(snapshotJson)
      const sealer =
        options.snapshotSecret === undefined
          ? undefined
          : Security.makeSealer(secretList(options.snapshotSecret), `snapshot:${program.name}`)
      const snapshotTtl = Duration.toMillis(
        Duration.fromInputUnsafe(options.snapshotTtl ?? '1 day'),
      )
      const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits }
      const unconnectedTimeout = Duration.toMillis(
        Duration.fromInputUnsafe(limits.unconnectedTimeout),
      )
      const allowedOrigins = options.allowedOrigins ?? []
      const newSessionId = () =>
        options.node === undefined ? crypto.randomUUID() : `${options.node}.${crypto.randomUUID()}`
      const trustProxy = options.trustProxy ?? 0
      const csp = options.contentSecurityPolicy ?? {}

      const sessions = new SessionIndex<Entry<Props>>()
      /** Page buckets per client address. */
      const clients = new Map<string, Security.Bucket>()
      Metrics.registerProgram(program.name, () => {
        let connections = 0
        let instances = 0
        for (const entry of sessions.values()) {
          connections += entry.connections
          instances += entry.session.retained().instances
        }
        return { sessions: sessions.size, connections, handlerTables: instances, regions: 0 }
      })
      const patterns = [options.path ?? '/', ...(options.paths ?? [])]
      const matchPath = compilePaths(patterns)
      const idleTimeout = Duration.toMillis(
        Duration.fromInputUnsafe(options.idleTimeout ?? '2 minutes'),
      )
      const datastarUrl = options.datastarUrl ?? DATASTAR_PATH
      const datastarIntegrity =
        options.datastarIntegrity ?? (datastarUrl === DATASTAR_PATH ? DATASTAR_INTEGRITY : undefined)
      const client = yield* clientBundle(options.client ?? { entry: DEFAULT_ENTRY }, datastarUrl)
      routes.push(clientRoute)
      const endpoint = (id: string) => `/_hyper/${program.name}/s/${id}`

      const pageRequest = (
        url: URL,
        visitorId: string,
        request: HttpServerRequest.HttpServerRequest,
      ): Option.Option<PageRequest> =>
        Option.fromNullishOr(matchPath(url.pathname)).pipe(
          Option.map(params => ({
            url,
            params,
            visitorId,
            cookies: request.cookies,
            headers: request.headers,
          })),
        )

      const principalOf = (request: HttpServerRequest.HttpServerRequest, visitorId: string) =>
        options.principal === undefined
          ? Effect.succeed(undefined)
          : options
              .principal({ cookies: request.cookies, headers: request.headers, visitorId })
              .pipe(Effect.provideContext(services))

      /** Takes one page token for the request's client address. */
      const allowPage = (request: HttpServerRequest.HttpServerRequest): boolean => {
        const address = Security.clientAddress(request, trustProxy)
        const now = Date.now()
        let bucket = clients.get(address)
        if (bucket === undefined) {
          if (clients.size >= MAX_TRACKED_CLIENTS) clients.clear()
          bucket = Security.fullBucket(limits.pageBurst, now)
          clients.set(address, bucket)
        }
        return Security.take(bucket, limits.pagesPerSecond, limits.pageBurst, now)
      }

      const writeSnapshot = (id: string, snapshot: Snapshot) =>
        encodeSnapshot(snapshot).pipe(
          Effect.map(json => (sealer === undefined ? json : sealer.seal(json, id))),
          Effect.flatMap(value => store.set(id, value)),
        )

      /** The session's snapshot, unless it is missing, unreadable (another
       *  secret, tampered, plain while a secret is set) or expired. */
      const readSnapshot = (id: string) =>
        store.get(id).pipe(
          Effect.flatMap(value => {
            const json =
              value === undefined
                ? Option.none<string>()
                : sealer === undefined
                  ? Option.some(value)
                  : sealer.open(value, id)
            return Option.isNone(json)
              ? Effect.succeed(Option.none<Snapshot>())
              : decodeSnapshot(json.value).pipe(Effect.map(Option.some))
          }),
          Effect.map(Option.filter(snapshot => Date.now() - snapshot.savedAt <= snapshotTtl)),
          Effect.orElseSucceed(() => Option.none<Snapshot>()),
        )

      const durableEvents = options.durableEvents ?? true

      /** Writes the session's snapshot as it is now: every event applied so
       *  far is in it. Writes queue up behind each other; requests made
       *  while one runs share the next. */
      const saveSnapshot = (entry: Entry<Props>) =>
        Effect.suspend(() => {
          const request = (entry.saveRequests += 1)
          return entry.saving.withPermits(1)(
            Effect.suspend(() => {
              if (entry.closed || entry.savedRequests >= request) return Effect.void
              const covered = entry.saveRequests
              const savedAt = Date.now()
              const { state, position } = entry.session.snapshot()
              const url = entry.session.request().url
              return writeSnapshot(entry.session.id, {
                visitorId: entry.visitorId,
                principal: entry.principal ?? null,
                savedAt,
                position,
                url: url.pathname + url.search,
                state,
              }).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    entry.snapshotAt = savedAt
                    entry.savedRequests = covered
                  }),
                ),
                Effect.catchCause(cause => Effect.logWarning('Snapshot failed', cause)),
                Effect.uninterruptible,
              )
            }),
          )
        })

      const close = (id: string, entry: Entry<Props>) =>
        Effect.gen(function* () {
          sessions.delete(id, entry)
          entry.closed = true
          if (entry.snapshots !== undefined) yield* Fiber.interrupt(entry.snapshots)
          yield* entry.session.close
          // After any write in progress, so none lands after the removal.
          yield* entry.saving.withPermits(1)(store.remove(id).pipe(Effect.ignore))
        })

      /** Closes every live session and writes its final snapshot. The
       *  snapshot is taken first (closing unmounts every instance, which
       *  empties it) and written once the session is closed, so no Command
       *  still runs while the write is in progress. */
      const drain = Effect.gen(function* () {
        for (const [id, entry] of [...sessions]) {
          if (entry.snapshots !== undefined) yield* Fiber.interrupt(entry.snapshots)
          yield* entry.saving.withPermits(1)(
            Effect.gen(function* () {
              const { state, position } = entry.session.snapshot()
              const url = entry.session.request().url
              entry.closed = true
              sessions.delete(id, entry)
              yield* entry.session.close
              yield* writeSnapshot(entry.session.id, {
                visitorId: entry.visitorId,
                principal: entry.principal ?? null,
                savedAt: Date.now(),
                position,
                url: url.pathname + url.search,
                state,
              }).pipe(Effect.catchCause(cause => Effect.logWarning('Final snapshot failed', cause)))
            }),
          )
        }
      })

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          shuttingDown = true
          yield* Deferred.succeed(stopped, undefined)
          yield* drain
        }),
      )

      /** Keeps one visitor within `sessionsPerVisitor` by closing their
       *  oldest session (a forgotten tab) before a new one opens. */
      const makeRoomFor = (visitorId: string) =>
        Effect.gen(function* () {
          const oldest = sessions.oldestAtLimit(visitorId, limits.sessionsPerVisitor)
          if (oldest !== undefined) yield* close(oldest[0], oldest[1])
        })

      const register = (
        session: Session.Session<Props>,
        visitorId: string,
        principal: string | undefined,
      ) =>
        Effect.gen(function* () {
          if (shuttingDown) {
            yield* session.close
            return yield* Effect.interrupt
          }
          const now = Date.now()
          const entry: Entry<Props> = {
            session,
            snapshots: undefined,
            visitorId,
            principal,
            createdAt: now,
            connections: 0,
            everConnected: false,
            lastSeen: now,
            snapshotAt: now,
            saving: Semaphore.makeUnsafe(1),
            saveRequests: 0,
            savedRequests: 0,
            closed: false,
            events: Security.fullBucket(limits.eventBurst, now),
          }
          // Snapshot after any instance's Model changed, after a quiet
          // second: snapshots trade a little UI state on a crash for far
          // fewer store writes under load.
          const due = yield* Queue.sliding<void>(1)
          session.onUpdate(() => Queue.offerUnsafe(due, undefined))
          Queue.offerUnsafe(due, undefined)
          entry.snapshots = yield* Stream.fromQueue(due).pipe(
            Stream.debounce('1 second'),
            Stream.runForEach(() => saveSnapshot(entry)),
            Effect.forkIn(lifetime),
          )
          if (shuttingDown) {
            yield* Fiber.interrupt(entry.snapshots)
            yield* session.close
            return yield* Effect.interrupt
          }
          sessions.set(session.id, entry)
          return entry
        })

      const languageOf = (props: Props) => {
        const tag = program.documentLanguage?.(props)
        if (!tag) return 'en'
        try {
          return Intl.getCanonicalLocales(tag)[0] ?? 'en'
        } catch {
          return 'en'
        }
      }

      const sessionOf = (
        id: string,
        request: PageRequest,
        restored?: Readonly<{ state: Session.State; position: number }>,
      ) =>
        program.props(request).pipe(
          Effect.flatMap(props =>
            Session.make(program.component, id, {
              sessionLog: options.sessionLog,
              props,
              request,
              ...(restored === undefined ? {} : { state: restored.state, position: restored.position }),
              ...(program.onEvent === undefined ? {} : { onEvent: program.onEvent as never }),
            }).pipe(Effect.map(session => ({ ...session, documentLanguage: languageOf(props) }))),
          ),
          Effect.provideContext(services),
        )

      const start = (id: string, request: PageRequest, principal: string | undefined) =>
        makeRoomFor(request.visitorId).pipe(
          Effect.andThen(sessionOf(id, request)),
          Effect.flatMap(session => register(session, request.visitorId, principal)),
        )

      /** A prefetch: the page rendered once, without a session. */
      const preview = (request: PageRequest) =>
        program.props(request).pipe(
          Effect.flatMap(props => Session.preview(program.component, props, request).pipe(
            Effect.map(rendered => ({ ...rendered, documentLanguage: languageOf(props) })),
          )),
          Effect.provideContext(services),
        )

      /** A session this node does not hold: restore its snapshot, or start
       *  over from the page URL when there is none. A snapshot of another
       *  visitor's session is never restored for this one. Both run against
       *  the same limits as opening a page. */
      const restore = (
        id: string,
        request: HttpServerRequest.HttpServerRequest,
        pageUrl: Option.Option<URL>,
        visitorId: string,
        principal: string | undefined,
      ) =>
        Effect.gen(function* () {
          if (sessions.size >= limits.maxSessions || !allowPage(request)) return refused
          const snapshot = yield* readSnapshot(id)
          if (Option.isSome(snapshot)) {
            if (snapshot.value.visitorId !== visitorId) return refused
            const page = pageRequest(new URL(snapshot.value.url, 'http://localhost'), visitorId, request)
            if (Option.isNone(page)) return refused
            yield* makeRoomFor(visitorId)
            return yield* sessionOf(id, page.value, snapshot.value).pipe(
              Effect.flatMap(session => register(session, visitorId, snapshot.value.principal ?? undefined)),
              Effect.map(entry => ({ _tag: 'Restored', entry }) as const),
              Effect.catchTag('PageRedirect', ({ location }) =>
                Effect.succeed({ _tag: 'Navigate', location } as const),
              ),
              Effect.catchTag('PageNotFound', () =>
                Effect.succeed({ _tag: 'Navigate', location: undefined } as const),
              ),
            )
          }
          const page = Option.flatMap(pageUrl, url => pageRequest(url, visitorId, request))
          if (Option.isNone(page)) return refused
          return yield* start(id, page.value, principal).pipe(
            Effect.map(entry => ({ _tag: 'Restored', entry }) as const),
            Effect.catchTag('PageRedirect', ({ location }) =>
              Effect.succeed({ _tag: 'Navigate', location } as const),
            ),
            // A reload shows the page's 404.
            Effect.catchTag('PageNotFound', () =>
              Effect.succeed({ _tag: 'Navigate', location: undefined } as const),
            ),
            Effect.orElseSucceed(() => refused),
          )
        })

      /** The session for a stream or event request: held here, or restored. */
      const find = (
        id: string,
        request: HttpServerRequest.HttpServerRequest,
        pageUrl: Option.Option<URL>,
        visitorId: string,
        principal: string | undefined,
      ): Effect.Effect<Restored<Props>> => {
        const known = sessions.get(id)
        if (known === undefined) return restore(id, request, pageUrl, visitorId, principal)
        return Effect.succeed(
          known.visitorId === visitorId
            ? { _tag: 'Restored', entry: known }
            : { _tag: 'Forbidden' },
        )
      }

      const securityHeaders = (nonce: string): Record<string, string> => ({
        'x-content-type-options': 'nosniff',
        ...(csp === false
          ? {}
          : {
              [csp.reportOnly === true
                ? 'content-security-policy-report-only'
                : 'content-security-policy']: Security.contentSecurityPolicy(
                nonce,
                csp.directives,
              ),
            }),
      })

      const page = (
        rendered: Readonly<{ html: string; title: string; documentLanguage: string }>,
        id: string,
        url: URL,
        nonce: string,
      ): string => {
        const pageUrl = encodeURIComponent(url.pathname + url.search)
        const integrity =
          datastarIntegrity === undefined
            ? ''
            : ` integrity="${escapeAttribute(datastarIntegrity)}" crossorigin="anonymous"`
        return [
          '<!doctype html>',
          `<html lang="${escapeAttribute(rendered.documentLanguage)}">`,
          '<head>',
          '<meta charset="utf-8">',
          '<meta name="viewport" content="width=device-width, initial-scale=1">',
          titleTag(rendered.title),
          ...(options.stylesheets ?? []).map(
            href => `<link rel="stylesheet" href="${escapeAttribute(href)}" data-hyper-style>`,
          ),
          `<style nonce="${nonce}">${CLIENT_STYLE}</style>`,
          `<script type="module" nonce="${nonce}" src="${escapeAttribute(datastarUrl)}"${integrity}></script>`,
          `<script type="module" nonce="${nonce}" src="${escapeAttribute(client.path)}"></script>`,
          ...(options.prefetch === undefined || options.prefetch.length === 0
            ? []
            : [
                `<script type="speculationrules" nonce="${nonce}">${JSON.stringify({
                  prefetch: [{ where: { href_matches: options.prefetch }, eagerness: 'moderate' }],
                }).replace(/</g, '\\u003c')}</script>`,
              ]),
          ...(options.scripts ?? []).map(
            src => `<script type="module" nonce="${nonce}" src="${escapeAttribute(src)}"></script>`,
          ),
          '</head>',
          '<body>',
          // The client opens the stream once it has started (`data-hyper-stream`),
          // so an open stream means the page's events are handled.
          `<div hidden id="${CONTROL_ID}" data-hyper-stream="${escapeAttribute(`${endpoint(id)}/stream?u=${pageUrl}`)}" data-hyper-endpoint="${endpoint(id)}"${
            program.onUrlChange === undefined ? '' : ` data-hyper-paths="${escapeAttribute(JSON.stringify(patterns))}"`
          }${
            options.softNavigation === undefined || options.softNavigation.length === 0 ? '' : ` data-hyper-soft="${escapeAttribute(JSON.stringify(options.softNavigation))}"`
          }></div>`,
          rendered.html,
          '</body>',
          '</html>',
        ].join('\n')
      }

      /** Lets the renderer finish the work a start or an event scheduled. */
      const settled = Effect.promise(() => new Promise<void>(resolve => setImmediate(resolve)))

      for (const pattern of patterns) {
      yield* route.add(
        'GET',
        /* eslint-disable-next-line @typescript-eslint/consistent-type-assertions */
        pattern as HttpRouter.PathInput,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const url = new URL(request.url, 'http://localhost')
          const knownVisitor = request.cookies[VISITOR_COOKIE]
          const visitorId = knownVisitor ?? crypto.randomUUID()
          const secure = request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
          const withVisitor = (response: HttpServerResponse.HttpServerResponse) =>
            knownVisitor === undefined
              ? HttpServerResponse.setHeader(
                  response,
                  'set-cookie',
                  `${VISITOR_COOKIE}=${visitorId}; Path=/; Max-Age=${VISITOR_MAX_AGE}; SameSite=Lax; HttpOnly${secure}`,
                )
              : response
          const matched = pageRequest(url, visitorId, request)
          if (Option.isNone(matched)) {
            return notFound
          }
          if (!allowPage(request)) {
            return HttpServerResponse.text('Too many requests, slow down.', {
              status: 429,
              headers: { 'retry-after': '1' },
            })
          }
          if (sessions.size >= limits.maxSessions) {
            return HttpServerResponse.text('Too many open pages, try again shortly.', {
              status: 503,
              headers: { 'retry-after': '10' },
            })
          }
          const purpose = request.headers['sec-purpose'] ?? request.headers['purpose'] ?? ''
          if (/prefetch/i.test(purpose)) {
            const id = newSessionId()
            const previewed = yield* preview(matched.value).pipe(
              Effect.map(rendered => ({ _tag: 'Rendered', rendered }) as const),
              Effect.catchTag('PageNotFound', () => Effect.succeed({ _tag: 'NotFound' } as const)),
              Effect.catchTag('PageRedirect', ({ location, status }) =>
                Effect.succeed({ _tag: 'Redirect', location, status } as const),
              ),
            )
            if (previewed._tag === 'NotFound') return notFound
            if (previewed._tag === 'Redirect') {
              return withVisitor(
                HttpServerResponse.redirect(previewed.location, { status: previewed.status ?? 303 }),
              )
            }
            const nonce = Security.makeNonce()
            return withVisitor(
              HttpServerResponse.html(page(previewed.rendered, id, url, nonce)).pipe(
                HttpServerResponse.setHeaders(securityHeaders(nonce)),
              ),
            )
          }
          const principal = yield* principalOf(request, visitorId)
          const started = yield* start(newSessionId(), matched.value, principal).pipe(
            Effect.map(entry => ({ _tag: 'Started', entry }) as const),
            Effect.catchTag('PageNotFound', () => Effect.succeed({ _tag: 'NotFound' } as const)),
            Effect.catchTag('PageRedirect', ({ location, status }) =>
              Effect.succeed({ _tag: 'Redirect', location, status } as const),
            ),
          )
          if (started._tag === 'NotFound') {
            return notFound
          }
          if (started._tag === 'Redirect') {
            return withVisitor(
              HttpServerResponse.redirect(started.location, { status: started.status ?? 303 }),
            )
          }
          const entry = started.entry
          // The first render and what init started synchronously.
          yield* settled
          const nonce = Security.makeNonce()
          return withVisitor(
            // The page names a live session; a copy reloaded from the HTTP
            // cache (history navigation) would name a session that moved on.
            HttpServerResponse.html(
              page({ html: entry.session.html(), title: entry.session.title(), documentLanguage: entry.session.documentLanguage ?? 'en' }, entry.session.id, url, nonce),
            ).pipe(
              HttpServerResponse.setHeaders({ ...securityHeaders(nonce), 'cache-control': 'no-store' }),
            ),
          )
        }).pipe(
          Effect.catchCause(cause =>
            Effect.logError('Page render failed', cause).pipe(
              Effect.as(HttpServerResponse.text('Render failed', { status: 500 })),
            ),
          ),
        ),
      )
      }

      yield* route.add(
        'GET',
        `/_hyper/${program.name}/s/:id/stream`,
        Effect.gen(function* () {
          const { id = '' } = yield* HttpRouter.params
          const request = yield* HttpServerRequest.HttpServerRequest
          const visitorId = request.cookies[VISITOR_COOKIE]
          if (!SESSION_ID.test(id)) return refuse(400)
          if (
            request.headers['datastar-request'] !== 'true' ||
            visitorId === undefined ||
            !Security.isSameSite(request, allowedOrigins, trustProxy)
          ) {
            return refuse(403)
          }
          const search = new URL(request.url, 'http://localhost').searchParams
          const pageUrl = Option.fromNullishOr(search.get('u')).pipe(
            Option.filter(value => value.startsWith('/') && !value.startsWith('//')),
            Option.map(value => new URL(value, 'http://localhost')),
          )
          const principal = yield* principalOf(request, visitorId)
          const found = yield* find(id, request, pageUrl, visitorId, principal)
          if (found._tag === 'Refused' || found._tag === 'Forbidden') return refuse(403)
          if (found._tag === 'Navigate') return navigation(found.location)
          const entry = found.entry
          if (entry.principal !== principal) {
            yield* close(id, entry)
            return navigation(undefined)
          }
          entry.connections += 1
          entry.everConnected = true
          if (entry.connections === 1) yield* entry.session.setConnected(true)

          // The whole page first (a stream that connects may follow a
          // restart, or a page the morphs left behind), then what changes.
          // The listener is in place before the page is rendered, so no
          // change falls between the two.
          const session = entry.session
          const patches = Stream.callback<string>(queue =>
            Effect.acquireRelease(
              Effect.sync(() => {
                const stop = session.onFlush(flush => {
                  const events = flushEvents(flush)
                  Metrics.recordPatch(events.length, flush.patches.every(patch => patch.selector !== undefined))
                  Queue.offerUnsafe(queue, events)
                })
                Queue.offerUnsafe(
                  queue,
                  euiPatch(session.html()) +
                    flushEvents({ patches: [], attributes: [], commands: [], page: [], title: session.title(), ack: session.acked() }),
                )
                return stop
              }),
              stop => Effect.sync(stop),
            ),
          )
          const heartbeats = Stream.tick('15 seconds').pipe(
            Stream.drop(1),
            Stream.map(() => heartbeat),
          )
          const styles = stylesheetChanges.pipe(
            Stream.map(hrefs => `event: datastar-hyper-styles\ndata: hrefs ${JSON.stringify(hrefs)}\n\n`),
          )
          const encoding =
            options.compression === true ? Compression.negotiate(request.headers['accept-encoding']) : undefined
          const closed = Stream.fromEffect(Deferred.await(stopped)).pipe(
            Stream.flatMap(() => Stream.fail(new PageClosed())),
          )
          const body = Stream.mergeAll([patches, heartbeats, styles, closed], { concurrency: 'unbounded' }).pipe(
            Stream.encodeText,
            stream => (encoding === undefined ? stream : stream.pipe(Compression.compress(Metrics.recordWire))),
            Stream.ensuring(
              Effect.suspend(() => {
                entry.connections -= 1
                entry.lastSeen = Date.now()
                return entry.connections === 0 ? entry.session.setConnected(false) : Effect.void
              }),
            ),
          )

          return HttpServerResponse.stream(body, {
            contentType: 'text/event-stream',
            headers:
              encoding === undefined
                ? STREAM_HEADERS
                : { ...STREAM_HEADERS, 'content-encoding': encoding, vary: 'accept-encoding' },
          })
        }),
      )

      /** The checks every post to a session passes: a valid session id, a
       *  Datastar request of this site with a visitor cookie, the session
       *  held here or restored for this visitor and principal, and a token
       *  of its event bucket. */
      const postedSession = (maxBytes: number) =>
        Effect.gen(function* () {
          const { id = '' } = yield* HttpRouter.params
          const request = yield* HttpServerRequest.HttpServerRequest
          const visitorId = request.cookies[VISITOR_COOKIE]
          if (!SESSION_ID.test(id)) return { _tag: 'Answer', response: refuse(400) } as const
          if (
            request.headers['datastar-request'] !== 'true' ||
            visitorId === undefined ||
            !Security.isSameSite(request, allowedOrigins, trustProxy)
          ) {
            return { _tag: 'Answer', response: refuse(403) } as const
          }
          const length = Number(request.headers['content-length'] ?? 0)
          if (length > maxBytes) return { _tag: 'Answer', response: refuse(413) } as const
          const principal = yield* principalOf(request, visitorId)
          const found = yield* find(id, request, Option.none(), visitorId, principal)
          if (found._tag === 'Forbidden') return { _tag: 'Answer', response: refuse(403) } as const
          if (found._tag === 'Navigate') return { _tag: 'Answer', response: eventNavigation(found.location) } as const
          if (found._tag !== 'Restored') return { _tag: 'Answer', response: refuse(410) } as const
          const entry = found.entry
          if (entry.principal !== principal) {
            yield* close(id, entry)
            return { _tag: 'Answer', response: eventNavigation(undefined) } as const
          }
          if (!Security.take(entry.events, limits.eventsPerSecond, limits.eventBurst, Date.now())) {
            return { _tag: 'Answer', response: refuse(429) } as const
          }
          return { _tag: 'Session', entry, request } as const
        })

      // Events: a batch, as JSON, or as multipart when it carries files.
      // Batches are applied in order of their number; a repeat is answered
      // again without being applied twice.
      yield* route.add(
        'POST',
        `/_hyper/${program.name}/s/:id`,
        Effect.gen(function* () {
          const posted = yield* postedSession(limits.maxUploadBytes)
          if (posted._tag === 'Answer') return posted.response
          const { entry, request } = posted
          const isMultipart = (request.headers['content-type'] ?? '').startsWith('multipart/form-data')
          const length = Number(request.headers['content-length'] ?? 0)
          if (!isMultipart && length > limits.maxBodyBytes) return refuse(413)
          let batch: Session.Batch
          if (isMultipart) {
            let json: string | undefined
            const files: Array<File> = []
            let tooMany = false
            yield* request.multipartStream.pipe(
              Stream.runForEach(part =>
                Multipart.isField(part)
                  ? Effect.sync(() => {
                      if (part.key === 'b') json = part.value
                    })
                  : Multipart.isFile(part) && part.key === 'f'
                    ? files.length >= limits.maxUploadFiles
                      ? Effect.sync(() => {
                          tooMany = true
                        })
                      : part.contentEffect.pipe(
                          Effect.map(bytes => {
                            files.push(new File([new Uint8Array(bytes)], part.name, { type: part.contentType }))
                          }),
                        )
                    : Effect.void,
              ),
              Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limits.maxUploadBytes)),
              // Room for the batch and one file too many, which the count
              // above answers with 413.
              Effect.provideService(Multipart.MaxParts, limits.maxUploadFiles + 2),
              Effect.provideService(Multipart.MaxFileSize, ByteSize.bytes(limits.maxUploadBytes)),
            )
            if (tooMany) return refuse(413)
            if (json === undefined || json.length > limits.maxBodyBytes) return refuse(400)
            const decoded = yield* decodeBatchString(json)
            // A batch that names a file it does not carry is refused (400).
            const b = yield* Effect.try({ try: () => withFiles(decoded.b, files), catch: error => error })
            batch = { i: decoded.i, b: b as Session.Batch['b'] }
          } else {
            const decoded = yield* request.json.pipe(
              Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limits.maxBodyBytes)),
              Effect.flatMap(decodeBatch),
            )
            batch = decoded as unknown as Session.Batch
          }
          if (batch.b.length > limits.maxBatchEvents) return refuse(413)
          yield* entry.session.receive(batch)
          if (durableEvents) yield* saveSnapshot(entry)
          entry.lastSeen = Date.now()
          return refuse(204)
        }).pipe(Effect.catch(() => Effect.succeed(refuse(400)))),
      )

      // Navigation within the session (`onUrlChange`): the page posts the
      // URL it went to. 204: the session took it; `{ load }`: load a page.
      yield* route.add(
        'POST',
        `/_hyper/${program.name}/s/:id${NAVIGATE_PATH}`,
        Effect.gen(function* () {
          const posted = yield* postedSession(limits.maxBodyBytes)
          if (posted._tag === 'Answer') {
            // A navigation that finds no session loads the page.
            return posted.response.status === 410 ? refuse(410) : posted.response
          }
          const { entry, request } = posted
          const { u } = yield* request.json.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limits.maxBodyBytes)),
            Effect.flatMap(decodeNavigation),
          )
          // A path of this origin only; anything else is not a navigation.
          if (!u.startsWith('/') || u.startsWith('//')) return refuse(400)
          const load = (location: string) => HttpServerResponse.jsonUnsafe({ load: location })
          const onUrlChange = program.onUrlChange
          const target = pageRequest(new URL(u, 'http://localhost'), entry.visitorId, request)
          if (onUrlChange === undefined || Option.isNone(target)) return load(u)
          const changed = yield* onUrlChange(target.value).pipe(
            Effect.provideContext(services),
            Effect.map(props => ({ _tag: 'Props' as const, props })),
            Effect.catchTags({
              PageNotFound: () => Effect.succeed({ _tag: 'Load' as const, location: u }),
              PageRedirect: ({ location }) => Effect.succeed({ _tag: 'Load' as const, location }),
            }),
          )
          if (changed._tag === 'Load') return load(changed.location)
          entry.session.setProps(changed.props, target.value)
          entry.lastSeen = Date.now()
          return refuse(204)
        }).pipe(Effect.catch(() => Effect.succeed(refuse(400)))),
      )

      // Close sessions nobody is connected to, and forget their snapshots.
      // Pages whose stream never connected go sooner. Live sessions keep
      // their snapshot younger than its TTL, and full page buckets go.
      yield* Effect.gen(function* () {
        const now = Date.now()
        for (const [id, entry] of sessions) {
          const timeout = entry.everConnected ? idleTimeout : unconnectedTimeout
          if (entry.connections === 0 && now - entry.lastSeen > timeout) {
            yield* close(id, entry)
          } else if (entry.connections > 0 && now - entry.snapshotAt > snapshotTtl / 2) {
            yield* saveSnapshot(entry)
          }
        }
        for (const [address, bucket] of clients) {
          if (Security.isRefilled(bucket, limits.pagesPerSecond, limits.pageBurst, now)) {
            clients.delete(address)
          }
        }
      }).pipe(
        Effect.delay('10 seconds'),
        Effect.forever,
        Effect.forkScoped,
      )
      return { routes, drain }
    })
}

/** `GET /_hyper/metrics` (JSON) and `POST /_hyper/metrics/reset`. Opt-in: it
 *  exposes load and memory figures, so mount it only where that is fine. */
export const metricsRoutes = Layer.mergeAll(
  HttpRouter.add(
    'GET',
    '/_hyper/metrics',
    Effect.sync(() =>
      HttpServerResponse.text(JSON.stringify(Metrics.snapshot()), {
        contentType: 'application/json',
      }),
    ),
  ),
  HttpRouter.add(
    'POST',
    '/_hyper/metrics/reset',
    Effect.sync(() => {
      Metrics.reset()
      return HttpServerResponse.empty({ status: 204 })
    }),
  ),
  // A CPU profile of the running server (`.cpuprofile` JSON), for load tests.
  HttpRouter.add(
    'POST',
    '/_hyper/metrics/profile',
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const seconds = Number(new URL(request.url, 'http://localhost').searchParams.get('seconds') ?? 5)
      const profile = yield* Effect.promise(() => Metrics.captureProfile(seconds * 1000))
      return HttpServerResponse.text(profile, { contentType: 'application/json' })
    }),
  ),
)
