import { Effect, Layer, Stream } from 'effect'

import { type Issue, isClosed, STATUSES, statusLabel, TEAMS } from '../domain'
import { Workspace } from '../store'
import { type BlockContent, dashboardBlock } from './blocks'

/* The app's own dashboard blocks. They come through the same slot as the
   extensions' (`dashboardBlock`), so the dashboard draws every block the
   same way and has no list of its own to keep. */

const teamOption = {
  id: 'team',
  label: 'Team',
  choices: [{ value: 'all', label: 'All teams' }, ...TEAMS.map(team => ({ value: team.key, label: team.name }))],
  default: 'all',
}

export const ofTeam = (issues: ReadonlyArray<Issue>, team: string | undefined): ReadonlyArray<Issue> =>
  team === undefined || team === 'all' ? issues : issues.filter(issue => issue.team === team)

const issueHref = (issue: Issue) => `/issue/${issue.identifier}`

export const myOpenIssues = (issues: ReadonlyArray<Issue>, memberId: string): BlockContent => {
  const mine = issues.filter(issue => issue.assigneeId === memberId && !isClosed(issue.status))
  const started = mine.filter(issue => issue.status === 'in_progress' || issue.status === 'in_review').length
  return {
    _tag: 'Stat',
    value: String(mine.length),
    label: mine.length === 1 ? 'open issue assigned to you' : 'open issues assigned to you',
    detail: `${started} started`,
    tone: 'neutral',
  }
}

export const issuesByStatus = (issues: ReadonlyArray<Issue>, team: string | undefined): BlockContent => {
  const shown = ofTeam(issues, team)
  const statuses = STATUSES.filter(status => status !== 'canceled')
  return {
    _tag: 'Chart',
    kind: 'bar',
    label: 'Issues by status',
    x: statuses.map(status => statusLabel[status]),
    series: (team === undefined || team === 'all' ? TEAMS : TEAMS.filter(each => each.key === team)).map(each => ({
      id: each.key,
      label: each.name,
      values: statuses.map(status => shown.filter(issue => issue.team === each.key && issue.status === status).length),
    })),
    stacked: true,
    unit: 'issues',
  }
}

export const recentlyUpdated = (issues: ReadonlyArray<Issue>, team: string | undefined, limit = 8): BlockContent => ({
  _tag: 'List',
  items: [...ofTeam(issues, team)]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit)
    .map(issue => ({ label: `${issue.identifier} ${issue.title}`, detail: statusLabel[issue.status], href: issueHref(issue) })),
  empty: 'No issues yet.',
})

const sameContent = (a: BlockContent, b: BlockContent) => JSON.stringify(a) === JSON.stringify(b)

/** Registers the app's blocks for the life of the server. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const workspace = yield* Workspace
    const issues = workspace.changes.pipe(Stream.map(state => state.issues))
    yield* dashboardBlock({
      type: 'app.my-open-issues',
      label: 'My open issues',
      description: 'How many open issues are assigned to you, and how many you started.',
      topic: 'Issues',
      icon: 'circle-user',
      keywords: 'assigned mine count',
      size: { w: 1, h: 1 },
      limits: { minW: 1, minH: 1, maxW: 2, maxH: 2 },
      preview: { _tag: 'Stat', value: '4', label: 'open issues assigned to you', detail: '2 started', tone: 'neutral' },
      content: ({ memberId }) => issues.pipe(Stream.map(all => myOpenIssues(all, memberId)), Stream.changesWith(sameContent)),
    })
    yield* dashboardBlock({
      type: 'app.issues-by-status',
      label: 'Issues by status',
      description: 'Every issue by its status, per team.',
      topic: 'Issues',
      icon: 'chart-column',
      keywords: 'chart backlog progress',
      size: { w: 2, h: 2 },
      limits: { minW: 2, minH: 1, maxW: 6, maxH: 4 },
      options: [teamOption],
      preview: {
        _tag: 'Chart',
        kind: 'bar',
        label: 'Issues by status',
        x: ['Backlog', 'Todo', 'In Progress', 'In Review', 'Done'],
        series: [
          { id: 'ENG', label: 'Engineering', values: [6, 7, 4, 3, 4] },
          { id: 'DES', label: 'Design', values: [3, 4, 2, 2, 2] },
        ],
        stacked: true,
        unit: 'issues',
      },
      content: ({ config }) => issues.pipe(Stream.map(all => issuesByStatus(all, config['team'])), Stream.changesWith(sameContent)),
    })
    yield* dashboardBlock({
      type: 'app.recently-updated',
      label: 'Recently updated',
      description: 'The issues changed last, newest first.',
      topic: 'Issues',
      icon: 'clock',
      keywords: 'activity latest changes',
      size: { w: 2, h: 2 },
      limits: { minW: 2, minH: 1, maxW: 4, maxH: 4 },
      options: [teamOption],
      preview: { _tag: 'List', items: [{ label: 'ENG-12 Faster sign-in', detail: 'In Progress', href: null }], empty: '' },
      content: ({ config }) => issues.pipe(Stream.map(all => recentlyUpdated(all, config['team'])), Stream.changesWith(sameContent)),
    })
  }),
)
