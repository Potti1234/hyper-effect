import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { HtmlServer } from 'effect/ui/html'

import { openPage, serve } from '@hyper-effect/core/testing'

import * as Board from '@/app/dispatch/board'
import * as Incident from '@/app/dispatch/incident'
import { IncidentStore } from '@/app/dispatch/store'
import * as Greeter from '@/app/greeter'

import { buildShared, rootOf, services, signIn, withoutHostData } from './helpers'

/* The production render path: a served page's markup is exactly what
   Effect UI's own server renderer makes of the same component and props,
   less what only the remote host adds for the browser. */

const quoted = {
  title: 'Quotes " and <tags> & ampersands',
  severity: 'high',
  location: { longitude: 11.5, latitude: 48.1 },
} as const

const titleOf = (html: string) => html.match(/<title[^>]*>([^<]*)<\/title>/)?.[1]

describe('production render path', () => {
  it('serializes exactly what Effect UI renders on the server', async () => {
    // One store for both pages and the reference renders.
    const shared = await buildShared(services([quoted]))
    const board = serve(Board.page, {}, undefined, shared.layer)
    const incident = serve(Incident.page, { path: '/incidents/:id' }, undefined, shared.layer)
    try {
      const cookie = await signIn('Test 1')
      const state = await shared.run(Effect.flatMap(IncidentStore, store => store.current))
      const reported = state.incidents.find(item => item.title === quoted.title)!
      const cases = [
        [
          await openPage(board.handler, '/', cookie),
          await shared.run(HtmlServer.renderToHtml(Board.Board, { me: 'Test 1', ...state }, { budget: 0 })),
        ],
        [
          await openPage(incident.handler, `/incidents/${reported.id}`, cookie),
          await shared.run(HtmlServer.renderToHtml(Incident.IncidentPage, { me: 'Test 1', incident: reported }, { budget: 0 })),
        ],
      ] as const
      for (const [page, rendered] of cases) {
        assert.strictEqual(page.response.status, 200)
        assert.strictEqual(withoutHostData(rootOf(page.html)), withoutHostData(rendered.html))
        // The title, escaped as Effect UI escapes it.
        assert.strictEqual(titleOf(page.html), titleOf(rendered.head))
      }
      assert.include(cases[0][0].html, 'Quotes &quot; and &lt;tags&gt; &amp; ampersands')
    } finally {
      await board.dispose()
      await incident.dispose()
      await shared.close()
    }
  })

  it('serializes the greeter as Effect UI does, but for its server clock', async () => {
    const server = serve(Greeter.page)
    try {
      const page = await openPage(server.handler, '/')
      const rendered = await Effect.runPromise(HtmlServer.renderToHtml(Greeter.Greeter, {}, { budget: 0 }))
      // The clock Subscription runs in the session, not in a server render.
      const served = withoutHostData(rootOf(page.html)).replace(/>\d\d:\d\d:\d\d</, '>--:--:--<')
      assert.strictEqual(served, withoutHostData(rendered.html))
      assert.include(page.html, '<title id="hyper-title">hyper-effect (0)</title>')
    } finally {
      await server.dispose()
    }
  })
})
