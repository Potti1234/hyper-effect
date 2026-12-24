import { Clock, Effect, Stream } from 'effect'

import type { Activity } from '#app/domain'
import { type BlockContent, dashboardBlock } from '#app/extensions'
import { Workspace } from '#app/store'

import { daysOf } from './days.ts'

export const weeksOf = (value: string | undefined): number =>
  value === '4' ? 4 : value === '20' ? 20 : 8

/** Reuse the calendar's UTC weeks and counts in a dashboard chart. */
export const activityChart = (activity: ReadonlyArray<Activity>, now: number, weeks: number): BlockContent => {
  const days = daysOf(activity, now, weeks)
  return {
    _tag: 'Chart',
    kind: 'bar',
    label: `Daily activity · last ${weeks} weeks (UTC)`,
    x: days.map(day => day.date),
    series: [
      { id: 'changes', label: 'Changes', values: days.map(day => day.changes) },
      { id: 'done', label: 'Moved to Done', values: days.map(day => day.done) },
    ],
    stacked: false,
    unit: 'events',
  }
}

export const registerActivityBlock = Effect.gen(function* () {
  const workspace = yield* Workspace
  yield* dashboardBlock({
    type: 'activity.daily',
    label: 'Activity',
    description: 'Daily workspace changes and moves to Done, grouped by UTC day.',
    topic: 'Activity',
    icon: 'calendar-days',
    keywords: 'calendar changes completed history',
    size: { w: 2, h: 2 },
    limits: { minW: 2, minH: 1, maxW: 6, maxH: 4 },
    options: [{
      id: 'weeks',
      label: 'Time range',
      choices: [
        { value: '4', label: '4 weeks' },
        { value: '8', label: '8 weeks' },
        { value: '20', label: '20 weeks' },
      ],
      default: '8',
    }],
    preview: {
      _tag: 'Chart',
      kind: 'bar',
      label: 'Daily activity (UTC)',
      x: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      series: [
        { id: 'changes', label: 'Changes', values: [4, 8, 3, 10, 6] },
        { id: 'done', label: 'Moved to Done', values: [1, 3, 0, 4, 2] },
      ],
      stacked: false,
      unit: 'events',
    },
    content: ({ config }) => Stream.zipLatest(workspace.changes, Stream.tick('1 minute')).pipe(
      Stream.mapEffect(([state]) => Effect.map(Clock.currentTimeMillis, now => activityChart(state.activity, now, weeksOf(config['weeks'])))),
      Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
    ),
  })
})
