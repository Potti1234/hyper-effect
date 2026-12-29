import { Context, Data, Effect, Layer, Schema, type Stream } from 'effect'
import { Command, Component } from 'effect/ui'

/** The request a page is rendered for: the full URL, the path parameters
 *  matched by the page's path pattern, a stable id for the browser (an
 *  HttpOnly cookie hyper-effect sets on the first visit), and the request's
 *  cookies and headers, for authentication.
 *
 *  `props` also runs when a session is restored or recreated from its URL
 *  (after a restart); `cookies` and `headers` are then those of the stream
 *  request that restores it: same browser, same cookies, other headers. */
export type PageRequest = Readonly<{
  url: URL
  params: Readonly<Record<string, string>>
  visitorId: string
  cookies: Readonly<Record<string, string>>
  headers: Readonly<Record<string, string | undefined>>
}>

/** Fail `props` with this to answer the page with 404. */
export class PageNotFound extends Data.TaggedError('PageNotFound')<{}> {}

/** Fail `props` with this to send the browser elsewhere, such as to a login
 *  page. A page GET answers with a redirect (303 by default); a live page
 *  whose session is recreated navigates there. `location` is used as given:
 *  validate it if it carries user input (a `next` parameter, say). */
export class PageRedirect extends Data.TaggedError('PageRedirect')<{
  readonly location: string
  readonly status?: 302 | 303 | 307
}> {}

/** A page: an Effect UI root component whose renderer runs on the server,
 *  one per open page, patched into the browser by Datastar.
 *
 *  - `props` loads what the page needs (from the URL, the database, the
 *    user) before the component mounts. It runs again when a session is
 *    restored, so props always come fresh; the component's own state
 *    (each instance's Model) comes from the snapshot.
 *  - `onUrlChange` keeps the session when the browser moves to another URL
 *    this page serves (a link, back/forward, `Navigation.load`): the new
 *    props replace the old. Without it every URL change loads a page.
 *  - `onEvent` receives the root component's events (its `events` schema),
 *    after the update that emitted them.
 *
 *  Services the component needs (`R`) come from the server's layer. Inside
 *  the page, `PageContext` tells the session's id, its request and whether
 *  a browser is connected, and `Navigation` moves the browser. */
export interface Page<Props, R = never, Events = unknown> {
  /** Names the page's endpoints (`/_hyper/<name>/...`) and snapshots. */
  readonly name: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Model, Message and view types stay the component's own
  readonly component: Component.Members<string, Props, any, any, Events, R, any, any>
  readonly props: (request: PageRequest) => Effect.Effect<Props, PageNotFound | PageRedirect, R>
  /** BCP 47 document language resolved from authenticated props, including prefetches. */
  readonly documentLanguage?: (props: Props) => string | undefined
  readonly onUrlChange?: (
    request: PageRequest,
  ) => Effect.Effect<Props, PageNotFound | PageRedirect, R>
  readonly onEvent?: (event: Events, context: PageContext['Service']) => Effect.Effect<void, never, R>
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any page, whatever its types
export type AnyPage = Page<any, any, any>

/** Builds a page; only here to infer its types. The component's Message
 *  type is inferred too: a component without messages (`Schema.Never`)
 *  isn't assignable to one typed with `any` messages, since `update` takes
 *  them as a parameter. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- inferred from the component; any when it can't be
export const page = <Props, R = never, Events = unknown, Msg = any>(
  page: Omit<Page<Props, R, Events>, 'component'> & {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Model and view types stay the component's own
    readonly component: Component.Members<string, Props, any, Msg, Events, R, any, any>
  },
): Page<Props, R, Events> => page as unknown as Page<Props, R, Events>

/** What a page knows about its own session. */
export class PageContext extends Context.Service<
  PageContext,
  {
    readonly sessionId: string
    /** The request the page was opened (or last navigated) with. */
    readonly request: () => PageRequest
    /** Whether a browser is connected now. */
    readonly isConnected: () => boolean
    /** Whether a browser is connected, now and on every change. A session
     *  outlives its connection by the idle timeout. */
    readonly connected: Stream.Stream<boolean>
  }
>()('@hyper-effect/core/PageContext') {}

/** Moves the browser. `load` goes to another URL: within the session when
 *  the page has `onUrlChange` and serves it, else as a page load. */
export class Navigation extends Context.Service<
  Navigation,
  {
    readonly load: (url: string) => Effect.Effect<void>
    readonly pushUrl: (url: string) => Effect.Effect<void>
    readonly replaceUrl: (url: string) => Effect.Effect<void>
  }
>()('@hyper-effect/core/Navigation') {}

/** `Navigation` as Commands, for `update`: `$.run(PushUrl.make({ url }))`. */
export class PushUrl extends Command.Service<PushUrl>()('hyper-effect/PushUrl', { args: { url: Schema.String } }) {}
export class ReplaceUrl extends Command.Service<ReplaceUrl>()('hyper-effect/ReplaceUrl', { args: { url: Schema.String } }) {}
export class LoadUrl extends Command.Service<LoadUrl>()('hyper-effect/LoadUrl', { args: { url: Schema.String } }) {}

/** The navigation Commands of one session. */
export const navigationCommands = (navigation: Navigation['Service']) =>
  Layer.mergeAll(
    PushUrl.toLayer(({ url }) => navigation.pushUrl(url).pipe(Effect.as(Component.noop))),
    ReplaceUrl.toLayer(({ url }) => navigation.replaceUrl(url).pipe(Effect.as(Component.noop))),
    LoadUrl.toLayer(({ url }) => navigation.load(url).pipe(Effect.as(Component.noop))),
  )

/** What a page needs from the server's layer: its requirements, less the
 *  services each session provides itself. */
export type PageServices<R> = Exclude<R, PageContext | Navigation | PushUrl | ReplaceUrl | LoadUrl>

const segments = (path: string) => path.split('/').filter(part => part !== '')

/** Split the route patterns once when the page is registered. Within each
 * length, declaration order determines the first match. */
export const compilePaths = (patterns: ReadonlyArray<string>) => {
  const routes = new Map<number, string[][]>()
  for (const pattern of patterns) {
    const parts = segments(pattern)
    const group = routes.get(parts.length)
    if (group === undefined) routes.set(parts.length, [parts])
    else group.push(parts)
  }
  return (pathname: string): Readonly<Record<string, string>> | undefined => {
    const parts = segments(pathname)
    const candidates = routes.get(parts.length)
    if (candidates === undefined) return undefined
    next: for (const pattern of candidates) {
      const params: Record<string, string> = {}
      for (const [index, part] of pattern.entries()) {
        const actual = parts[index] ?? ''
        if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(actual)
        else if (part !== actual) continue next
      }
      return params
    }
    return undefined
  }
}
