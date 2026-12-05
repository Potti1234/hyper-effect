import { Clock, Effect, Schema as S, Stream } from 'effect'
import { Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { type PageRequest, page } from '@hyper-effect/core'
import { Issue, formatDate } from '#app/domain'
import { Shell, frame, loadShell, shellChanges } from '#app/extensions'
import { Workspace, type WorkspaceState } from '#app/store'
import { chart as chartWidget } from '#app/widgets/chart'

export const PATH = '/progress'
const DAY = 86_400_000
const Team = S.Literals(['all', 'ENG', 'DES'])
const Mode = S.Literals(['daily', 'cumulative'])
const Completion = S.Struct({ issue: Issue, at: S.Number, estimated: S.Boolean })
type Completion = typeof Completion.Type
const Data = S.Struct({ completions: S.Array(Completion), today: S.Number })
type Data = typeof Data.Type

export const Props = S.Struct({ shell: Shell, data: Data, days: S.Number })
export type Props = typeof Props.Type

export const Model = S.Struct({
  shell: Shell,
  data: Data,
  days: S.Number,
  team: Team,
  mode: Mode,
  /** The day clicked in the chart (yyyy-mm-dd): the list shows its tickets. */
  day: S.NullOr(S.String),
})
export type Model = typeof Model.Type
export const Message = UiSchema.TaggedEnum({
  SelectedRange: { days: S.Number },
  SelectedTeam: { team: Team },
  SelectedMode: { mode: Mode },
  ClickedDay: { day: S.String },
  ClickedAllDays: {},
  GotData: { data: Data },
  GotShell: { shell: Shell },
})
export type Message = typeof Message.Type

// The activity timestamp is stable even when a finished ticket is edited later.
// Count each currently done ticket once, at its most recent transition to Done.
export const dataOf = (state: WorkspaceState, now: number): Data => {
  const latest = new Map<string, number>()
  for (const entry of state.activity) {
    if (entry.kind === 'status' && entry.text.endsWith(' to Done')) {
      latest.set(entry.issueId, Math.max(latest.get(entry.issueId) ?? -Infinity, entry.at))
    }
  }
  return {
    today: Math.floor(now / DAY) * DAY,
    completions: state.issues.filter(issue => issue.status === 'done').map(issue => ({
      issue,
      at: latest.get(issue.id) ?? issue.updatedAt,
      estimated: !latest.has(issue.id),
    })),
  }
}

const shellUpdates = (memberId: string) =>
  Subscription.make('shell', memberId, memberId => shellChanges(memberId).pipe(Stream.map(shell => Message.GotShell({ shell }))))

const dataUpdates = Subscription.make('data', Stream.unwrap(Workspace.use(workspace => Effect.succeed(
  // Refresh at midnight too, even when nobody edits a ticket.
  Stream.merge(workspace.changes, Stream.tick('1 minute').pipe(Stream.mapEffect(() => workspace.current))).pipe(
    Stream.mapEffect(state => Clock.currentTimeMillis.pipe(Effect.map(now => dataOf(state, now)))),
    Stream.map(data => Message.GotData({ data })),
  ),
))))

const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10)

const TEAMS = [{ id: 'ENG', label: 'Engineering' }, { id: 'DES', label: 'Design' }] as const

/** Per team shown, completions per day (or the running total). */
export const teamSeries = (model: Model) => {
  const { start, completions } = seriesOf(model)
  return TEAMS.filter(team => model.team === 'all' || model.team === team.id).map(team => {
    const counts = Array.from({ length: model.days }, () => 0)
    for (const item of completions) {
      if (item.issue.team !== team.id) continue
      const index = Math.floor((item.at - start) / DAY)
      counts[index] = (counts[index] ?? 0) + 1
    }
    let total = 0
    return {
      id: team.id,
      label: team.label,
      values: counts.map(count => (model.mode === 'daily' ? count : (total += count))),
    }
  })
}

