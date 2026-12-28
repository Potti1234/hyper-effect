import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

import type { PageRequest } from '../src/page'
import type { Flush } from '../src/remote-host'
import * as Session from '../src/session'
import { nodeOf, payloads } from '../src/testing'

import { Greeter, nodes } from './fixtures/greeter'

/* The session on its own: an Effect UI root on the remote host, with the
   browser's batches applied in order. */

const request: PageRequest = {
  url: new URL('http://localhost/'),
  params: {},
  visitorId: 'visitor',
  cookies: {},
  headers: {},
}

const fresh = (start: Partial<Session.Start<{}>> = {}) =>
  Session.make(Greeter, 'test', { props: {}, request, ...start })

/** Waits until the session's page passes `predicate`. */
const waitFor = <P>(session: Session.Session<P>, predicate: (html: string) => boolean) =>
  Effect.gen(function* () {
    while (!predicate(session.html())) yield* Effect.sleep('10 millis')
    return session.html()
  }).pipe(Effect.timeout('3 seconds'))

const countOf = (html: string) => Number(html.match(/<span id="count"[^>]*>(-?\d+)<\/span>/)?.[1])

const click = (n: number) => ({ n, e: 'click', p: payloads.click })

describe('session runtime', () => {
  it.live('isolates scoped observers from other sessions and snapshot restoration', () =>
    Effect.gen(function* () {
      let released = 0
      const tags: string[] = []
      const sessionLog = Effect.acquireRelease(
        Effect.succeed({
          enabled: true,
          record: (entry: { readonly _tag: string }) => {
            tags.push(entry._tag)
            if (entry._tag === 'Update') throw new Error('Inspector stopped')
          },
        }),
        () => Effect.sync(() => { released++ }),
      )
      const session = yield* fresh({ sessionLog })
      const { increment } = nodes(session.html())
      yield* session.receive({ i: 1, b: [click(increment), click(increment)] })
      const saved = session.snapshot()
      yield* session.close
      assert.equal(released, 1)
      assert.include(tags, 'Mounted')
      assert.equal(tags.filter(tag => tag === 'Update').length, 1)
      const restored = yield* fresh({ ...saved, sessionLog: Effect.die('Inspector unavailable') })
      assert.equal(countOf(restored.html()), 2)
      yield* restored.close
    }),
  )

  it.live('applies element events through update', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const { increment } = nodes(session.html())
      yield* session.receive({ i: 1, b: [click(increment), click(increment)] })
      assert.strictEqual(countOf(session.html()), 2)
      assert.strictEqual(session.title(), 'hyper-effect (2)')
      yield* session.close
    }),
  )

  it.live('runs Commands and feeds their Messages back', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const { name, form } = nodes(session.html())
      yield* session.receive({
        i: 1,
        b: [
          { n: name, e: 'input', p: payloads.input('Ada') },
          { n: form, e: 'submit', p: payloads.submit({ name: 'Ada' }) },
        ],
      })
      assert.include(session.html(), 'Saving...')
      const html = yield* waitFor(session, html => html.includes('Hello, Ada!'))
      assert.include(html, '<li>Hello, Ada!</li>')
      assert.include(html, 'Save greeting')
      yield* session.close
    }),
  )

  it.live('runs Subscriptions', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const html = yield* waitFor(session, html => /Server time \d\d:\d\d:\d\d/.test(html))
      assert.match(html, /Server time \d\d:\d\d:\d\d/)
      yield* session.close
    }),
  )

  it.live('drops what no handler of the current page takes', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const before = session.html()
      const { increment, form } = nodes(before)
      yield* session.receive({
        i: 1,
        b: [
          // A node that does not exist, events the elements have no handler
          // for.
          click(form),
          click(9999),
          { n: increment, e: 'submit', p: payloads.submit() },
          // Payloads that are not what the browser sends for the event.
          { n: increment, e: 'click', p: {} },
          { n: increment, e: 'click', p: { ...payloads.click, button: 'left' } },
          { n: form, e: 'submit', p: { fields: { name: 1 }, entries: [] } },
          // Not an id.
          { n: -1, e: 'click', p: payloads.click },
          // A mount and a listener the page does not have.
          { m: 7, r: { anything: true } },
          { l: 7, p: {} },
        ],
      })
      assert.strictEqual(countOf(session.html()), 0)
      assert.strictEqual(session.title(), 'hyper-effect (0)')
      // The batch is answered all the same.
      assert.strictEqual(session.acked(), 1)
      yield* session.close
    }),
  )
})

