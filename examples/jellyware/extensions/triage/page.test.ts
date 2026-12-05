import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator, Story } from 'effect/ui/testing'

import { SEED_MEMBERS, seed } from '#app/seed'

import * as Triage from './page.ts'

/* The Triage page: taking an issue (Story) and what the page shows of the
   secret setting (HtmlScene). */

const { issues } = seed(Date.UTC(2026, 10, 24, 12))
const ada = SEED_MEMBERS[0]!
const open = issues.filter(Triage.eligible)
const first = open[0]!
const props: Triage.Props = { shell: { me: ada, counts: { my: 0, ENG: 0, DES: 0 }, nav: [] }, issues: open, inboxConnected: false }
const { Message } = Triage

describe('triage: update (Story)', () => {
  it.effect('takes an eligible issue once at a time, and shows why it failed', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Triage.TriagePage, props)
      s.send(Message.ClickedTake({ issueId: 'unknown' }))
        .expectNone()
        .send(Message.ClickedTake({ issueId: first.id }))
        .expectExact(Triage.TakeIssue.make({ issueId: first.id, memberId: ada.id }))
      assert.deepStrictEqual(s.model.pending, [first.id])
      // A second click while it runs issues nothing.
      s.keepPending(Triage.TakeIssue).send(Message.ClickedTake({ issueId: first.id }))
      assert.deepStrictEqual(s.model.pending, [first.id])
      s.resolve(Triage.TakeIssue, 'This issue is no longer available for triage.').expectNone()
      assert.deepStrictEqual(s.model.pending, [])
      assert.strictEqual(s.model.error, 'This issue is no longer available for triage.')
    }).pipe(Effect.scoped),
  )
})

describe('triage: view (HtmlScene)', () => {
  it.effect('says whether the inbox token is set, never what it is', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Triage.TriagePage, props)
      const inbox = Locator.attr('id', 'triage-inbox')
      s.expect(inbox).toHaveAttribute('data-connected', 'false').subscription('inbox', Message.GotInbox({ connected: true }))
      s.expect(inbox).toHaveAttribute('data-connected', 'true').expect(inbox).toHaveText('Support inbox: token set')
    }).pipe(Effect.scoped),
  )
})