export const seriesOf = (model: Model) => {
  const start = model.data.today - (model.days - 1) * DAY
  const end = model.data.today + DAY
  const completions = model.data.completions.filter(item =>
    (model.team === 'all' || item.issue.team === model.team) && item.at >= start && item.at < end,
  ).sort((a, b) => b.at - a.at || a.issue.identifier.localeCompare(b.issue.identifier))
  const counts = Array.from({ length: model.days }, () => 0)
  for (const item of completions) {
    const index = Math.floor((item.at - start) / DAY)
    counts[index] = (counts[index] ?? 0) + 1
  }
  let total = 0
  const points = counts.map((count, index) => {
    total += count
    return { at: start + index * DAY, count, value: model.mode === 'daily' ? count : total }
  })
  return { start, completions, points }
}

const button = (h: Html.H<Message>, label: string, selected: boolean, message: Message) =>
  h.button
    .attrs({ type: 'button', 'aria-pressed': selected ? 'true' : 'false' })
    .on('click', message)
    .class(selected ? 'rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium' : 'rounded-md px-3 py-1.5 text-[13px] text-muted-foreground hover:bg-accent')
    .children(label)

const controls = (h: Html.H<Message>, model: Model) =>
  h.div.attr('id', 'progress-controls').class('flex flex-wrap items-center gap-3 border-b px-4 py-3').children(
    h.div.attrs({ role: 'group', 'aria-label': 'Time range' }).class('flex items-center gap-1').children(
      [...new Set([7, 30, 90, model.days])].sort((a, b) => a - b).map(days =>
        button(h, `${days} days`, model.days === days, Message.SelectedRange({ days })))),
    h.div.attrs({ role: 'group', 'aria-label': 'Team' }).class('flex items-center gap-1').children(
      button(h, 'All teams', model.team === 'all', Message.SelectedTeam({ team: 'all' })),
      button(h, 'Engineering', model.team === 'ENG', Message.SelectedTeam({ team: 'ENG' })),
      button(h, 'Design', model.team === 'DES', Message.SelectedTeam({ team: 'DES' })),
    ),
    h.div.attrs({ role: 'group', 'aria-label': 'Chart type' }).class('flex items-center gap-1').children(
      button(h, 'Cumulative', model.mode === 'cumulative', Message.SelectedMode({ mode: 'cumulative' })),
      button(h, 'Daily', model.mode === 'daily', Message.SelectedMode({ mode: 'daily' })),
    ),
  )

