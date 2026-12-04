import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator, Story } from 'effect/ui/testing'

import { SEED_MEMBERS, seed } from '#app/seed'

import * as Standup from './page.ts'

/* The Stand-up page: its update with Effect UI's Story, its view with
   HtmlScene. Run by `npm test` and by the checks of every run that changes
   this extension. */

const { issues } = seed(Date.UTC(2026, 10, 24, 12))
const ada = SEED_MEMBERS[0]!
const inFlight = issues.filter(issue => issue.status === 'in_progress' || issue.status === 'in_review')
const inReview = inFlight.find(issue => issue.status === 'in_review')!

const props: Standup.Props = { shell: { me: ada, counts: { my: 0, ENG: 0, DES: 0 }, nav: [] }, members: SEED_MEMBERS, issues: inFlight }
const { Message } = Standup

const linkTo = (identifier: string) => Locator.attr('href', `/issue/${identifier}`)

describe('standup: update (Story)', () => {
  it.effect('shows issues in review until the toggle hides them', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Standup.StandupPage, props)
      assert.isTrue(s.model.showReview)
      s.send(Message.ClickedToggleReview())
      assert.isFalse(s.model.showReview)
    }).pipe(Effect.scoped),
  )

  it.effect('follows the workspace, keeping the toggle', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Standup.StandupPage, props)
      s.send(Message.ClickedToggleReview()).subscription('work', Message.GotWork({ members: SEED_MEMBERS, issues: [inReview] }))
      assert.deepStrictEqual(s.model.issues, [inReview])
      assert.isFalse(s.model.showReview)
    }).pipe(Effect.scoped),
  )
})

describe('standup: view (HtmlScene)', () => {
  it.effect('lists each member’s issues and hides those in review on a click', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Standup.StandupPage, props)
      s.expect(linkTo(inReview.identifier))
        .toExist()
        .click(Locator.attr('id', 'standup-show-review'))
        .expect(linkTo(inReview.identifier))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )
})
