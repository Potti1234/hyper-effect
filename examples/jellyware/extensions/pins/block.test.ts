import { assert, describe, it } from '@effect/vitest'

import { statusLabel } from '#app/domain'
import { seed } from '#app/seed'

import { pinnedBlock } from './block.ts'
import { withIssues } from './pins.ts'

const { issues } = seed(Date.UTC(2026, 10, 25, 12))

describe('pinned dashboard block', () => {
  it('shows pinned issues in pin order with status and issue links, including closed issues', () => {
    const first = issues[0]!
    const second = { ...issues[1]!, status: 'done' as const }
    const content = pinnedBlock([
      { issue: second, pinnedAt: 2 },
      { issue: first, pinnedAt: 1 },
    ])
    assert.strictEqual(content._tag, 'List')
    if (content._tag !== 'List') return
    assert.deepStrictEqual(content.items, [second, first].map(issue => ({
      label: `${issue.identifier} ${issue.title}`,
      detail: statusLabel[issue.status],
      href: `/issue/${issue.identifier}`,
    })))
  })

  it('explains how to pin when there are no pins or the pinned issues no longer exist', () => {
    const content = pinnedBlock(withIssues([{ issue_id: 'gone', pinned_at: 1 }], issues))
    assert.deepStrictEqual(content, {
      _tag: 'List',
      items: [],
      empty: 'No pinned issues yet. Pin an issue from its issue page.',
    })
  })

  it('reflects updated issue titles and status', () => {
    const issue = { ...issues[0]!, title: 'Updated title', status: 'in_review' as const }
    const content = pinnedBlock(withIssues([{ issue_id: issue.id, pinned_at: 1 }], [issue]))
    if (content._tag !== 'List') throw new Error('Expected a list')
    assert.deepStrictEqual(content.items, [{
      label: `${issue.identifier} Updated title`,
      detail: 'In Review',
      href: `/issue/${issue.identifier}`,
    }])
  })
})
