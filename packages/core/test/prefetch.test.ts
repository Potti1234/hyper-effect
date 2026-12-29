import { afterAll, assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { Command, Head } from 'effect/ui'

import { openPage, openStream, postEvent, readUntil, serve } from '../src/testing'

import * as Greeter from './fixtures/greeter'

/* Speculation-rules prefetch: a prefetched page starts no session; following
   the link starts it from the URL when its stream opens. */

const prefetch = { 'sec-purpose': 'prefetch' }

describe('document language', () => {
  const localized = serve({ ...Greeter.named('german'), documentLanguage: () => 'de-de' })
  const invalid = serve({ ...Greeter.named('invalid'), documentLanguage: () => 'de"><script>' })
  afterAll(() => localized.dispose())
  afterAll(() => invalid.dispose())

  it('uses the same canonical language on first render and prefetch', async () => {
    const first = await openPage(localized.handler)
    assert.include(first.html, '<html lang="de-DE">')
    const response = await localized.handler(new Request('http://localhost/', { headers: prefetch }))
    assert.include(await response.text(), '<html lang="de-DE">')
    assert.include((await openPage(invalid.handler)).html, '<html lang="en">')
  })
})

describe('prefetch', () => {
  const server = serve(Greeter.named('prefetched'), { prefetch: ['/issue/*'] })
  afterAll(() => server.dispose())

  it('lists the prefetch patterns as speculation rules', async () => {
    const page = await openPage(server.handler)
    assert.include(
      page.html,
      '{"prefetch":[{"where":{"href_matches":["/issue/*"]},"eagerness":"moderate"}]}</script>',
    )
    assert.match(page.html, /<script type="speculationrules" nonce="[^"]+">/)
  })

  it('renders a prefetch without holding a session, and starts it when followed', async () => {
    const first = await openPage(server.handler)
    const response = await server.handler(
      new Request('http://localhost/', { headers: { cookie: first.cookie, ...prefetch } }),
    )
    assert.strictEqual(response.status, 200)
    const html = await response.text()
    const sessionId = html.match(/\/_hyper\/prefetched\/s\/([0-9a-z.-]+)\/stream/)?.[1] ?? ''
    assert.notStrictEqual(sessionId, '')
    assert.include(html, 'hyper-effect (0)')
    const prefetched = { program: 'prefetched', sessionId, cookie: first.cookie }
    // The prefetch has no node ids; the stream sends the session's markup.
    // The opened page has the same, since the two render the same view.
    assert.notInclude(html, 'data-eui-n')
    // Nothing holds it: an event before the stream opens finds no session.
    assert.strictEqual((await postEvent(server.handler, prefetched, Greeter.increment(first.html, 1))).status, 410)
    // The followed link opens the stream, which starts the session from the URL.
    const stream = await openStream(server.handler, prefetched)
    assert.strictEqual(stream.status, 200)
    assert.include(await readUntil(stream, 'data: title'), 'hyper-effect (0)')
    assert.strictEqual((await postEvent(server.handler, prefetched, Greeter.increment(first.html, 1))).status, 204)
  })
})

describe('prefetch with init Commands', () => {
  let initRuns = 0
  const CountInitRun = Command.make('CountInitRun', { args: { reason: S.String } }, () =>
    Effect.sync(() => {
      initRuns += 1
      return Greeter.Message.ClickedIncrement()
    }),
  )
  const server = serve(
    {
      ...Greeter.named('prefetched-init'),
      component: Greeter.definition.make({
        init: $ => $.set(Greeter.initial).run(CountInitRun.make({ reason: 'init' })),
        update: Greeter.update,
        head: $ => [Head.title(`hyper-effect (${$.model.count})`)],
        view: Greeter.view,
      }),
    },
    { prefetch: ['/issue/*'] },
  )
  afterAll(() => server.dispose())

  it('runs init Commands only once the followed page opens its stream', async () => {
    const first = await openPage(server.handler)
    // The opened page's own init Command runs in the background.
    await Effect.runPromise(Effect.sleep('100 millis'))
    const before = initRuns
    const response = await server.handler(
      new Request('http://localhost/', { headers: { cookie: first.cookie, ...prefetch } }),
    )
    const sessionId = (await response.text()).match(/\/_hyper\/prefetched-init\/s\/([0-9a-z.-]+)\/stream/)?.[1] ?? ''
    assert.notStrictEqual(sessionId, '')
    await Effect.runPromise(Effect.sleep('100 millis'))
    assert.strictEqual(initRuns, before)
    const stream = await openStream(server.handler, { program: 'prefetched-init', sessionId, cookie: first.cookie })
    assert.strictEqual(stream.status, 200)
    assert.include(await readUntil(stream, 'hyper-effect (1)'), 'hyper-effect (1)')
    assert.strictEqual(initRuns, before + 1)
  })
})
