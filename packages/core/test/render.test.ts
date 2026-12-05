import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { HtmlServer } from 'effect/ui/html'

import type { PageRequest } from '../src/page'
import * as Session from '../src/session'

import { definition, initial, update, view } from './fixtures/greeter'

/* The remote host serializes the tree as Effect UI's own server renderer
   does; it only adds what the client needs (`data-eui-*`). */

const request: PageRequest = { url: new URL('http://localhost/'), params: {}, visitorId: 'v', cookies: {}, headers: {} }

/** The greeter, starting from a Model full of markup. */
const Tricky = definition.make({
  init: () => ({
    ...initial,
    name: 'Quotes " and <tags> & ampersands',
    greetings: ['<b>bold</b>', "it's", 'a & b'],
    serverTime: '<script>alert(1)</script>',
  }),
  update,
  view,
})

/** The root's markup without what the remote host adds for the client. */
const withoutClientAttributes = (html: string) =>
  html
    .replace(/^<div id="hyper-root-listeners"[^>]*><\/div>/, '')
    .replace(/^<div id="hyper-root">([\s\S]*)<\/div>$/, '$1')
    .replace(/ data-eui-[a-z]+="[^"]*"/g, '')
    .replace(/ data-preserve-attr="[^"]*"/g, '')

describe('render', () => {
  it.live('serializes what Effect UI’s server renderer produces', () =>
    Effect.gen(function* () {
      const session = yield* Session.make(Tricky, 'render', { props: {}, request })
      const remote = withoutClientAttributes(session.html())
      yield* session.close
      const server = yield* HtmlServer.renderToHtml(Tricky, {})
      // Less the hydration markers around each instance, which a remote host
      // does not need.
      assert.strictEqual(remote, server.html.replace(/<!--[[\]][^>]*-->/g, ''))
      assert.include(remote, 'Quotes &quot; and &lt;tags&gt; &amp; ampersands')
      assert.include(remote, '<li>&lt;b&gt;bold&lt;/b&gt;</li>')
    }),
  )
})
