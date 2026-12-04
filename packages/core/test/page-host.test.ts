import { afterAll, assert, describe, it } from '@effect/vitest'
import { Context, Effect, Exit, Layer, Scope } from 'effect'
import { HttpRouter, HttpServer, HttpServerResponse } from 'effect/http'
import { KeyValueStore } from 'effect/persistence'
import { Head } from 'effect/ui'

import type { Page } from '../src/page'
import { PageHost, PageOwner, pageHost } from '../src/page-host'
import { DATASTAR_PATH } from '../src/server'
import { makeStore, openPage, openStream, postEvent, readUntil } from '../src/testing'

import * as Greeter from './fixtures/greeter'

/* Pages mounted and unmounted while the server runs, through the page host. */

const store = makeStore()
let host: Context.Context<PageHost> | undefined

const server = HttpRouter.toWebHandler(
  Layer.mergeAll(
    // Capture the host, as an extension system would get it. Only the
    // service: the layer's context also holds the layer's own Scope.
    Layer.effectDiscard(
      Effect.map(PageHost, service => {
        host = Context.make(PageHost, service)
      }),
    ).pipe(Layer.provide(pageHost)),
    HttpRouter.add('GET', '/own', HttpServerResponse.text('the app')),
  ).pipe(Layer.provide(HttpServer.layerServices), Layer.provide(Layer.succeedContext(store))),
)
afterAll(() => server.dispose())

const get = (path: string) => server.handler(new Request(`http://localhost${path}`))

/** Mounts `page` in a new scope and returns a function that closes it. */
const mount = async <Props, Events>(page: Page<Props, never, Events>, path: string, owner: string | null = null) => {
  // The host exists once the handler has built its layer, on the first request.
  if (host === undefined) await get('/own')
  const scope = Effect.runSync(Scope.make())
  await Effect.runPromise(
    Effect.flatMap(PageHost, pages => pages.mount(page, { path })).pipe(
      Effect.provideService(PageOwner, owner),
      Effect.provide(host!),
      Effect.provide(store),
      Scope.provide(scope),
    ),
  )
  return () => Effect.runPromise(Scope.close(scope, Exit.void))
}

/** The greeter under `name`, titled `title`: another version of a page. */
const titled = (name: string, title: string) => ({
  ...Greeter.named(name),
  component: Greeter.definition.make({
    init: () => Greeter.initial,
    update: Greeter.update,
    head: () => [Head.title(title)],
    view: Greeter.view,
  }),
})

