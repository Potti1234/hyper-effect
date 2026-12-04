import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Story } from 'effect/ui/testing'

import { SEED_MEMBERS, seed } from '#app/seed'

import { CalendarGrid, Message as CalendarMessage, stepOf } from './calendar.ts'
import { CalendarEvent } from './contract.ts'
import { DAY, activityOn, daysOf } from './days.ts'
import { ActivityPage, Message, dataOf } from './page.ts'

/* The days of the calendar, the island's keys and clicks, and what the
   page accepts from it. */

const now = Date.UTC(2026, 10, 25, 12)
const state = seed(now)

describe('activity days', () => {
  it('covers whole weeks from a Monday, and counts changes and issues done', () => {
    const days = daysOf(state.activity, now, 4)
    assert.strictEqual(days.length, 28)
    assert.strictEqual(new Date(`${days[0]!.date}T00:00:00Z`).getUTCDay(), 1)
    assert.isTrue(days.some(day => day.date === '2026-11-25'))
    const counted = days.reduce((sum, day) => sum + day.changes, 0)
    const start = Date.parse(`${days[0]!.date}T00:00:00Z`)
    assert.strictEqual(counted, state.activity.filter(entry => entry.at >= start && entry.at < start + 28 * DAY).length)
    const busy = days.find(day => day.changes > 0)!
    assert.isTrue(activityOn(state.activity, busy.date).length === busy.changes)
  })

  it('shades a day by its share of the busiest', () => {
    assert.strictEqual(stepOf(0, 10), 0)
    assert.strictEqual(stepOf(1, 10), 1)
    assert.strictEqual(stepOf(10, 10), 4)
  })
})

describe('calendar island (Story)', () => {
  const days = daysOf(state.activity, now, 2)
  it.effect('moves with the keys and reports the day clicked', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CalendarGrid, { days, selected: null })
      s.send(CalendarMessage.PressedKey({ key: 'ArrowLeft' }))
      assert.strictEqual(s.model.active, days.length - 1 - 7)
      s.send(CalendarMessage.PressedKey({ key: 'ArrowUp' }))
      assert.strictEqual(s.model.active, days.length - 9)
      s.send(CalendarMessage.PressedKey({ key: 'Enter' })).emitted(CalendarEvent.members[0].make({ date: days[days.length - 9]!.date }))
    }).pipe(Effect.scoped),
  )

  it.effect('reports a clicked day, and forgets a day new props no longer have', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CalendarGrid, { days, selected: null })
      s.send(CalendarMessage.ClickedDay({ index: 3 })).emitted(CalendarEvent.members[0].make({ date: days[3]!.date }))
      assert.strictEqual(s.model.active, 3)
      // A day the calendar does not have reports nothing.
      s.send(CalendarMessage.ClickedDay({ index: days.length }))
      // With fewer days the active one is gone: Enter reports nothing.
      s.props({ days: days.slice(0, 2), selected: null }).send(CalendarMessage.PressedKey({ key: 'Enter' }))
      assert.strictEqual(s.current.emitted.length, 0)
    }).pipe(Effect.scoped),
  )
})

describe('activity page (Story)', () => {
  it.effect('selects only days the calendar shows', () =>
    Effect.gen(function* () {
      const shell = { me: SEED_MEMBERS[0]!, counts: { my: 0, ENG: 0, DES: 0 }, nav: [] }
      const data = dataOf({ ...state, version: 0, members: SEED_MEMBERS }, now)
      const s = yield* Story.make(ActivityPage, { shell, data, calendarSrc: '/_jellyware/islands/activity/calendar/1/' })
      s.send(Message.ClickedDay({ date: '1999-01-01' }))
      assert.isNull(s.model.selected)
      s.send(Message.ClickedDay({ date: '2026-11-25' }))
      assert.strictEqual(s.model.selected, '2026-11-25')
      s.send(Message.ClickedClear())
      assert.isNull(s.model.selected)
    }).pipe(Effect.scoped),
  )
})
