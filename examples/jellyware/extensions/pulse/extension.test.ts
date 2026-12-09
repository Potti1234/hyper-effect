import { assert, describe, it } from '@effect/vitest'

import { seed } from '#app/seed'

import { createdPerWeek, unassigned } from './extension.ts'

/* What the blocks show for the seeded workspace. */

const now = Date.UTC(2026, 10, 24, 12)
const { issues } = seed(now)

describe('pulse: unassigned issues', () => {
  it('lists open issues without an assignee, of the chosen team', () => {
    const content = unassigned(issues, 'ENG')
    assert.strictEqual(content._tag, 'List')
    if (content._tag !== 'List') return
    for (const item of content.items) {
      const issue = issues.find(candidate => `${candidate.identifier} ${candidate.title}` === item.label)!
      assert.strictEqual(issue.assigneeId, null)
      assert.strictEqual(issue.team, 'ENG')
      assert.notInclude(['done', 'canceled'], issue.status)
      assert.strictEqual(item.href, `/issue/${issue.identifier}`)
    }
  })

  it('says so when every open issue has someone on it', () => {
    const content = unassigned([], 'all')
    assert.deepStrictEqual(content, { _tag: 'List', items: [], empty: 'Every open issue has someone on it.' })
  })
})

describe('pulse: created per week', () => {
  it('counts every issue created in the range once, per team', () => {
    const content = createdPerWeek(issues, 12, now)
    assert.strictEqual(content._tag, 'Chart')
    if (content._tag !== 'Chart') return
    assert.strictEqual(content.x.length, 12)
    const counted = content.series.reduce((sum, series) => sum + series.values.reduce<number>((a, b) => a + (b ?? 0), 0), 0)
    const inRange = issues.filter(issue => issue.createdAt >= now - 12 * 7 * 24 * 60 * 60 * 1000 && issue.createdAt < now).length
    assert.strictEqual(counted, inRange)
  })
})
