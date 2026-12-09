import { Clock, Effect, Layer, Stream } from 'effect'

import { type Issue, isClosed, statusLabel, TEAMS } from '#app/domain'
import { type BlockContent, dashboardBlock, extension } from '#app/extensions'
import { Workspace } from '#app/store'

/* Pulse: two blocks for the dashboards (/dashboards). The dashboard draws
   them from what they emit; this extension only says what to show. */

const DAY = 24 * 60 * 60 * 1000
const WEEK = 7 * DAY

const teamOption = {
  id: 'team',
  label: 'Team',
  choices: [{ value: 'all', label: 'All teams' }, ...TEAMS.map(team => ({ value: team.key, label: team.name }))],
  default: 'all',
}

/** Open issues nobody is assigned to, most urgent first. */
export const unassigned = (issues: ReadonlyArray<Issue>, team: string): BlockContent => ({
  _tag: 'List',
  items: issues
    .filter(issue => issue.assigneeId === null && !isClosed(issue.status) && (team === 'all' || issue.team === team))
    // Priority 0 is "no priority": it goes last.
    .sort((a, b) => (a.priority || 5) - (b.priority || 5) || b.updatedAt - a.updatedAt)
    .map(issue => ({ label: `${issue.identifier} ${issue.title}`, detail: statusLabel[issue.status], href: `/issue/${issue.identifier}` })),
  empty: 'Every open issue has someone on it.',
})

/** Issues created per week, per team, for the last `weeks` weeks up to `now`. */
export const createdPerWeek = (issues: ReadonlyArray<Issue>, weeks: number, now: number): BlockContent => {
  const starts = Array.from({ length: weeks }, (_, index) => now - (weeks - index) * WEEK)
  const weekOf = (time: number) => Math.floor((time - starts[0]!) / WEEK)
  return {
    _tag: 'Chart',
    kind: 'line',
    label: `Issues created per week, last ${weeks} weeks`,
    x: starts.map(start => new Date(start).toISOString().slice(0, 10)),
    series: TEAMS.map(team => {
      const values = starts.map(() => 0)
      for (const issue of issues) {
        const week = weekOf(issue.createdAt)
        if (issue.team === team.key && week >= 0 && week < weeks) values[week]! += 1
      }
      return { id: team.key, label: team.name, values }
    }),
    stacked: false,
    unit: 'issues',
  }
}

const same = (a: BlockContent, b: BlockContent) => JSON.stringify(a) === JSON.stringify(b)

export default extension(
  Layer.effectDiscard(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      const issues = workspace.changes.pipe(Stream.map(state => state.issues))
      yield* dashboardBlock({
        type: 'pulse.unassigned',
        label: 'Unassigned issues',
        description: 'Open issues nobody is assigned to, most urgent first.',
        topic: 'Pulse',
        icon: 'user-round-x',
        keywords: 'triage nobody owner',
        size: { w: 1, h: 1 },
        limits: { minW: 1, minH: 1, maxW: 3, maxH: 4 },
        options: [teamOption],
        preview: { _tag: 'List', items: [{ label: 'ENG-7 Flaky upload test', detail: 'Todo', href: null }], empty: '' },
        content: ({ config }) => issues.pipe(Stream.map(all => unassigned(all, config['team'] ?? 'all')), Stream.changesWith(same)),
      })
      yield* dashboardBlock({
        type: 'pulse.created-per-week',
        label: 'Created per week',
        description: 'How many issues each team created per week.',
        topic: 'Pulse',
        icon: 'trending-up',
        keywords: 'trend intake chart',
        size: { w: 2, h: 2 },
        limits: { minW: 2, minH: 1, maxW: 6, maxH: 4 },
        options: [
          {
            id: 'weeks',
            label: 'Range',
            choices: [
              { value: '4', label: '4 weeks' },
              { value: '8', label: '8 weeks' },
              { value: '12', label: '12 weeks' },
            ],
            default: '8',
          },
        ],
        preview: {
          _tag: 'Chart',
          kind: 'line',
          label: 'Issues created per week',
          x: ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'],
          series: [
            { id: 'ENG', label: 'Engineering', values: [3, 5, 4, 6, 5, 7, 6, 8] },
            { id: 'DES', label: 'Design', values: [1, 2, 2, 1, 3, 2, 4, 3] },
          ],
          stacked: false,
          unit: 'issues',
        },
        // Weeks move on with time too: once an hour.
        content: ({ config }) =>
          Stream.zipLatest(issues, Stream.tick('1 hour')).pipe(
            Stream.mapEffect(([all]) => Effect.map(Clock.currentTimeMillis, now => createdPerWeek(all, Number(config['weeks'] ?? 8), now))),
            Stream.changesWith(same),
          ),
      })
    }),
  ),
)
