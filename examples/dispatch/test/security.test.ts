import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { Head, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { type DefaultTreeAdapterMap, parse, parseFragment } from 'parse5'

import * as Hyper from '@hyper-effect/core'
import {
  type Handler,
  type Page,
  nodeOf,
  openPage,
  openStream,
  payloads,
  postBatch,
  postEvent,
  readUntil,
  serve,
} from '@hyper-effect/core/testing'

import * as Board from '@/app/dispatch/board'
import * as Incident from '@/app/dispatch/incident'
import { IncidentMap, MUNICH } from '@/app/dispatch/map'
import { IncidentStore } from '@/app/dispatch/store'
import * as Greeter from '@/app/greeter'

import { buildShared, rootOf, services, signIn } from './helpers'

/* The app-level half of experiment 2: user content in every Dispatch page
   and the crease map, Datastar attributes, and what a page can post. The
   HTTP attacks on sessions live in packages/core/test/security.test.ts. */

const hostile = `"><script>alert(1)</script><img src=x onerror=alert(2)> $evil @post('/x') {{x}}`

type Node = DefaultTreeAdapterMap['node']

/** Element names and inline handler attributes, as a browser parses them. */
const scan = (root: Node) => {
  const elements: Array<string> = []
  const handlers: Array<string> = []
  const walk = (node: Node) => {
    if ('tagName' in node) {
      elements.push(node.tagName)
      for (const { name } of node.attrs) if (name.startsWith('on')) handlers.push(name)
    }
    if ('childNodes' in node) node.childNodes.forEach(walk)
    if ('content' in node) walk(node.content)
  }
  walk(root)
  return { elements, handlers }
}

const textOf = (node: Node): string =>
  '#text' === node.nodeName && 'value' in node ? node.value : 'childNodes' in node ? node.childNodes.map(textOf).join('') : ''

const findElement = (node: Node, tagName: string): Node | undefined => {
  if ('tagName' in node && node.tagName === tagName) return node
  if (!('childNodes' in node)) return undefined
  for (const child of node.childNodes) {
    const found = findElement(child, tagName)
    if (found !== undefined) return found
  }
  return undefined
}

const decodeAttribute = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

describe('markup injection', () => {
  const Message = UiSchema.TaggedEnum({ ClickedLabel: { label: S.String }, Ignored: {} })

  // User content in a title, an attribute, a data attribute, text, a
  // handler's Message, a controlled value and the crease map's markers.
  const Echo = Html.component({
    name: 'Echo',
    model: S.Struct({ label: S.String }),
    message: Message,
  }).make({
    init: () => ({ label: hostile }),
    update: ($, message) => (message._tag === 'ClickedLabel' ? $.evolve({ label: message.label }) : $.model),
    head: $ => [Head.title($.model.label)],
    view: (h, model) =>
      h.div.attrs({ title: model.label, 'data-label': model.label }).children(
        h.p.children(model.label),
        h.button.on('click', Message.ClickedLabel({ label: model.label })).children(model.label),
        h.input
          .attr('id', 'field')
          .value(model.label)
          .on('input', ({ value }) => Message.ClickedLabel({ label: value })),
        IncidentMap(h, {
          id: 'map',
          className: 'block',
          markers: [
            {
              id: model.label,
              title: model.label,
              severity: 'low',
              status: 'open',
              location: { longitude: 0, latitude: 0 },
              assignee: null,
              createdAt: 0,
              comments: [],
            },
          ],
          selectedId: null,
          draft: null,
          viewport: MUNICH,
          mode: 'view',
          toMessage: () => Message.Ignored(),
        }),
      ),
  })

  const checkPage = (html: string) => {
    // Parse the output the way a browser would: the hostile text must only
    // ever be text or an attribute value.
    const { elements, handlers } = scan(parseFragment(rootOf(html)))
    assert.notInclude(elements, 'script')
    assert.notInclude(elements, 'img')
    assert.deepStrictEqual(handlers, [])
    // What the client acts on names events and options only: handlers and
    // their Messages stay on the server.
    const events = [...html.matchAll(/data-eui-on="([^"]*)"/g)].map(match => match[1] ?? '')
    assert.isNotEmpty(events)
    for (const value of events) {
      const parsed: unknown = JSON.parse(decodeAttribute(value))
      assert.isObject(parsed)
      assert.notInclude(value, 'evil')
      assert.notInclude(value, 'alert')
    }
    // Datastar evaluates no expression of the page's.
    assert.notMatch(html, /\sdata-(on|bind|attr|text|effect|computed|signals)[:=-]/)
  }

  it('escapes user content everywhere and keeps it out of what the client runs', async () => {
    const server = serve(Hyper.page({ name: 'echo', component: Echo, props: () => Effect.succeed({}) }))
    try {
      const page = await openPage(server.handler, '/')
      checkPage(page.html)
      // The title survives as text, whole.
      const title = findElement(parse(page.html), 'title')
      assert.strictEqual(title === undefined ? undefined : textOf(title), hostile)
      // The controlled value travels as data, not markup.
      const field = page.html.match(/<input[^>]*id="field"[^>]*>/)?.[0] ?? ''
      const props = JSON.parse(decodeAttribute(field.match(/data-eui-props="([^"]*)"/)?.[1] ?? '{}')) as { value?: string }
      assert.strictEqual(props.value, hostile)
    } finally {
      await server.dispose()
    }
  })

  it('escapes an incident reported with markup on the board and its page', async () => {
    const shared = await buildShared(
      services([{ title: hostile, severity: 'high', location: { longitude: 11.5, latitude: 48.1 } }]),
    )
    const board = serve(Board.page, {}, undefined, shared.layer)
    const incident = serve(Incident.page, { path: '/incidents/:id' }, undefined, shared.layer)
    try {
      const cookie = await signIn('Test 1')
      const boardPage = await openPage(board.handler, '/', cookie)
      assert.include(boardPage.html, 'INC-108')
      checkPage(boardPage.html)
      const incidentPage = await openPage(incident.handler, '/incidents/INC-108', cookie)
      checkPage(incidentPage.html)
      const heading = findElement(parseFragment(rootOf(incidentPage.html)), 'h1')
      assert.strictEqual(heading === undefined ? undefined : textOf(heading), hostile)
    } finally {
      await board.dispose()
      await incident.dispose()
      await shared.close()
    }
  })
})

describe('Datastar plugin collisions', () => {
  // Attributes Datastar evaluates as code; only the ones hyper-effect emits
  // may appear in rendered pages. Its own plugins are `eui-*`.
  const PLUGINS = [
    'attr', 'bind', 'class', 'computed', 'effect', 'ignore', 'ignore-morph', 'indicator', 'init',
    'json-signals', 'on', 'on-intersect', 'on-interval', 'on-signal-patch', 'on-signal-patch-filter',
    'preserve-attr', 'ref', 'show', 'signals', 'style', 'text', 'animate', 'custom-validity',
    'match-media', 'on-raf', 'on-resize', 'persist', 'query-string', 'replace-url',
    'scroll-into-view', 'view-transition',
  ]
  const EMITTED = new Set(['preserve-attr', 'ignore-morph'])

  it('rendered pages use no Datastar attribute hyper-effect did not emit', async () => {
    const shared = await buildShared(services())
    const servers = [
      [serve(Greeter.page), '/'],
      [serve(Board.page, {}, undefined, shared.layer), '/'],
      [serve(Incident.page, { path: '/incidents/:id' }, undefined, shared.layer), '/incidents/INC-101'],
    ] as const
    try {
      const cookie = await signIn('Test 1')
      const collisions = new Set<string>()
      for (const [server, path] of servers) {
        const { html, response } = await openPage(server.handler, path, cookie)
        assert.strictEqual(response.status, 200)
        for (const [, name] of html.matchAll(/\sdata-([a-z0-9-]+)[:=\s>_]/g)) {
          const base = (name ?? '').replace(/__.*$/, '')
          if (PLUGINS.includes(base) && !EMITTED.has(base)) collisions.add(base)
        }
      }
      assert.deepStrictEqual([...collisions], [])
    } finally {
      for (const [server] of servers) await server.dispose()
      await shared.close()
    }
  })
})

describe('what a page can post', () => {
  /** The `data-eui-n` of the button labelled `label`. */
  const buttonOf = (html: string, label: string): number => {
    const tag = html.slice(0, html.indexOf(`>${label}</button>`)).split('<button').at(-1) ?? ''
    return Number(tag.match(/data-eui-n="(\d+)"/)?.[1])
  }

  /** The stream's first flush: the whole root, then its commands. */
  const firstFlush = async (handler: Handler, page: Page) =>
    readUntil(await openStream(handler, page), 'event: datastar-eui-commands')

  it('only events the current page handles reach update, each batch once', async () => {
    const shared = await buildShared(services())
    const server = serve(Board.page, {}, undefined, shared.layer)
    const version = () => shared.run(Effect.flatMap(IncidentStore, store => store.current)).then(state => state.version)
    try {
      const page = await openPage(server.handler, '/', await signIn('Test 1'))
      // Rows of open incidents: a click on any of them selects it.
      const [row, ...others] = ['INC-101', 'INC-103', 'INC-104', 'INC-107'].map(id =>
        nodeOf(page.html, new RegExp(`id="row-${id}"`)),
      ) as [number, number, number, number]
      const before = await version()

      // Forged events: one the row doesn't handle, clicks with payloads the
      // browser never sends, an element that doesn't exist, ids that can't
      // be one. The batch is accepted and every event dropped.
      const forged = await postBatch(server.handler, page, 1, [
        { n: row, e: 'submit', p: payloads.submit() },
        { n: others[0], e: 'click', p: { button: 'left' } },
        { n: others[1], e: 'click', p: { ...payloads.click, extra: { a: { b: { c: 1 } } } } },
        { n: String(others[2]), e: 'click', p: payloads.click },
        { n: 999_999, e: 'click', p: payloads.click },
        { n: 0, e: 'click', p: payloads.click },
        { e: 'click', p: payloads.click },
      ])
      assert.strictEqual(forged.status, 204)
      // Nothing is selected, so the page offers no Take it.
      assert.notInclude(await firstFlush(server.handler, page), 'Take it')

      // A real click selects INC-101. Its batch posted again (a retry) is
      // not applied twice: a second click would deselect it.
      const click = [{ n: row, e: 'click', p: payloads.click }]
      assert.strictEqual((await postBatch(server.handler, page, 2, click)).status, 204)
      assert.strictEqual((await postBatch(server.handler, page, 2, click)).status, 204)
      const selected = await firstFlush(server.handler, page)
      assert.include(selected, 'Take it')

      // Take it changes the store once.
      const take = buttonOf(selected, 'Take it')
      assert.strictEqual((await postBatch(server.handler, page, 3, [{ n: take, e: 'click', p: payloads.click }])).status, 204)
      const taken = await shared.run(Effect.flatMap(IncidentStore, store => store.find('INC-101')))
      assert.strictEqual(taken.status, 'assigned')
      assert.strictEqual(taken.assignee, 'Test 1')
      const after = await version()
      assert.notStrictEqual(after, before)

      // The button is gone: a click on it now changes nothing.
      assert.strictEqual((await postBatch(server.handler, page, 4, [{ n: take, e: 'click', p: payloads.click }])).status, 204)
      assert.strictEqual(await version(), after)
    } finally {
      await server.dispose()
      await shared.close()
    }
  })

  it('refuses malformed batches and posts from elsewhere', async () => {
    const server = serve(Greeter.page)
    try {
      const page = await openPage(server.handler, '/')
      const other = await openPage(server.handler, '/')
      const increment = nodeOf(page.html, /aria-label="Increment"/)
      const click = [{ n: increment, e: 'click', p: payloads.click }]
      // No batch number, a number that can't be one, not JSON.
      assert.strictEqual((await postEvent(server.handler, page, { b: click })).status, 400)
      assert.strictEqual((await postEvent(server.handler, page, { i: 0, b: click })).status, 400)
      assert.strictEqual((await postEvent(server.handler, page, 'not json')).status, 400)
      // Not a Datastar request, another visitor's session.
      assert.strictEqual((await postBatch(server.handler, page, 1, click, { 'datastar-request': 'false' })).status, 403)
      assert.strictEqual((await postBatch(server.handler, { ...page, cookie: other.cookie }, 1, click)).status, 403)
      // None of them counted: one real click makes 1.
      assert.strictEqual((await postBatch(server.handler, page, 1, click)).status, 204)
      assert.include(await readUntil(await openStream(server.handler, page), 'title "'), 'title "hyper-effect (1)"')
    } finally {
      await server.dispose()
    }
  })
})
