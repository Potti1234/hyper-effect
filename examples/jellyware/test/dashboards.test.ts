import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Stream } from 'effect'
import { KeyValueStore } from 'effect/persistence'

import { openPage, serve } from '@hyper-effect/core/testing'
import { Contributions } from '@hyper-effect/jellyware'

import { USER_COOKIE_NAME, cookieValue } from '@/app/auth'
import * as AppBlocks from '@/app/dashboards/app-blocks'
import { type BlockContent, dashboardBlock } from '@/app/dashboards/blocks'
import * as Dashboards from '@/app/dashboards/page'
import * as DashboardStore from '@/app/dashboards/store'
import { SEED_MEMBERS, seed } from '@/app/seed'
import * as Store from '@/app/store'
import type { DashboardDocument } from '@/dashboard/Layout'

/* Dashboards: the app's blocks, and the page over HTTP with blocks
   contributed the way an extension contributes them. The first HTML has
   every block's content that arrives in time; a block whose content is
   late shows as loading, and a block whose type nobody contributes keeps
   its place as an unknown block. */

const NOW = Date.UTC(2026, 10, 24, 12)
const { issues } = seed(NOW)
const ada = SEED_MEMBERS[0]!

describe('dashboards: the app blocks', () => {
  it('counts the open issues assigned to the member', () => {
    const content = AppBlocks.myOpenIssues(issues, ada.id)
    const open = issues.filter(issue => issue.assigneeId === ada.id && issue.status !== 'done' && issue.status !== 'canceled')
    assert.strictEqual(content._tag, 'Stat')
    if (content._tag === 'Stat') assert.strictEqual(content.value, String(open.length))
  })

  it('charts the issues by status, one series per team shown', () => {
    const all = AppBlocks.issuesByStatus(issues, 'all')
    const design = AppBlocks.issuesByStatus(issues, 'DES')
    assert.strictEqual(all._tag, 'Chart')
    if (all._tag !== 'Chart' || design._tag !== 'Chart') return
    assert.deepStrictEqual(all.series.map(series => series.id), ['ENG', 'DES'])
    assert.deepStrictEqual(design.series.map(series => series.id), ['DES'])
    assert.deepStrictEqual(design.series[0]!.values, all.series[1]!.values)
  })

  it('lists the issues updated last, newest first', () => {
    const content = AppBlocks.recentlyUpdated(issues, 'ENG', 3)
    assert.strictEqual(content._tag, 'List')
    if (content._tag !== 'List') return
    assert.strictEqual(content.items.length, 3)
    const newest = [...issues].filter(issue => issue.team === 'ENG').sort((a, b) => b.updatedAt - a.updatedAt)[0]!
    assert.strictEqual(content.items[0]!.href, `/issue/${newest.identifier}`)
  })
})

const hello: BlockContent = { _tag: 'Text', text: 'Hello from an extension' }

/** Blocks as an extension adds them: one with content at once, one whose content never comes. */
const ExtensionBlocks = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* dashboardBlock({
      type: 'test.hello',
      label: 'Hello',
      description: 'Says hello.',
      topic: 'Test',
      icon: 'smile',
      size: { w: 1, h: 1 },
      preview: hello,
      content: () => Stream.make(hello),
    })
    yield* dashboardBlock({
      type: 'test.late',
      label: 'Late',
      description: 'Never has content.',
      topic: 'Test',
      icon: 'clock',
      size: { w: 1, h: 1 },
      preview: hello,
      content: () => Stream.never,
    })
  }),
)

const board: DashboardDocument = {
  id: 'board',
  revision: 1,
  access: 'owner',
  layout: {
    name: 'Board',
    columns: 4,
    items: [
      { id: 'mine', type: 'app.my-open-issues', x: 0, y: 0, w: 1, h: 1, configVersion: 1, config: {} },
      { id: 'hello', type: 'test.hello', x: 1, y: 0, w: 1, h: 1, configVersion: 1, config: {} },
      { id: 'late', type: 'test.late', x: 2, y: 0, w: 1, h: 1, configVersion: 1, config: {} },
      { id: 'gone', type: 'gone.block', x: 3, y: 0, w: 1, h: 1, configVersion: 1, config: {} },
    ],
  },
}

describe('dashboards: the page over HTTP', () => {
  const cookie = `${USER_COOKIE_NAME}=${cookieValue('Ada')}`
  const services = Layer.mergeAll(AppBlocks.layer, ExtensionBlocks).pipe(
    Layer.provideMerge(Layer.mergeAll(Store.layer, Contributions.layer, DashboardStore.layerOn(KeyValueStore.layerMemory, [board]))),
  )
  const served = () => serve(Dashboards.page, { path: Dashboards.PATH, paths: Dashboards.PATHS }, undefined, services)

  it('sends /dashboards to the first dashboard, and answers 404 for an unknown one', async () => {
    const server = served()
    try {
      const first = await server.handler(new Request('http://localhost/dashboards', { headers: { cookie } }))
      assert.include([302, 303, 307], first.status)
      assert.strictEqual(first.headers.get('location'), '/dashboards/board')
      const unknown = await server.handler(new Request('http://localhost/dashboards/nope', { headers: { cookie } }))
      assert.strictEqual(unknown.status, 404)
    } finally {
      await server.dispose()
    }
  })

  it('renders the blocks with the content that came in time, and keeps unknown blocks', async () => {
    const server = served()
    try {
      const page = await openPage(server.handler, '/dashboards/board', cookie)
      assert.strictEqual(page.response.status, 200)
      // The app's block and the contributed one, drawn on the server.
      assert.include(page.html, 'open issues assigned to you')
      assert.include(page.html, 'Hello from an extension')
      // The late block is loading, the one nobody contributes is unknown; both keep their place.
      assert.strictEqual(page.html.match(/aria-busy="true"/g)?.length, 1)
      assert.include(page.html, 'data-block-state="UnknownType"')
      assert.include(page.html, 'data-grid-item="gone"')
      assert.strictEqual(page.html.match(/data-block-state="Ready"/g)?.length, 3)
    } finally {
      await server.dispose()
    }
  })
})