const chart = (h: Html.H<Message>, model: Model) => {
  const { points, completions, start } = seriesOf(model)
  const estimated = completions.filter(item => item.estimated).length
  const listed = model.day === null ? completions : completions.filter(item => isoDay(item.at) === model.day)
  return h.div.attr('id', 'progress-content').class('flex-1 overflow-y-auto p-4').children(
    h.section.class('rounded-lg border bg-card p-4').children(
      h.div.class('mb-4 flex flex-wrap items-center justify-between gap-3').children(
        h.div.children(
          h.h2.class('text-[13px] font-semibold').children('Completed tickets'),
          h.p.class('text-[11px] text-muted-foreground').children(`${formatDate(start)} – ${formatDate(model.data.today)} · UTC · ${model.mode === 'daily' ? 'Tickets per day' : 'Running total within selected range'} · click a day for its tickets`),
        ),
        h.div.class('text-2xl font-semibold tabular-nums').children(String(completions.length)),
      ),
      completions.length === 0
        ? h.p.class('py-8 text-center text-[13px] text-muted-foreground').children('No completed tickets in this time range. Try a longer range or another team.')
        : chartWidget({
          id: 'progress-chart',
          kind: model.mode === 'daily' ? 'bar' : 'area',
          stacked: true,
          label: model.mode === 'daily' ? 'Completed tickets per day' : 'Completed tickets, running total',
          x: points.map(point => isoDay(point.at)),
          series: teamSeries(model),
          unit: 'tickets',
          height: 260,
          onClick: point => Message.ClickedDay({ day: point.x }),
        }, h),
      h.p.class('mt-4 text-[11px] text-muted-foreground').children(
        'Counts currently Done tickets once at their latest completion. Canceled and reopened tickets are excluded. Updates live.',
        estimated > 0 ? ` ${estimated} ticket(s) lack completion activity; their last-updated dates are estimates.` : undefined,
      ),
    ),
    h.section.attr('id', 'progress-list').class('mt-4 rounded-lg border bg-card p-4').children(
      h.div.class('mb-2 flex items-center gap-2').children(
        h.h2.class('flex-1 text-[13px] font-semibold').children(model.day === null ? 'Recently completed' : `Completed on ${formatDate(Date.parse(model.day))}`),
        model.day === null ? undefined : h.button.attrs({ id: 'progress-all-days', type: 'button' }).on('click', Message.ClickedAllDays()).class('rounded-md px-2 py-1 text-[12px] text-muted-foreground hover:bg-accent').children('All days'),
      ),
      ...listed.slice(0, 20).map(item => h.a.attr('href', `/issue/${item.issue.identifier}`).class('flex items-center gap-3 rounded-md px-2 py-1.5 text-[13px] hover:bg-accent').children(
        h.span.class('shrink-0 text-muted-foreground').children(item.issue.identifier),
        h.span.class('min-w-0 flex-1 truncate').children(item.issue.title),
        h.span.class('shrink-0 text-[11px] text-muted-foreground').children(`${formatDate(item.at)}${item.estimated ? ' (estimated)' : ''}`),
      )),
      listed.length === 0 ? h.p.class('text-[13px] text-muted-foreground').children('No tickets to show.') : undefined,
      listed.length > 20 ? h.p.class('mt-2 text-[11px] text-muted-foreground').children(`Showing the most recent 20 of ${listed.length} tickets.`) : undefined,
    ),
  )
}

export const ProgressPage = Html.component({ name: 'ProgressPage', props: Props, model: Model, message: Message }).make({
  init: $ => ({ shell: $.props.shell, data: $.props.data, days: $.props.days, team: 'all', mode: 'cumulative', day: null }),
  update: ($, message) => {
    const model = $.model
    return Message.match(message, {
      SelectedRange: ({ days }) => Number.isInteger(days) && days >= 7 && days <= 180
        ? $.evolve({ days, day: null }) : model,
      SelectedTeam: ({ team }) => $.evolve({ team }),
      // From the chart (a browser posts it): only a day the chart shows.
      ClickedDay: ({ day }) => seriesOf(model).points.some(point => isoDay(point.at) === day)
        ? $.evolve({ day: model.day === day ? null : day }) : model,
      ClickedAllDays: () => $.evolve({ day: null }),
      SelectedMode: ({ mode }) => $.evolve({ mode }),
      GotData: ({ data }) => $.evolve({ data }),
      GotShell: ({ shell }) => $.evolve({ shell }),
    })
  },
  subscriptions: $ => [shellUpdates($.model.shell.me.id), dataUpdates],
  head: () => [Head.title('Progress · Linear')],
  view: (h, model) => frame(h, model.shell, PATH,
    h.header.class('flex h-11 shrink-0 items-center border-b px-4').children(h.h1.class('text-[13px] font-semibold').children('Progress')),
    controls(h, model),
    chart(h, model),
  ),
})

export const makePage = (defaultDays: number) => page({
  name: 'progress',
  component: ProgressPage,
  props: (request: PageRequest) => Effect.gen(function* () {
    const shell = yield* loadShell(request)
    const state = yield* Workspace.use(workspace => workspace.current)
    const now = yield* Clock.currentTimeMillis
    return { shell, data: dataOf(state, now), days: defaultDays } satisfies Props
  }),
})