describe('page host', () => {
  it('serves the app’s own routes first and 404 for paths nobody serves', async () => {
    assert.strictEqual(await (await get('/own')).text(), 'the app')
    assert.strictEqual((await get('/nothing')).status, 404)
    assert.strictEqual((await get(DATASTAR_PATH)).status, 200)
  })

  it('serves a page while it is mounted, and mounts it again after it closed', async () => {
    const close = await mount(Greeter.named('again'), '/again')
    const page = await openPage(server.handler, '/again')
    assert.strictEqual(page.response.status, 200)
    assert.strictEqual(page.program, 'again')
    // Its client bundle too.
    const client = page.html.match(/src="(\/_hyper\/client\/[^"]+)"/)?.[1]
    assert.isDefined(client)
    assert.strictEqual((await get(client!)).status, 200)
    await close()
    assert.strictEqual((await get('/again')).status, 404)

    // A router of the app would throw here: the same routes are added twice.
    const closeAgain = await mount(Greeter.named('again'), '/again')
    assert.strictEqual((await get('/again')).status, 200)
    await closeAgain()
  })

  it('lets a newer page of the same name shadow the older one until it closes', async () => {
    const closeOld = await mount(titled('swap', 'old'), '/swap')
    const closeNew = await mount(titled('swap', 'new'), '/swap')
    assert.include((await openPage(server.handler, '/swap')).html, '>new</title>')
    await closeNew()
    assert.include((await openPage(server.handler, '/swap')).html, '>old</title>')
    await closeOld()
    assert.strictEqual((await get('/swap')).status, 404)
  })

  it('restores an open session under the newer page after the older one closes', async () => {
    const closeOld = await mount(titled('restore', 'first version'), '/restore')
    const page = await openPage(server.handler, '/restore')
    const before = await openStream(server.handler, page)
    const reader = before.body!.getReader()
    const decoder = new TextDecoder()
    let first = ''
    while (!first.includes('first version')) {
      const { value, done } = await reader.read()
      if (done) break
      first += decoder.decode(value, { stream: true })
    }
    assert.include(first, 'first version')
    const closeNew = await mount(titled('restore', 'second version'), '/restore')
    await closeOld()
    // The open stream breaks, so the client reconnects (Datastar does not
    // reopen a stream that ends normally).
    const ending = async (): Promise<string> => {
      try {
        while (!(await reader.read()).done);
        return 'ended'
      } catch {
        return 'broke'
      }
    }
    assert.strictEqual(await ending(), 'broke')
    // The browser reconnects its stream; the new page restores the session.
    const stream = await openStream(server.handler, page)
    assert.strictEqual(stream.status, 200)
    assert.include(await readUntil(stream, 'second version'), 'second version')
    await closeNew()
  })

  it('hands sessions over: the old version cannot overwrite what the new one did', async () => {
    const closeOld = await mount(Greeter.named('handover'), '/handover')
    const page = await openPage(server.handler, '/handover')
    const increment = (i: number) => postEvent(server.handler, page, Greeter.increment(page.html, i))
    assert.strictEqual((await increment(1)).status, 204)
    // The new version takes over while the old one is still mounted.
    const closeNew = await mount(Greeter.named('handover'), '/handover')
    assert.strictEqual((await increment(2)).status, 204)
    const snapshot = () =>
      Effect.runPromise(
        Effect.flatMap(KeyValueStore.KeyValueStore, keyValues => keyValues.get(`hyper/handover/${page.sessionId}`)).pipe(
          Effect.provide(store),
        ),
      )
    const countIn = async () => {
      const state = JSON.parse((await snapshot()) ?? '{}').state ?? {}
      return (Object.values(state)[0] as { count?: number } | undefined)?.count
    }
    // Answered events are in the snapshot (durable events).
    assert.strictEqual(await countIn(), 2)
    // Closing the old version writes nothing over it: it handed its session over.
    await closeOld()
    assert.strictEqual(await countIn(), 2)
    assert.include(await readUntil(await openStream(server.handler, page), 'hyper-effect (2)'), 'hyper-effect (2)')
    await closeNew()
  })

  it('refuses a page whose path another mounted page serves', async () => {
    const close = await mount(Greeter.named('owner'), '/taken')
    const error = await Effect.runPromise(
      Effect.flatMap(PageHost, pages => pages.mount(Greeter.named('intruder'), { path: '/taken' })).pipe(
        Effect.flip,
        Effect.provide(host!),
        Effect.provide(store),
        Effect.scoped,
      ),
    )
    assert.strictEqual(error._tag, 'PageConflict')
    assert.strictEqual(error.page, 'intruder')
    // The page mounted first is still served.
    assert.strictEqual((await openPage(server.handler, '/taken')).program, 'owner')
    await close()
  })

  it('lists the pages it serves, with their paths and owners', async () => {
    const close = await mount(Greeter.named('listed'), '/listed/:id', 'standup')
    const names = await Effect.runPromise(Effect.flatMap(PageHost, pages => pages.names).pipe(Effect.provide(host!)))
    assert.deepStrictEqual(names, ['listed'])
    const pages = await Effect.runPromise(Effect.flatMap(PageHost, hosted => hosted.pages).pipe(Effect.provide(host!)))
    assert.deepStrictEqual(pages, [{ name: 'listed', paths: ['/listed/:id'], owner: 'standup' }])
    await close()
  })
})
