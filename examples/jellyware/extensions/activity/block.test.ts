import { assert, describe, it } from '@effect/vitest'

import type { Activity } from '#app/domain'
import { seed } from '#app/seed'

import { activityChart, weeksOf } from './block.ts'
import { daysOf } from './days.ts'

const now = Date.UTC(2026, 10, 25, 12)

describe('activity dashboard block', () => {
  it('uses the same dates and counts as the calendar', () => {
    const activity = seed(now).activity
    const days = daysOf(activity, now, 8)
    const content = activityChart(activity, now, 8)
    assert.strictEqual(content._tag, 'Chart')
    if (content._tag !== 'Chart') return
    assert.strictEqual(content.kind, 'bar')
    assert.deepEqual(content.x, days.map(day => day.date))
    assert.deepEqual(content.series[0]!.values, days.map(day => day.changes))
    assert.deepEqual(content.series[1]!.values, days.map(day => day.done))
    assert.isFalse(content.stacked)
  })

  it('counts completed transitions as part of all changes and excludes old entries', () => {
    const entry: Activity = { id: 'a', actorId: 'member', issueId: 'issue', kind: 'status', text: 'changed status from In Progress to Done', at: now }
    const content = activityChart([entry, { ...entry, id: 'old', at: Date.UTC(2020, 0, 1) }], now, 4)
    if (content._tag !== 'Chart') return assert.fail('Expected a chart')
    const index = content.x.indexOf('2026-11-25')
    assert.strictEqual(content.series[0]!.values[index], 1)
    assert.strictEqual(content.series[1]!.values[index], 1)
    assert.strictEqual(content.x.length, 28)
  })

  it('shows zero counts for an empty workspace', () => {
    const content = activityChart([], now, 20)
    if (content._tag !== 'Chart') return assert.fail('Expected a chart')
    assert.strictEqual(content.x.length, 140)
    assert.isTrue(content.series.every(series => series.values.every(value => value === 0)))
  })

  it('accepts supported ranges and falls back for missing or invalid settings', () => {
    assert.strictEqual(weeksOf('4'), 4)
    assert.strictEqual(weeksOf('8'), 8)
    assert.strictEqual(weeksOf('20'), 20)
    assert.strictEqual(weeksOf(undefined), 8)
    assert.strictEqual(weeksOf('invalid'), 8)
  })
})
