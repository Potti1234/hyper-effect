import { Effect, Exit, Layer, Scope, Stream } from 'effect'
import { HttpRouter, HttpServer } from 'effect/http'

import { PageContext } from '@hyper-effect/core'

import * as Auth from '@/app/dispatch/auth'
import * as Commands from '@/app/dispatch/commands'
import type { Incident } from '@/app/dispatch/domain'
import { IncidentStore, layer as storeLayer } from '@/app/dispatch/store'

/* What the Dispatch tests share: signing in through the app's own route,
   the app's services with incidents of the test's choosing, and the body of
   a served page next to Effect UI's own server render. */

/** The signed cookie `POST /login` sets for `name`. */
export const signIn = async (name: string): Promise<string> => {
  const auth = HttpRouter.toWebHandler(Auth.routes.pipe(Layer.provide(HttpServer.layerServices)))
  try {
    const response = await auth.handler(
      new Request('http://localhost/login', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', host: 'localhost' },
        body: new URLSearchParams({ name, next: '/' }).toString(),
      }),
    )
    const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
    if (!cookie.startsWith(`${Auth.USER_COOKIE}=`)) throw new Error(`Sign-in failed: ${response.status}`)
    return cookie
  } finally {
    await auth.dispose()
  }
}

/** The in-memory store, its seed plus `incidents` reported by `by`, and the
 *  pages' Commands. */
export const services = (incidents: ReadonlyArray<Pick<Incident, 'title' | 'severity' | 'location'>> = [], by = 'Test') =>
  Commands.layer.pipe(
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const store = yield* IncidentStore
          for (const incident of incidents) yield* store.create(incident, by)
        }),
      ).pipe(Layer.provideMerge(storeLayer)),
    ),
  )

/** The markup inside the page's root element. */
export const rootOf = (html: string): string => {
  const start = html.indexOf('<div id="hyper-root">')
  if (start === -1) throw new Error('No hyper-root in the page')
  const body = html.slice(start + '<div id="hyper-root">'.length)
  return body.slice(0, body.lastIndexOf('</div>'))
}

/** Markup without what only the remote host adds (`data-eui-*` for events,
 *  props and mounts, Datastar's `data-preserve-attr`) and without Effect
 *  UI's hydration comments. */
export const withoutHostData = (html: string): string =>
  html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/ data-eui-[a-z]+="[^"]*"/g, '')
    .replace(/ data-preserve-attr="[^"]*"/g, '')
    .replace(/ data-ignore-morph(?=[ >])/g, '')

/** A session that never connects, for Effect UI's server render: its
 *  Subscriptions don't run there, but the pages' types ask for it. */
export const offline = PageContext.of({
  sessionId: 'render',
  request: () => {
    throw new Error('No request in a server render')
  },
  isConnected: () => false,
  connected: Stream.make(false),
})


/** `layer` built once, so several servers and renders share one store. */
export const buildShared = async <A>(layer: Layer.Layer<A>) => {
  const scope = await Effect.runPromise(Scope.make())
  const context = await Effect.runPromise(Layer.buildWithScope(layer, scope))
  return {
    layer: Layer.succeedContext(context),
    run: <B, E>(effect: Effect.Effect<B, E, A | PageContext>) =>
      Effect.runPromise(effect.pipe(Effect.provideService(PageContext, offline), Effect.provide(context))),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  }
}
