import { afterAll, assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { type DefaultTreeAdapterMap, parseFragment } from 'parse5'

import * as Metrics from '../src/metrics'
import { page as makePage } from '../src/page'
import { makeStore, openPage, openStream, payloads, postEvent, serve, waitForSnapshot } from '../src/testing'

import { increment, named } from './fixtures/greeter'

/* Experiment 2: every attack here must be refused. */

const secured = named('secure')
const store = makeStore()
const server = serve(secured, { limits: { sessionsPerVisitor: 4 } }, store)
afterAll(() => server.dispose())

describe('session ownership', () => {
  it('refuses events and streams from another browser', async () => {
    const victim = await openPage(server.handler)
    const attacker = await openPage(server.handler)
    const forged = { ...victim, cookie: attacker.cookie }
    assert.strictEqual((await postEvent(server.handler, forged, increment(victim.html, 1))).status, 403)
    assert.strictEqual((await openStream(server.handler, forged)).status, 403)
    // The owner is unaffected.
    assert.strictEqual((await postEvent(server.handler, victim, increment(victim.html, 1))).status, 204)
  })

  it('refuses session requests without the visitor cookie', async () => {
    const page = await openPage(server.handler)
    const anonymous = { ...page, cookie: '' }
    assert.strictEqual((await postEvent(server.handler, anonymous, increment(page.html, 1))).status, 403)
    assert.strictEqual((await openStream(server.handler, anonymous)).status, 403)
  })

  it("never restores another visitor's snapshot", async () => {
    const victim = await openPage(server.handler)
    await postEvent(server.handler, victim, increment(victim.html, 1))
    await waitForSnapshot(store, victim)
    const restarted = serve(secured, {}, store)
    try {
      const attacker = await openPage(restarted.handler)
      const forged = { ...victim, cookie: attacker.cookie }
      assert.strictEqual((await postEvent(restarted.handler, forged, increment(victim.html, 2))).status, 410)
      assert.strictEqual((await openStream(restarted.handler, forged)).status, 403)
      // The victim still gets their session back.
      assert.strictEqual((await postEvent(restarted.handler, victim, increment(victim.html, 2))).status, 204)
    } finally {
      await restarted.dispose()
    }
  })
})

describe('cross-site requests', () => {
  it('refuses posts from another origin', async () => {
    const page = await openPage(server.handler)
    const response = await postEvent(server.handler, page, increment(page.html, 1), {
      origin: 'https://evil.example',
    })
    assert.strictEqual(response.status, 403)
  })

  it('refuses requests Datastar did not send', async () => {
    const page = await openPage(server.handler)
    assert.strictEqual(
      (await postEvent(server.handler, page, increment(page.html, 1), { 'datastar-request': 'false' })).status,
      403,
    )
    assert.strictEqual(
      (await openStream(server.handler, page, { 'datastar-request': 'false' })).status,
      403,
    )
  })
})

describe('resource limits', () => {
  it('refuses oversized bodies and batches with too many events', async () => {
    const page = await openPage(server.handler)
    const huge = JSON.stringify({ ...increment(page.html, 1), padding: 'x'.repeat(64 * 1024) })
    const oversized = await postEvent(server.handler, page, huge, {
      'content-length': String(huge.length),
    })
    assert.include([400, 413], oversized.status)
    const event = increment(page.html, 1).b[0]
    const flooded = await postEvent(server.handler, page, { i: 1, b: Array.from({ length: 65 }, () => event) })
    assert.strictEqual(flooded.status, 413)
  })

  it('rate-limits an event flood per session', async () => {
    const page = await openPage(server.handler)
    const statuses = await Promise.all(
      Array.from({ length: 100 }, (_, i) => postEvent(server.handler, page, increment(page.html, i + 1))),
    ).then(responses => responses.map(response => response.status))
    assert.isAbove(statuses.filter(status => status === 429).length, 0)
    assert.isAbove(statuses.filter(status => status === 204).length, 0)
  })

  it('rejects malformed session ids before any lookup or store access', async () => {
    const page = await openPage(server.handler)
    for (const sessionId of ['..', '..%2F..%2Fsecrets', 'not-a-uuid', 'x'.repeat(300)]) {
      // 400 from the id check, or 404 when URL normalization already routes
      // it elsewhere: either way it never reaches a lookup.
      const response = await postEvent(server.handler, { ...page, sessionId }, increment(page.html, 1))
      assert.include([400, 404], response.status, sessionId)
      const stream = await openStream(server.handler, { ...page, sessionId })
      assert.include([400, 404], stream.status, sessionId)
    }
  })

  it('caps sessions per visitor, closing their oldest', async () => {
    const first = await openPage(server.handler)
    for (let index = 0; index < 6; index += 1) {
      await openPage(server.handler, '/', first.cookie)
    }
    const counts = Metrics.snapshot().programs['secure']
    assert.isDefined(counts)
    // The first page was the oldest of this visitor and has been closed.
    assert.strictEqual((await postEvent(server.handler, first, increment(first.html, 1))).status, 410)
  })
})

describe('markup injection', () => {
  const hostile = `"><script>alert(1)</script><img src=x onerror=alert(2)> $evil @post('/x') {{x}}`

  const Message = UiSchema.TaggedEnum({ ClickedLabel: { label: S.String } })
  const Echo = Html.component({ name: 'Echo', model: S.String, message: Message }).make({
    init: () => hostile,
    update: { ClickedLabel: $ => $.model },
    head: $ => [Head.title($.model)],
    view: (h, model) =>
      h.div
        .attr('title', model)
        .attr('data-label', model)
        .children(
          h.p.children(model),
          h.button.on('click', Message.ClickedLabel({ label: model })).children(model),
          h.input
            .attr('id', 'field')
            .value(model)
            .on('input', ({ value }) => Message.ClickedLabel({ label: value })),
        ),
  })
  const echo = serve(makePage({ name: 'echo', component: Echo, props: () => Effect.succeed({}) }))
  afterAll(() => echo.dispose())

  it('escapes user content everywhere and keeps it out of what the client acts on', async () => {
    const page = await openPage(echo.handler)
    // Parse the output the way a browser would: the hostile text must only
    // ever be text or an attribute value.
    const elements: Array<string> = []
    const handlers: Array<string> = []
    const attributes: Array<Readonly<{ name: string; value: string }>> = []
    const walk = (node: DefaultTreeAdapterMap['node']) => {
      if ('tagName' in node) {
        elements.push(node.tagName)
        for (const attribute of node.attrs) {
          attributes.push(attribute)
          if (attribute.name.startsWith('on')) handlers.push(attribute.name)
        }
      }
      if ('childNodes' in node) node.childNodes.forEach(walk)
    }
    const body = page.html.slice(page.html.indexOf('<body>'))
    walk(parseFragment(body))
    assert.notInclude(elements, 'img')
    // The page's own scripts are in the head.
    assert.notInclude(elements, 'script')
    assert.deepStrictEqual(handlers, [])
    assert.include(page.html, '<title id="hyper-title">"&gt;&lt;script&gt;alert(1)&lt;/script&gt;')
    // No Datastar expressions at all; what the client reads (events, their
    // options, listeners) holds nothing of the content.
    assert.notMatch(page.html, /data-on[:-]/)
    const read = attributes.filter(({ name }) => ['data-eui-on', 'data-eui-listen', 'data-eui-n'].includes(name))
    assert.isNotEmpty(read)
    for (const { value } of read) {
      assert.notInclude(value, 'evil')
      assert.notInclude(value, 'alert')
    }
    // The input's value is data for the client, as JSON.
    const props = attributes.find(({ name }) => name === 'data-eui-props')
    assert.deepStrictEqual(JSON.parse(props?.value ?? '{}'), { value: hostile })
    // And it still works.
    const button = /<button data-eui-n="(\d+)"/.exec(page.html)?.[1]
    assert.isDefined(button)
    const posted = await postEvent(echo.handler, page, { i: 1, b: [{ n: Number(button), e: 'click', p: payloads.click }] })
    assert.strictEqual(posted.status, 204)
  })
})

describe('Datastar plugin collisions', () => {
  // Attributes Datastar evaluates as code; only the ones hyper-effect emits
  // may appear in rendered pages.
  const PLUGINS = [
    'attr', 'bind', 'class', 'computed', 'effect', 'ignore', 'ignore-morph', 'indicator', 'init',
    'json-signals', 'on', 'on-intersect', 'on-interval', 'on-signal-patch', 'on-signal-patch-filter',
    'preserve-attr', 'ref', 'show', 'signals', 'style', 'text', 'animate', 'custom-validity',
    'match-media', 'on-raf', 'on-resize', 'persist', 'query-string', 'replace-url',
    'scroll-into-view', 'view-transition',
  ]
  const EMITTED = new Set(['preserve-attr', 'ignore-morph'])

  it('rendered pages use no Datastar attribute hyper-effect did not emit', async () => {
    const page = await openPage(server.handler)
    const collisions = new Set<string>()
    for (const [, name] of page.html.matchAll(/\sdata-([a-z0-9-]+)[:=\s>_]/g)) {
      const base = (name ?? '').replace(/__.*$/, '')
      if (PLUGINS.includes(base) && !EMITTED.has(base)) collisions.add(base)
    }
    assert.deepStrictEqual([...collisions], [])
  })
})
