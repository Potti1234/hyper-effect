import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Story } from 'effect/ui/testing'

import { SEED_MEMBERS, seed } from '#app/seed'

import * as Pinned from './page.ts'
import { withIssues } from './pins.ts'

/* Joining a member's pins with the workspace's issues, and the page's
   update with Effect UI's Story. */

const { issues } = seed(Date.UTC(2026, 10, 25, 12))

describe('pins', () => {
  it('keeps the order of the pins and drops issues that are gone', () => {
    const [first, second] = issues
    const pinned = withIssues(
      [
        { issue_id: second!.id, pinned_at: 2 },
        { issue_id: 'gone', pinned_at: 1 },
        { issue_id: first!.id, pinned_at: 0 },
      ],
      issues,
    )
    assert.deepStrictEqual(
      pinned.map(each => [each.issue.identifier, each.pinnedAt]),
      [
        [second!.identifier, 2],
        [first!.identifier, 0],
      ],
    )
  })
})

describe('pins: update (Story)', () => {
  const ada = SEED_MEMBERS[0]!
  const issue = issues[0]!
  const props: Pinned.Props = { shell: { me: ada, counts: { my: 0, ENG: 0, DES: 0 }, nav: [] }, pinned: [{ issue, pinnedAt: 1 }] }
  const { Message } = Pinned

  it.effect('unpins only an issue on the member’s page, and shows the answer', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Pinned.PinnedPage, props)
      s.send(Message.ClickedUnpin({ issueId: 'other' }))
        .expectNone()
        .send(Message.ClickedUnpin({ issueId: issue.id }))
        .expectExact(Pinned.Unpin.make({ issueId: issue.id, identifier: issue.identifier, memberId: ada.id }))
        .resolve(Pinned.Unpin, `Unpinned ${issue.identifier}.`)
      assert.strictEqual(s.model.notice, `Unpinned ${issue.identifier}.`)
      s.subscription(`pinned:${JSON.stringify(ada.id)}`, Message.GotPinned({ pinned: [] }))
      assert.deepStrictEqual(s.model.pinned, [])
    }).pipe(Effect.scoped),
  )
})
