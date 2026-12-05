import { Effect, Layer, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { page as hyperPage, memoizeLast } from '@hyper-effect/core'
import { ExtensionSettings } from '@hyper-effect/jellyware'

import { Issue, statusLabel } from '#app/domain'
import { Shell, frame, loadShell, shellChanges } from '#app/extensions'
import { Workspace, type WorkspaceState } from '#app/store'
import { statusIcon } from '#app/view/icons'

export const PATH = '/triage'

export const Props = S.Struct({
  shell: Shell,
  issues: S.Array(Issue),
  /** Whether the secret setting `inboxToken` is set; never the token. */
  inboxConnected: S.Boolean,
})
export type Props = typeof Props.Type

export const Model = S.Struct({
  shell: Shell,
  issues: S.Array(Issue),
  pending: S.Array(S.String),
  error: S.NullOr(S.String),
  /** Whether the secret setting `inboxToken` is set; never the token. */
  inboxConnected: S.Boolean,
})
export type Model = typeof Model.Type

export const Message = UiSchema.TaggedEnum({
  ClickedTake: { issueId: S.String },
  FinishedTake: { issueId: S.String, error: S.NullOr(S.String) },
  GotIssues: { issues: S.Array(Issue) },
  GotShell: { shell: Shell },
  GotInbox: { connected: S.Boolean },
})
export type Message = typeof Message.Type

export const eligible = (issue: Issue): boolean =>
  issue.assigneeId === null && (issue.status === 'backlog' || issue.status === 'todo')

export const issuesOf = (state: WorkspaceState): ReadonlyArray<Issue> =>
  state.issues.filter(eligible).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))

// COMMANDS

/** Assigns an issue to a member; answers with why it failed, or null. */
export class TakeIssue extends Command.Service<TakeIssue>()('triage/TakeIssue', {
  args: { issueId: S.String, memberId: S.String },
  success: S.NullOr(S.String),
}) {}

/** The page's Commands: the extension provides them when it mounts the
 *  page. */
export const commands = Layer.mergeAll(
  TakeIssue.toLayer(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return ({ issueId, memberId }) =>
        Effect.gen(function* () {
          // Re-read shared state: another member may already have taken it.
          const state = yield* workspace.current
          const issue = state.issues.find(item => item.id === issueId)
          if (!state.members.some(member => member.id === memberId)) return 'You are no longer in this workspace.'
          if (issue === undefined || !eligible(issue)) return 'This issue is no longer available for triage.'
          yield* workspace.update([{ id: issueId, patch: { assigneeId: memberId } }], memberId)
          return null
        }).pipe(
          Effect.catchTags({
            IssueNotFound: () => Effect.succeed('This issue was deleted.'),
            InvalidChange: ({ reason }) => Effect.succeed(reason),
          }),
        )
    }),
  ),
)

// SUBSCRIPTIONS

const gotIssues = memoizeLast((issues: ReadonlyArray<Issue>) => Message.GotIssues({ issues }))

// From the version serving the page: a session moved to a new version
// (its settings changed) hears the new value.
const inboxChanges = Subscription.make(
  'inbox',
  Stream.unwrap(ExtensionSettings.use(settings => Effect.succeed(Stream.succeed(Message.GotInbox({ connected: settings.hasSecret('inboxToken') }))))),
)

const shellUpdates = (memberId: string) =>
  Subscription.make('shell', memberId, memberId => shellChanges(memberId).pipe(Stream.map(shell => Message.GotShell({ shell }))))

const issueChanges = Subscription.make(
  'issues',
  Stream.unwrap(
    Workspace.use(workspace =>
      Effect.succeed(
        workspace.changes.pipe(
          Stream.map(issuesOf),
          Stream.changesWith((a, b) => a.length === b.length && a.every((issue, index) => issue === b[index])),
          Stream.map(gotIssues),
        ),
      ),
    ),
  ),
)

// VIEW

const issueRow = (h: Html.H<Message>, issue: Issue, pending: boolean) =>
  h.div
    .key(issue.id)
    .attr('id', `triage-issue-${issue.id}`)
    .class('flex items-center gap-3 border-b px-4 py-2')
    .children(
      h.a
        .attr('href', `/issue/${issue.identifier}`)
        .class('flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-accent')
        .children(
          statusIcon(h, issue.status, 'size-3.5 shrink-0', statusLabel[issue.status]),
          h.span.class('w-14 shrink-0 text-muted-foreground tabular-nums').children(issue.identifier),
          h.span.class('min-w-0 flex-1 truncate').children(issue.title),
        ),
      h.button
        .attr('type', 'button')
        .class('shrink-0 rounded-md border px-3 py-1.5 text-[13px] hover:bg-accent disabled:opacity-50')
        .disabled(pending)
        .on('click', Message.ClickedTake({ issueId: issue.id }))
        .children('Take it'),
    )

// COMPONENT

export const TriagePage = Html.component({
  name: 'TriagePage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({ shell: $.props.shell, issues: $.props.issues, inboxConnected: $.props.inboxConnected, pending: [], error: null }),
  update: ($, message) => {
    const model = $.model
    return Message.match(message, {
      ClickedTake: ({ issueId }) => {
        if (model.pending.includes(issueId) || !model.issues.some(issue => issue.id === issueId && eligible(issue))) {
          return model
        }
        return $.evolve({ pending: [...model.pending, issueId], error: null }).run(
          TakeIssue.make({ issueId, memberId: model.shell.me.id }).pipe(Command.map(error => Message.FinishedTake({ issueId, error }))),
        )
      },
      FinishedTake: ({ issueId, error }) => $.evolve({ pending: model.pending.filter(id => id !== issueId), error }),
      GotIssues: ({ issues }) => $.evolve({ issues }),
      GotInbox: ({ connected }) => $.evolve({ inboxConnected: connected }),
      GotShell: ({ shell }) => $.evolve({ shell }),
    })
  },
  subscriptions: $ => [inboxChanges, shellUpdates($.model.shell.me.id), issueChanges],
  head: () => [Head.title('Triage · Linear')],
  view: (h, model) =>
    frame(
      h,
      model.shell,
      PATH,
      h.header
        .class('flex h-11 items-center gap-3 border-b px-4')
        .children(
          h.h1.class('text-[13px] font-semibold').children('Triage'),
          h.span.class('flex-1 text-[13px] text-muted-foreground').children('Unassigned · Backlog and Todo · Newest first'),
          h.span
            .attrs({ id: 'triage-inbox', 'data-connected': String(model.inboxConnected) })
            .class('text-[12px] text-muted-foreground')
            .children(model.inboxConnected ? 'Support inbox: token set' : 'Support inbox: no token'),
        ),
      h.div
        .attrs({ id: 'triage-notice', role: 'status' })
        .children(model.error === null ? undefined : h.p.class('px-4 py-2 text-[13px] text-destructive').children(model.error)),
      h.div
        .attr('id', 'triage-list')
        .class('flex-1 overflow-y-auto')
        .children(
          ...(model.issues.length === 0
            ? [h.p.class('p-4 text-[13px] text-muted-foreground').children('No issues to triage.')]
            : model.issues.map(issue => issueRow(h, issue, model.pending.includes(issue.id)))),
        ),
    ),
})

// PAGE

export const page = hyperPage({
  name: 'triage',
  component: TriagePage,
  props: request =>
    Effect.gen(function* () {
      const shell = yield* loadShell(request)
      const state = yield* Workspace.use(workspace => workspace.current)
      const settings = yield* ExtensionSettings
      return { shell, issues: issuesOf(state), inboxConnected: settings.hasSecret('inboxToken') } satisfies Props
    }),
})
