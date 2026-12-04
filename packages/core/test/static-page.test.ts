import { afterAll, assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { Html } from 'effect/ui/html'

import { page } from '../src/page'
import { openPage, serve } from '../src/testing'

/* A page whose component has no messages (`Schema.Never`) is a page too:
   `page` infers the Message type, so this typechecks. */

const Static = Html.component({ name: 'Static', model: S.Struct({}), message: S.Never }).make({
  init: () => ({}),
  update: $ => $.model,
  view: h => h.p.attr('id', 'hello').children('Hello'),
})

const server = serve(page({ name: 'static', component: Static, props: () => Effect.succeed({}) }))
afterAll(() => server.dispose())

describe('a page without messages', () => {
  it('renders', async () => {
    const opened = await openPage(server.handler)
    assert.include(opened.html, '<p id="hello">Hello</p>')
  })
})