describe('batches', () => {
  it.live('are applied in the order they arrive; a repeat is answered, not applied again', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const { increment } = nodes(session.html())
      // Receiving completes once the batch is applied.
      yield* session.receive({ i: 1, b: [click(increment)] })
      assert.strictEqual(countOf(session.html()), 1)
      yield* session.receive({ i: 1, b: [click(increment)] })
      assert.strictEqual(countOf(session.html()), 1)
      assert.strictEqual(session.acked(), 1)
      yield* session.receive({ i: 2, b: [click(increment)] })
      assert.strictEqual(countOf(session.html()), 2)
      assert.strictEqual(session.acked(), 2)
      assert.strictEqual(session.snapshot().position, 3)
      yield* session.close
    }),
  )

  it.live('wait for no missing batch: one that turns up after a later one counts as a repeat', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const { increment, decrement } = nodes(session.html())
      // Batch 1 never arrived (the client moves on after a failed post).
      yield* session.receive({ i: 2, b: [click(increment)] })
      assert.strictEqual(countOf(session.html()), 1)
      yield* session.receive({ i: 1, b: [click(decrement)] })
      assert.strictEqual(countOf(session.html()), 1)
      assert.strictEqual(session.snapshot().position, 3)
      yield* session.close
    }),
  )

  it.live('received together are applied one after the other', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const { name, form } = nodes(session.html())
      // The name and the submit as two batches in flight at once.
      yield* Effect.all(
        [
          session.receive({ i: 1, b: [{ n: name, e: 'input', p: payloads.input('Ada') }] }),
          session.receive({ i: 2, b: [{ n: form, e: 'submit', p: payloads.submit() }] }),
        ],
        { concurrency: 'unbounded' },
      )
      assert.include(session.html(), 'Saving...')
      yield* waitFor(session, html => html.includes('Hello, Ada!'))
      yield* session.close
    }),
  )
})

describe('controlled inputs', () => {
  it.live('carry the server’s value, so a value the server clears reaches the browser', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const flushes: Array<Flush> = []
      session.onFlush(flush => flushes.push(flush))
      const { name, form } = nodes(session.html())
      yield* session.receive({ i: 1, b: [{ n: name, e: 'input', p: payloads.input('Ada') }] })
      assert.include(session.html(), 'data-eui-props="{&quot;value&quot;:&quot;Ada&quot;}"')
      yield* session.receive({ i: 2, b: [{ n: form, e: 'submit', p: payloads.submit() }] })
      yield* waitFor(session, html => html.includes('Hello, Ada!'))
      // Saving cleared the name on the server: the patch tells the browser.
      const cleared = flushes.flatMap(flush => flush.patches).find(patch => patch.html.includes('Hello, Ada!'))
      assert.isDefined(cleared)
      assert.match(cleared!.html, /<input id="name"[^>]*data-eui-props="\{&quot;value&quot;:&quot;&quot;\}"/)
      yield* session.close
    }),
  )
})

describe('node ids', () => {
  it.live('stay the same across renders, so events in flight still find their element', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const first = nodes(session.html())
      for (const i of [1, 2, 3]) {
        yield* session.receive({ i, b: [click(first.increment)] })
        // A render the browser has not seen yet.
        yield* waitFor(session, html => countOf(html) === i)
      }
      assert.strictEqual(countOf(session.html()), 3)
      assert.deepStrictEqual(nodes(session.html()), first)
      yield* session.close
    }),
  )
})

