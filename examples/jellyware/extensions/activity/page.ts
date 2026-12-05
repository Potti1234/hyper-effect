import { Clock, Effect, Schema as S, Stream } from 'effect'
import { Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { type PageRequest, page } from '@hyper-effect/core'
import { islandView } from '@hyper-effect/jellyware'

import { Activity, Issue, Member, formatDateTime } from '#app/domain'
import { Shell, frame, loadShell, shellChanges } from '#app/extensions'
import { Workspace, type WorkspaceState } from '#app/store'

import { Calendar, Day } from './contract.ts'
import { activityOn, daysOf } from './days.ts'

/* Activity: the calendar (this extension's own island) of the last
   twenty weeks, and below it what happened on the day clicked. */

export const PATH = '/activity'
const WEEKS = 20

const Data = S.Struct({
  days: S.Array(Day),
  activity: S.Array(Activity),
  issues: S.Array(Issue),
  members: S.Array(Member),
})
type Data = typeof Data.Type

export const Props = S.Struct({
  shell: Shell,
  data: Data,
  /** The address of the calendar's frame, for the version that runs. */
  calendarSrc: S.String,
})
export type Props = typeof Props.Type

export const Model = S.Struct({ shell: Shell, data: Data, selected: S.NullOr(S.String) })
export type Model = typeof Model.Type

export const Message = UiSchema.TaggedEnum({
  ClickedDay: { date: S.String },
  ClickedClear: {},
  GotData: { data: Data },
  GotShell: { shell: Shell },
})
export type Message = typeof Message.Type

export const dataOf = (state: WorkspaceState, now: number): Data => ({
  days: daysOf(state.activity, now, WEEKS),
  activity: state.activity,
  issues: state.issues,
  members: state.members,
})

// SUBSCRIPTIONS

const shellUpdates = (memberId: string) =>
  Subscription.make('shell', memberId, memberId => shellChanges(memberId).pipe(Stream.map(shell => Message.GotShell({ shell }))))

const dataUpdates = Subscription.make(
  'data',
  Stream.unwrap(
    Workspace.use(workspace =>
      Effect.succeed(
        workspace.changes.pipe(
          Stream.mapEffect(state => Effect.map(Clock.currentTimeMillis, now => dataOf(state, now))),
          Stream.map(data => Message.GotData({ data })),
        ),
      ),
    ),
  ),
)

// VIEW

const dayList = (h: Html.H<Message>, model: Model) => {
  const entries = model.selected === null ? [] : activityOn(model.data.activity, model.selected)
  return h.section
    .attr('id', 'activity-day')
    .class('rounded-lg border bg-card p-4')
    .children(
      ...(model.selected === null
        ? [h.p.class('text-[13px] text-muted-foreground').children('Click a day in the calendar to see what happened.')]
        : [
            h.div
              .class('mb-2 flex items-center gap-2')
              .children(
                h.h2
                  .class('flex-1 text-[13px] font-semibold')
                  .children(`${entries.length} change${entries.length === 1 ? '' : 's'} on ${model.selected}`),
                h.button
                  .attrs({ id: 'activity-clear', type: 'button' })
                  .on('click', Message.ClickedClear())
                  .class('rounded-md px-2 py-1 text-[12px] text-muted-foreground hover:bg-accent')
                  .children('Clear'),
              ),
            h.ul.class('flex flex-col').children(
              entries.slice(0, 50).map(entry => {
                const issue = model.data.issues.find(each => each.id === entry.issueId)
                const actor = model.data.members.find(each => each.id === entry.actorId)
                return h.li
                  .class('flex items-baseline gap-2 py-1 text-[12.5px]')
                  .children(
                    h.span.class('w-28 shrink-0 text-[11px] text-muted-foreground tabular-nums').children(formatDateTime(entry.at)),
                    h.span
                      .class('min-w-0 flex-1')
                      .children(
                        h.span.class('font-medium').children(actor?.name ?? 'Someone'),
                        ` ${entry.text}`,
                        ...(issue === undefined
                          ? []
                          : [
                              ' · ',
                              h.a
                                .attr('href', `/issue/${issue.identifier}`)
                                .class('text-muted-foreground hover:underline')
                                .children(`${issue.identifier} ${issue.title}`),
                            ]),
                      ),
                  )
              }),
            ),
          ]),
    )
}

// COMPONENT

export const ActivityPage = Html.component({
  name: 'ActivityPage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({ shell: $.props.shell, data: $.props.data, selected: null }),
  update: ($, message) => {
    const model = $.model
    return Message.match(message, {
      // From the island (a browser posts it): only a day the calendar shows.
      ClickedDay: ({ date }) =>
        model.data.days.some(day => day.date === date) ? $.evolve({ selected: model.selected === date ? null : date }) : model,
      ClickedClear: () => $.evolve({ selected: null }),
      GotData: ({ data }) => $.evolve({ data }),
      GotShell: ({ shell }) => $.evolve({ shell }),
    })
  },
  subscriptions: $ => [shellUpdates($.model.shell.me.id), dataUpdates],
  head: () => [Head.title('Activity · Linear')],
  view: (h, model) =>
    frame(
      h,
      model.shell,
      PATH,
      h.header
        .class('flex h-11 shrink-0 items-center border-b px-4')
        .children(h.h1.class('text-[13px] font-semibold').children('Activity')),
      h.div
        .class('flex-1 overflow-y-auto p-4')
        .children(
          h.section
            .attr('id', 'activity-calendar')
            .class('mb-4 rounded-lg border bg-card p-4')
            .children(
              h.h2.class('text-[13px] font-semibold').children('The last 20 weeks'),
              islandView(
                Calendar,
                {
                  id: 'activity-calendar-island',
                  src: h.props.calendarSrc,
                  label: 'Activity per day',
                  props: { days: model.data.days, selected: model.selected },
                  onEvent: event => Message.ClickedDay({ date: event.date }),
                },
                h,
              ),
            ),
          dayList(h, model),
        ),
    ),
})

/** The page, with the address of the calendar's frame for the version that
 *  runs (`ExtensionIslands.src('calendar')`). */
export const makePage = (calendarSrc: string) =>
  page({
    name: 'activity',
    component: ActivityPage,
    props: (request: PageRequest) =>
      Effect.gen(function* () {
        const shell = yield* loadShell(request)
        const state = yield* Workspace.use(workspace => workspace.current)
        return { shell, data: dataOf(state, yield* Clock.currentTimeMillis), calendarSrc } satisfies Props
      }),
  })
