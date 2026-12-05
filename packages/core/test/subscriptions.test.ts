import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S, Stream } from 'effect'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import type { PageRequest } from '../src/page'
import * as Session from '../src/session'
import { nodeOf, payloads } from '../src/testing'

/* Subscriptions run in the session: they start, stop and restart with what
   they depend on, not with other changes. */

const Model = S.Struct({ on: S.Boolean, ticks: S.Number, label: S.String })
const Message = UiSchema.TaggedEnum({ Toggled: {}, Ticked: {}, Relabeled: {} })

/** Counts how often the ticker's stream starts. */
let starts = 0

const Ticker = Html.component({ name: 'Ticker', model: Model, message: Message }).make({
  init: () => ({ on: false, ticks: 0, label: '' }),
  update: {
    Toggled: $ => $.evolve({ on: !$.model.on }),
    Ticked: $ => $.evolve({ ticks: $.model.ticks + 1 }),
    Relabeled: $ => $.evolve({ label: `${$.model.label}x` }),
  },
  subscriptions: ({ model }) => [
    model.on &&
      Subscription.make(
        'ticker',
        Stream.suspend(() => {
          starts += 1
          return Stream.tick('20 millis').pipe(Stream.as(Message.Ticked()))
        }),
      ),
  ],
  view: (h, model) =>
    h.div.children(
      h.button.attr('id', 'toggle').on('click', Message.Toggled()).children('toggle'),
      h.button.attr('id', 'relabel').on('click', Message.Relabeled()).children('relabel'),
      h.p.attr('id', 'ticks').children(String(model.ticks)),
      h.p.attr('id', 'label').children(model.label),
    ),
})

const request: PageRequest = { url: new URL('http://localhost/'), params: {}, visitorId: 'v', cookies: {}, headers: {} }

const ticksOf = (html: string) => Number(html.match(/<p id="ticks"[^>]*>(\d+)<\/p>/)?.[1])

const settle = <P>(session: Session.Session<P>, predicate: (html: string) => boolean) =>
  Effect.gen(function* () {
    while (!predicate(session.html())) yield* Effect.sleep('10 millis')
    return session.html()
  }).pipe(Effect.timeout('3 seconds'))

describe('subscriptions', () => {
  it.live('start, stop and restart with their dependencies, not with other changes', () =>
    Effect.gen(function* () {
      const session = yield* Session.make(Ticker, 'subs', { props: {}, request })
      const toggle = nodeOf(session.html(), /id="toggle"/)
      const relabel = nodeOf(session.html(), /id="relabel"/)
      const click = (i: number, n: number) => session.receive({ i, b: [{ n, e: 'click', p: payloads.click }] })
      yield* Effect.sleep('100 millis')
      assert.strictEqual(ticksOf(session.html()), 0)
      assert.strictEqual(starts, 0)

      yield* click(1, toggle)
      yield* settle(session, html => ticksOf(html) >= 3)

      // A change outside the dependencies does not restart the ticker.
      yield* click(2, relabel)
      const ticking = ticksOf(yield* settle(session, html => html.includes('>x</p>')))
      yield* settle(session, html => ticksOf(html) >= ticking + 2)
      assert.strictEqual(starts, 1)

      yield* click(3, toggle)
      const stopped = ticksOf(session.html())
      yield* Effect.sleep('150 millis')
      assert.isAtMost(ticksOf(session.html()), stopped + 1)

      // On again: a new stream.
      yield* click(4, toggle)
      yield* settle(session, html => ticksOf(html) >= stopped + 3)
      assert.strictEqual(starts, 2)
      yield* session.close
    }),
  )
})
