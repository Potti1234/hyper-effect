import { Effect, Schema as S, Stream } from 'effect'
import { Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { page as hyperPage, memoizeLast } from '@hyper-effect/core'

import { Issue, Member, statusLabel } from '#app/domain'
import { Shell, frame, loadShell, shellChanges } from '#app/extensions'
import { Workspace, type WorkspaceState } from '#app/store'
import { avatar, statusIcon } from '#app/view/icons'

/* Stand-up: per member, the issues in progress and, if shown, in review.
   Live: a change anyone makes reaches every open copy of this page. An
   extension page, framed by the app's shell (src/app/extensions.ts). */

export const PATH = '/standup'

// PROPS AND MODEL

type Work = Readonly<{ members: ReadonlyArray<Member>; issues: ReadonlyArray<Issue> }>

const workOf = (state: WorkspaceState): Work => ({
  members: state.members,
  issues: state.issues.filter(issue => issue.status === 'in_progress' || issue.status === 'in_review'),
})

export const Props = S.Struct({ shell: Shell, members: S.Array(Member), issues: S.Array(Issue) })
export type Props = typeof Props.Type

export const Model = S.Struct({
  shell: Shell,
  members: S.Array(Member),
  /** Issues in progress or in review. */
  issues: S.Array(Issue),
  showReview: S.Boolean,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = UiSchema.TaggedEnum({
  ClickedToggleReview: {},
  GotShell: { shell: Shell },
  GotWork: { members: S.Array(Member), issues: S.Array(Issue) },
})
export type Message = typeof Message.Type

// SUBSCRIPTIONS

const sameItems = <A>(a: ReadonlyArray<A>, b: ReadonlyArray<A>) =>
  a.length === b.length && a.every((item, index) => item === b[index])

// One Message per change for every open page.
const gotWork = memoizeLast((work: Work) => Message.GotWork(work))

const shellUpdates = (memberId: string) =>
  Subscription.make('shell', memberId, memberId => shellChanges(memberId).pipe(Stream.map(shell => Message.GotShell({ shell }))))

const workChanges = Subscription.make(
  'work',
  Stream.unwrap(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return workspace.changes.pipe(
        Stream.map(workOf),
        Stream.changesWith((a, b) => a.members === b.members && sameItems(a.issues, b.issues)),
        Stream.map(gotWork),
      )
    }),
  ),
)

// VIEW

const issueRow = (h: Html.H<Message>, issue: Issue) =>
  h.a
    .key(issue.id)
    .attr('href', `/issue/${issue.identifier}`)
    .class('flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-accent')
    .children(
      statusIcon(h, issue.status, 'size-3.5 shrink-0', statusLabel[issue.status]),
      h.span.class('w-14 shrink-0 text-muted-foreground tabular-nums').children(issue.identifier),
      h.span.class('min-w-0 flex-1 truncate').children(issue.title),
    )

const memberCard = (h: Html.H<Message>, member: Member, issues: ReadonlyArray<Issue>) =>
  h.section
    .key(member.id)
    .attr('id', `standup-${member.id}`)
    .class('rounded-lg border bg-card p-3')
    .children(
      h.div
        .class('mb-2 flex items-center gap-2')
        .children(
          avatar(h, member, 'md'),
          h.h2.class('flex-1 text-[13px] font-semibold').children(member.name),
          h.span.class('text-[11px] text-muted-foreground tabular-nums').children(String(issues.length)),
        ),
      issues.length === 0
        ? h.p.class('px-2 py-1.5 text-[13px] text-muted-foreground').children('Nothing in flight.')
        : h.div.class('flex flex-col').children(...issues.map(issue => issueRow(h, issue))),
    )

const board = (h: Html.H<Message>, model: Model) => {
  const shown = model.issues.filter(issue => model.showReview || issue.status === 'in_progress')
  return h.div
    .attr('id', 'standup-board')
    .class('grid gap-3 overflow-y-auto p-4 sm:grid-cols-2 xl:grid-cols-3')
    .children(
      ...model.members.map(member =>
        memberCard(
          h,
          member,
          shown.filter(issue => issue.assigneeId === member.id),
        ),
      ),
    )
}

const header = (h: Html.H<Message>, model: Model) =>
  h.header
    .attr('id', 'standup-header')
    .class('flex h-11 items-center gap-3 border-b px-4')
    .children(
      h.h1.class('flex-1 text-[13px] font-semibold').children(['Stand-up']),
      h.label
        .class('flex items-center gap-2 text-[13px] text-muted-foreground')
        .children(
          h.input
            .attrs({ id: 'standup-show-review', type: 'checkbox' })
            .checked(model.showReview)
            .on('click', Message.ClickedToggleReview()),
          'Show in review',
        ),
    )

// COMPONENT

export const StandupPage = Html.component({
  name: 'StandupPage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({ shell: $.props.shell, members: $.props.members, issues: $.props.issues, showReview: true }),
  update: ($, message) =>
    Message.match(message, {
      ClickedToggleReview: () => $.evolve({ showReview: shown => !shown }),
      GotShell: ({ shell }) => $.evolve({ shell }),
      GotWork: ({ members, issues }) => $.evolve({ members, issues }),
    }),
  subscriptions: $ => [shellUpdates($.model.shell.me.id), workChanges],
  head: () => [Head.title('Stand-up · Linear')],
  view: (h, model) => frame(h, model.shell, PATH, header(h, model), board(h, model)),
})

// PAGE

/** The page: its Model (whether issues in review show) carries over to a
 *  new version of the extension in the session's snapshot. */
export const page = hyperPage({
  name: 'standup',
  component: StandupPage,
  props: request =>
    Effect.gen(function* () {
      const shell = yield* loadShell(request)
      const state = yield* Workspace.use(workspace => workspace.current)
      return { shell, ...workOf(state) } satisfies Props
    }),
})
