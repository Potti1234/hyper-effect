import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html, HtmlServer } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { openPage, serve } from '@hyper-effect/core/testing'

import { Input } from '@/crease/ui/input'

import * as Board from '@/app/dispatch/board'
import * as Greeter from '@/app/greeter'
import { header } from '@/app/dispatch/layout'

import { services, signIn } from './helpers'

/* The crease Effect UI components the app uses, rendered by the server's
   remote host: their markup and classes survive, and what only a browser
   can do (events, controlled values, mounts) travels as data-eui-* data. */

const tagOf = (html: string, pattern: RegExp): string => {
  const tag = (html.match(/<[a-z][^>]*>/g) ?? []).find(candidate => pattern.test(candidate))
  if (tag === undefined) throw new Error(`No tag matches ${pattern}`)
  return tag
}

const events = (tag: string): unknown => JSON.parse((tag.match(/data-eui-on="([^"]*)"/)?.[1] ?? '{}').replace(/&quot;/g, '"'))

describe('crease on the server', () => {
  it('shows each on-duty callsign once when it has multiple sessions', async () => {
    const Header = Html.component({
      name: 'PresenceHeader',
      model: S.Null,
      message: S.Never,
    }).make({
      init: () => null,
      update: $ => $.model,
      view: h => header(h, { me: 'Observer', online: ['One', 'One', 'Two', 'One', 'Observer', 'Observer'] }),
    })
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Header, {}))
    assert.lengthOf(html.match(/>One</g) ?? [], 1)
    assert.lengthOf(html.match(/>Observer</g) ?? [], 1)
    assert.notInclude(html, 'more</span>')
  })

  it('renders crease components with their events as data', async () => {
    const server = serve(Greeter.page)
    try {
      const page = await openPage(server.handler, '/')
      assert.strictEqual(page.response.status, 200)
      assert.include(page.html, '<title id="hyper-title">hyper-effect (0)</title>')
      // crease classes survive server rendering
      assert.include(page.html, 'data-slot="card"')
      assert.include(page.html, 'bg-card')
      // Handlers stay on the server; the element only lists its events.
      assert.deepStrictEqual(events(tagOf(page.html, /aria-label="Increment"/)), { click: {} })
      assert.deepStrictEqual(events(tagOf(page.html, /<form /)), { submit: { preventDefault: true } })
      // The name field: labelled, listening to input, its value a controlled prop.
      const name = tagOf(page.html, /id="name"/)
      assert.include(page.html, 'for="name"')
      assert.deepStrictEqual(events(name), { input: {} })
      assert.include(name, 'data-eui-props="{&quot;value&quot;:&quot;&quot;}"')
      assert.notInclude(page.html, 'onclick')
    } finally {
      await server.dispose()
    }
  })

  it('renders a crease input with its label and value', async () => {
    const Message = UiSchema.TaggedEnum({ ChangedEmail: { email: S.String } })
    const EmailField = Html.component({
      name: 'EmailField',
      model: S.Struct({ email: S.String }),
      message: Message,
    }).make({
      init: () => ({ email: 'a@b.c' }),
      update: ($, { email }) => $.evolve({ email }),
      view: (h, model) =>
        Input(h, {
          id: 'email',
          label: 'Email',
          props: { value: model.email },
          onUpdate: ({ value }) => Message.ChangedEmail({ email: value }),
        }),
    })
    const server = serve(Hyper.page({ name: 'email', component: EmailField, props: () => Effect.succeed({}) }))
    try {
      const page = await openPage(server.handler, '/')
      assert.include(page.html, 'for="email"')
      assert.include(tagOf(page.html, /id="email"/), 'value="a@b.c"')
    } finally {
      await server.dispose()
    }
  })

  it("renders the board's crease components, with the map as a mount", async () => {
    const server = serve(Board.page, {}, undefined, services())
    try {
      const page = await openPage(server.handler, '/', await signIn('Test 1'))
      assert.strictEqual(page.response.status, 200)
      for (const slot of ['card', 'button', 'badge', 'input', 'toggle-group', 'toggle-group-item', 'map', 'map-marker']) {
        assert.include(page.html, `data-slot="${slot}"`)
      }
      // MapLibre runs in the browser: the map element names its mount, and
      // morphs leave the canvas MapLibre draws into alone.
      assert.include(tagOf(page.html, /data-slot="map"/), 'MountCreaseMap')
      assert.include(tagOf(page.html, /data-slot="map-canvas"/), 'data-ignore-morph')
      assert.include(tagOf(page.html, /aria-label="INC-101: Traffic light outage at Stachus"/), 'data-slot="map-marker"')
    } finally {
      await server.dispose()
    }
  })
})
