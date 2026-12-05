import { afterAll, assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { page as makePage, PageNotFound } from '../src/page'
import {
  makeStore,
  nodeOf,
  openPage,
  openStream,
  payloads,
  postBatch,
  postEvent,
  readUntil,
  serve,
  waitForSnapshot,
} from '../src/testing'

import { countOn, increment, named } from './fixtures/greeter'

/** One shared store, so a second handler can play "the server after a
 *  restart" (or another node). */
const store = makeStore()
const greeter = named('greeter')
const first = serve(greeter, {}, store)
afterAll(() => first.dispose())

/** Reads a stream's SSE events one at a time. */
const eventsOf = (response: Response) => {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const next = async (): Promise<string> => {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read()
      if (done) throw new Error('stream ended')
      buffer += decoder.decode(value, { stream: true })
    }
    const at = buffer.indexOf('\n\n')
    const event = buffer.slice(0, at)
    buffer = buffer.slice(at + 2)
    return event
  }
  /** The next morph, skipping acks and other events. */
  const nextPatch = async (): Promise<string> => {
    const event = await next()
    return event.startsWith('event: datastar-eui-patch') ? event : nextPatch()
  }
  return { next, nextPatch, close: () => reader.cancel() }
}

describe('http', () => {
  it('serves a complete page that works without JavaScript', async () => {
    const { response, html, sessionId, cookie } = await openPage(first.handler)
    assert.strictEqual(response.status, 200)
    assert.include(response.headers.get('content-type') ?? '', 'text/html')
    assert.include(html, '<title id="hyper-title">hyper-effect (0)</title>')
    // The client opens the session's stream and posts to its endpoint.
    assert.include(html, `data-hyper-stream="/_hyper/greeter/s/${sessionId}/stream?u=%2F"`)
    assert.include(html, `data-hyper-endpoint="/_hyper/greeter/s/${sessionId}"`)
    assert.match(html, /<div id="hyper-root"><main>/)
    assert.include(html, 'data-eui-on="{&quot;click&quot;:{}}"')
    assert.include(html, 'Save greeting')
    assert.isNotEmpty(sessionId)
    assert.match(cookie, /^hyper-visitor=[0-9a-f-]{36}$/)
  })

  it('applies posted events and streams the morph', async () => {
    const page = await openPage(first.handler)
    const post = await postEvent(first.handler, page, increment(page.html, 1))
    assert.strictEqual(post.status, 204)

    const stream = await openStream(first.handler, page)
    assert.include(stream.headers.get('content-type') ?? '', 'text/event-stream')
    const events = await readUntil(stream, 'data: title')
    assert.include(events, 'event: datastar-eui-patch')
    assert.match(events, /data: elements .*<div id="hyper-root">/)
    assert.include(events, '<span id="count" data-eui-n="4">1</span>')
    assert.include(events, 'event: datastar-eui-commands\ndata: ack 1\ndata: title "hyper-effect (1)"')
  })

  it('rejects malformed events and unknown sessions', async () => {
    const page = await openPage(first.handler)
    const malformed = await postEvent(first.handler, page, { nonsense: true })
    assert.strictEqual(malformed.status, 400)
    const unnumbered = await postEvent(first.handler, page, { i: 0, b: [] })
    assert.strictEqual(unnumbered.status, 400)

    const unknown = await postEvent(
      first.handler,
      { ...page, sessionId: crypto.randomUUID() },
      increment(page.html, 1),
    )
    assert.strictEqual(unknown.status, 410)
  })

  it('restores a session from its snapshot after a restart', async () => {
    const page = await openPage(first.handler)
    await postEvent(first.handler, page, increment(page.html, 1))
    await postEvent(first.handler, page, increment(page.html, 2))
    await waitForSnapshot(store, page)

    // A new server instance (or another node) sharing the store.
    const restarted = serve(greeter, {}, store)
    try {
      const post = await postEvent(restarted.handler, page, increment(page.html, 3))
      assert.strictEqual(post.status, 204)
      assert.strictEqual(await countOn(restarted.handler, page), 3)
    } finally {
      await restarted.dispose()
    }
  })

  it('answers 404 when props fail with PageNotFound', async () => {
    const Id = S.Struct({ id: S.String })
    const Item = Html.component({ name: 'Item', props: Id, model: Id, message: UiSchema.TaggedEnum({ Noop: {} }) }).make({
      init: $ => ({ id: $.props.id }),
      update: { Noop: $ => $.model },
      view: (h, model) => h.p.children(`Item ${model.id}`),
    })
    const items = makePage({
      name: 'item',
      component: Item,
      props: ({ params }) =>
        params['id'] === 'known' ? Effect.succeed({ id: params['id'] }) : Effect.fail(new PageNotFound()),
    })
    const served = serve(items, { path: '/items/:id' })
    try {
      const found = await openPage(served.handler, '/items/known')
      assert.strictEqual(found.response.status, 200)
      assert.include(found.html, 'Item known')
      const missing = await served.handler(new Request('http://localhost/items/other'))
      assert.strictEqual(missing.status, 404)
    } finally {
      await served.dispose()
    }
  })
})

/* From the removed regions: the remote host sends what changed, each change
   as the nearest element the browser can find. */

describe('patches on the stream', () => {
  const Row = S.Struct({ id: S.String, label: S.String })
  const Message = UiSchema.TaggedEnum({ Renamed: { id: S.String } })
  const List = Html.component({ name: 'List', model: S.Struct({ rows: S.Array(Row) }), message: Message }).make({
    init: () => ({
      rows: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
        { id: 'c', label: 'C' },
      ],
    }),
    update: {
      Renamed: ($, { id }) =>
        $.evolve({ rows: $.model.rows.map(row => (row.id === id ? { ...row, label: `${row.label}2` } : row)) }),
    },
    view: (h, model) =>
      h.main.children(
        h.h1.children('List'),
        h.ul
          .attr('id', 'list')
          .children(
            model.rows.map(row =>
              h.li.key(row.id).attr('id', `item-${row.id}`).on('click', Message.Renamed({ id: row.id })).children(row.label),
            ),
          ),
      ),
  })
  const server = serve(makePage({ name: 'list', component: List, props: () => Effect.succeed({}) }))
  afterAll(() => server.dispose())

  it('send the whole page first, then one changed row, not the list around it', async () => {
    const page = await openPage(server.handler)
    const events = eventsOf(await openStream(server.handler, page))
    try {
      const initial = await events.nextPatch()
      assert.include(initial, 'id="hyper-root"')
      assert.include(initial, 'id="list"')

      const b = nodeOf(page.html, /id="item-b"/)
      assert.strictEqual(
        (await postBatch(server.handler, page, 1, [{ n: b, e: 'click', p: payloads.click }])).status,
        204,
      )
      const row = await events.nextPatch()
      assert.include(row, `data: selector [data-eui-n="${b}"]`)
      assert.include(row, `<li id="item-b" data-eui-n="${b}"`)
      assert.include(row, '>B2</li>')
      assert.notInclude(row, 'id="list"')
      assert.notInclude(row, 'item-a')
      assert.notInclude(row, 'hyper-root')
      // The title did not change, so it is not sent again.
      const commands = await events.next()
      assert.include(commands, 'event: datastar-eui-commands')
      assert.notInclude(commands, 'data: title')
    } finally {
      await events.close()
    }
  })
})