describe('updates', () => {
  const Message = UiSchema.TaggedEnum({ Noted: {}, Bumped: {} })
  const Counter = Html.component({ name: 'Counter', model: S.Number, message: Message }).make({
    init: () => 0,
    // Noted leaves the Model as it was (it would start a Command in an app).
    update: { Noted: $ => $.model, Bumped: $ => $.model + 1 },
    view: (h, count) =>
      h.div.children(
        h.button.attr('id', 'noted').on('click', Message.Noted()).children('note'),
        h.button.attr('id', 'bumped').on('click', Message.Bumped()).children('bump'),
        h.p.attr('data-hyper-region', 'count').children(String(count)),
      ),
  })

  it.live('targets the marked region on its first change and leaves siblings alone', () =>
    Effect.gen(function* () {
      const session = yield* Session.make(Counter, 'counter', { props: {}, request })
      const html = session.html()
      const count = nodeOf(html, /data-hyper-region="count"/)
      const bumped = nodeOf(html, /id="bumped"/)
      const patches: Array<Flush['patches'][number]> = []
      session.onFlush(flush => patches.push(...flush.patches))
      yield* session.receive({ i: 1, b: [click(bumped)] })
      yield* Effect.sleep('50 millis')
      assert.strictEqual(patches.length, 1)
      assert.strictEqual(patches[0]?.selector, `[data-eui-n="${count}"]`)
      assert.notInclude(patches[0]?.html ?? '', 'button')
      yield* session.close
    }),
  )

  it.live('send no patch for a Message that leaves the Model unchanged', () =>
    Effect.gen(function* () {
      const session = yield* Session.make(Counter, 'counter', { props: {}, request })
      const noted = nodeOf(session.html(), /id="noted"/)
      const bumped = nodeOf(session.html(), /id="bumped"/)
      const patches: Array<string> = []
      session.onFlush(flush => patches.push(...flush.patches.map(patch => patch.html)))
      for (const [i, n] of [noted, noted, bumped, noted].entries()) {
        yield* session.receive({ i: i + 1, b: [click(n)] })
      }
      yield* Effect.sleep('50 millis')
      assert.strictEqual(patches.length, 1)
      assert.include(patches[0], '<p')
      assert.include(patches[0], '>1</p>')
      yield* session.close
    }),
  )
})

describe('snapshots', () => {
  it.live('hold every instance’s Model and the next batch, and restore from them', () =>
    Effect.gen(function* () {
      const session = yield* fresh()
      const { increment } = nodes(session.html())
      yield* session.receive({ i: 1, b: [click(increment), click(increment)] })
      const snapshot = session.snapshot()
      yield* session.close
      assert.strictEqual(snapshot.position, 2)
      const models = Object.values(snapshot.state) as ReadonlyArray<{ count: number }>
      assert.lengthOf(models, 1)
      assert.strictEqual(models[0]?.count, 2)

      const restored = yield* fresh({ state: snapshot.state, position: snapshot.position })
      assert.strictEqual(countOf(restored.html()), 2)
      assert.strictEqual(restored.title(), 'hyper-effect (2)')
      // A retry of batch 1 is a repeat; batch 2 applies.
      yield* restored.receive({ i: 1, b: [click(increment)] })
      assert.strictEqual(countOf(restored.html()), 2)
      yield* restored.receive({ i: 2, b: [click(increment)] })
      assert.strictEqual(countOf(restored.html()), 3)
      yield* restored.close
    }),
  )
})

/* From the removed key bindings: document listeners are listed on their own
   element, and the browser posts their events by listener id. */

describe('document listeners', () => {
  const Message = UiSchema.TaggedEnum({ OpenedHelp: {} })
  const Shortcuts = Html.component({ name: 'Shortcuts', model: S.Boolean, message: Message }).make({
    init: () => false,
    update: { OpenedHelp: () => true },
    view: (h, open) => h.p.children(open ? 'help open' : 'help closed'),
    subscriptions: () => [HtmlSubscription.shortcuts([{ key: '?', message: Message.OpenedHelp() }])],
  })

  it.live('are listed for the client and take the events it posts', () =>
    Effect.gen(function* () {
      const session = yield* Session.make(Shortcuts, 'shortcuts', { props: {}, request })
      const html = yield* waitFor(session, html => html.includes('keydown'))
      const listed = html.match(/data-eui-listen="([^"]*)"/)?.[1]?.replace(/&quot;/g, '"') ?? '[]'
      const listeners = JSON.parse(listed) as ReadonlyArray<{ i: number; t: string; e: string }>
      const keydown = listeners.find(listener => listener.t === 'document' && listener.e === 'keydown')
      assert.isDefined(keydown)
      yield* session.receive({ i: 1, b: [{ l: keydown!.i, p: payloads.key('x') }] })
      assert.include(session.html(), 'help closed')
      yield* session.receive({ i: 2, b: [{ l: keydown!.i, p: payloads.key('?') }] })
      assert.include(session.html(), 'help open')
      yield* session.close
    }),
  )
})
