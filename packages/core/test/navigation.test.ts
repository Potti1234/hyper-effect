import { afterAll, assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { LoadUrl, page as makePage, PageNotFound, PageRedirect, PushUrl } from '../src/page'
import { type Handler, nodeOf, openPage, openStream, type Page, payloads, postBatch, readUntil, serve } from '../src/testing'

/* Navigation within a session: `paths` plus `onUrlChange`, and the
   navigation Commands. */

const Props = S.Struct({ name: S.String })
const Message = UiSchema.TaggedEnum({ ClickedPush: {}, ClickedLoad: {}, Clicked: {} })
const Hello = Html.component({
  name: 'Hello',
  props: Props,
  model: S.Struct({ clicks: S.Number }),
  message: Message,
}).make({
  init: () => ({ clicks: 0 }),
  update: {
    ClickedPush: $ => $.run(PushUrl.make({ url: '/hello/pushed' })),
    ClickedLoad: $ => $.run(LoadUrl.make({ url: '/elsewhere' })),
    Clicked: $ => $.evolve({ clicks: $.model.clicks + 1 }),
  },
  view: (h, model) =>
    h.main.children(
      h.p.attr('id', 'hello').children(`Hello, ${h.props.name} (${model.clicks})`),
      h.button.attr('id', 'push').on('click', Message.ClickedPush()).children('push'),
      h.button.attr('id', 'load').on('click', Message.ClickedLoad()).children('load'),
      h.button.attr('id', 'click').on('click', Message.Clicked()).children('click'),
    ),
})

const nameOf = (params: Readonly<Record<string, string>>) => params['name'] ?? 'nobody'

const navigating = makePage({
  name: 'navigating',
  component: Hello,
  props: ({ params }) => Effect.succeed({ name: nameOf(params) }),
  onUrlChange: ({ params }) => {
    const name = nameOf(params)
    if (name === 'missing') return Effect.fail(new PageNotFound())
    if (name === 'elsewhere') return Effect.fail(new PageRedirect({ location: '/login' }))
    return Effect.succeed({ name })
  },
})

const navigate = (handler: Handler, page: Page, u: string) =>
  handler(
    new Request(`http://localhost/_hyper/${page.program}/s/${page.sessionId}/nav`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'datastar-request': 'true', cookie: page.cookie },
      body: JSON.stringify({ u }),
    }),
  )

describe('navigation within a session', () => {
  const server = serve(navigating, { paths: ['/hello/:name'] })
  const { onUrlChange: _, ...withoutUrlChange } = navigating
  const plain = serve({ ...withoutUrlChange, name: 'plain' }, { paths: ['/hello/:name'] })
  afterAll(() => Promise.all([server.dispose(), plain.dispose()]))

  it('serves every pattern as a page and lists them for the page script', async () => {
    const page = await openPage(server.handler, '/hello/bob')
    assert.strictEqual(page.response.status, 200)
    assert.include(page.html, 'Hello, bob (0)')
    assert.include(page.html, 'data-hyper-paths="[&quot;/&quot;,&quot;/hello/:name&quot;]"')
  })

  it('turns a URL of the page into new props for the same session, keeping its state', async () => {
    const page = await openPage(server.handler)
    const click = nodeOf(page.html, /id="click"/)
    assert.strictEqual((await postBatch(server.handler, page, 1, [{ n: click, e: 'click', p: payloads.click }])).status, 204)
    const stream = await openStream(server.handler, page)
    assert.strictEqual((await navigate(server.handler, page, '/hello/ada')).status, 204)
    assert.include(await readUntil(stream, 'Hello, ada (1)'), 'Hello, ada (1)')
  })

  it('loads a page for URLs the session does not take', async () => {
    const page = await openPage(server.handler)
    const loads = async (u: string) => {
      const response = await navigate(server.handler, page, u)
      return response.status === 200 ? ((await response.json()) as { load: string }).load : response.status
    }
    assert.strictEqual(await loads('/hello/missing'), '/hello/missing')
    assert.strictEqual(await loads('/hello/elsewhere'), '/login')
    assert.strictEqual(await loads('/other/place'), '/other/place')
    assert.strictEqual(await loads('https://evil.example/hello/x'), 400)
    assert.strictEqual(await loads('//evil.example/hello/x'), 400)
  })

  it('without onUrlChange every URL is a page load', async () => {
    const page = await openPage(plain.handler)
    assert.notInclude(page.html, 'data-hyper-paths="')
    const response = await navigate(plain.handler, page, '/hello/ada')
    assert.deepStrictEqual(await response.json(), { load: '/hello/ada' })
  })

  it('sends the navigation Commands to the page', async () => {
    const page = await openPage(server.handler)
    const reader = (await openStream(server.handler, page)).body!.getReader()
    const decoder = new TextDecoder()
    let events = ''
    const readUntilText = async (needle: string) => {
      while (!events.includes(needle)) {
        const { value, done } = await reader.read()
        if (done) break
        events += decoder.decode(value, { stream: true })
      }
    }
    // The stream is connected (it has sent the page) before the clicks: a
    // Command's page commands go to the streams open when it runs.
    await readUntilText('data: title')
    await postBatch(server.handler, page, 1, [{ n: nodeOf(page.html, /id="push"/), e: 'click', p: payloads.click }])
    await postBatch(server.handler, page, 2, [{ n: nodeOf(page.html, /id="load"/), e: 'click', p: payloads.click }])
    await readUntilText('/elsewhere')
    await reader.cancel()
    assert.include(events, 'data: page [{"op":"pushUrl","url":"/hello/pushed"}]')
    assert.include(events, 'data: page [{"op":"load","url":"/elsewhere"}]')
  })
})
