import { Effect, Layer, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { page as hyperPage } from '@hyper-effect/core'
import { ExtensionData } from '@hyper-effect/jellyware'

import { Issue, statusLabel } from '#app/domain'
import { Shell, frame, loadShell, shellChanges } from '#app/extensions'
import { Workspace } from '#app/store'
import { statusIcon } from '#app/view/icons'

import { pinnedChanges, pinsOf, toggle, withIssues } from './pins.ts'

/* Pinned: the issues the member looking pinned, newest first, live. */

export const PATH = '/pinned'

const PinnedIssue = S.Struct({ issue: Issue, pinnedAt: S.Number })
type PinnedIssue = typeof PinnedIssue.Type

export const Props = S.Struct({ shell: Shell, pinned: S.Array(PinnedIssue) })
export type Props = typeof Props.Type

export const Model = S.Struct({ shell: Shell, pinned: S.Array(PinnedIssue), notice: S.NullOr(S.String) })
export type Model = typeof Model.Type

export const Message = UiSchema.TaggedEnum({
  ClickedUnpin: { issueId: S.String },
  GotPinned: { pinned: S.Array(PinnedIssue) },
  GotShell: { shell: Shell },
  FinishedUnpin: { message: S.String },
})
export type Message = typeof Message.Type

// COMMANDS

/** Unpins an issue for a member; answers with a line for them. */
export class Unpin extends Command.Service<Unpin>()('pins/Unpin', {
  args: { issueId: S.String, identifier: S.String, memberId: S.String },
  success: S.String,
}) {}

/** The page's Commands, on the extension's own table: the extension
 *  provides them when it mounts the page. */
export const commands = Layer.mergeAll(
  Unpin.toLayer(
    Effect.gen(function* () {
      const data = yield* ExtensionData
      return ({ issueId, identifier, memberId }) =>
        toggle(data, memberId, issueId, identifier).pipe(Effect.catch(message => Effect.succeed(message)))
    }),
  ),
)

// SUBSCRIPTIONS

const shellUpdates = (memberId: string) =>
  Subscription.make('shell', memberId, memberId => shellChanges(memberId).pipe(Stream.map(shell => Message.GotShell({ shell }))))

const pinnedUpdates = (memberId: string) =>
  Subscription.make('pinned', memberId, memberId =>
    Stream.unwrap(
      Effect.gen(function* () {
        const data = yield* ExtensionData
        const workspace = yield* Workspace
        return pinnedChanges(data, workspace, memberId).pipe(Stream.map(pinned => Message.GotPinned({ pinned })))
      }),
    ),
  )

// VIEW

const row = (h: Html.H<Message>, pinned: PinnedIssue) =>
  h.li
    .key(pinned.issue.id)
    .attr('id', `pinned-${pinned.issue.identifier}`)
    .class('flex items-center gap-2 border-b px-4 py-2 text-[13px]')
    .children(
      statusIcon(h, pinned.issue.status, 'size-3.5 shrink-0', statusLabel[pinned.issue.status]),
      h.span.class('w-14 shrink-0 text-muted-foreground tabular-nums').children(pinned.issue.identifier),
      h.a.attr('href', `/issue/${pinned.issue.identifier}`).class('min-w-0 flex-1 truncate hover:underline').children(pinned.issue.title),
      h.button
        .attrs({ type: 'button', id: `unpin-${pinned.issue.identifier}` })
        .class('rounded px-2 py-0.5 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground')
        .on('click', Message.ClickedUnpin({ issueId: pinned.issue.id }))
        .children('Unpin'),
    )

// COMPONENT

export const PinnedPage = Html.component({
  name: 'PinnedPage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({ shell: $.props.shell, pinned: $.props.pinned, notice: null }),
  update: ($, message) => {
    const model = $.model
    return Message.match(message, {
      // Posted by a browser: only an issue on this member's page.
      ClickedUnpin: ({ issueId }) => {
        const pinned = model.pinned.find(each => each.issue.id === issueId)
        return pinned === undefined
          ? model
          : $.run(
              Unpin.make({ issueId, identifier: pinned.issue.identifier, memberId: model.shell.me.id }).pipe(
                Command.map(message => Message.FinishedUnpin({ message })),
              ),
            )
      },
      GotPinned: ({ pinned }) => $.evolve({ pinned }),
      GotShell: ({ shell }) => $.evolve({ shell }),
      FinishedUnpin: ({ message }) => $.evolve({ notice: message }),
    })
  },
  subscriptions: $ => [shellUpdates($.model.shell.me.id), pinnedUpdates($.model.shell.me.id)],
  head: () => [Head.title('Pinned · Linear')],
  view: (h, model) =>
    frame(
      h,
      model.shell,
      PATH,
      h.header
        .class('flex h-11 items-center gap-3 border-b px-4')
        .children(
          h.h1.class('flex-1 text-[13px] font-semibold').children('Pinned'),
          h.span
            .attrs({ id: 'pinned-notice', 'aria-live': 'polite' })
            .class('text-[12px] text-muted-foreground')
            .children(model.notice ?? ''),
        ),
      h.ul
        .attr('id', 'pinned-list')
        .class('flex-1 overflow-y-auto')
        .children(
          ...(model.pinned.length === 0
            ? [h.li.class('p-4 text-[13px] text-muted-foreground').children('Nothing pinned yet. Pin an issue from its page.')]
            : model.pinned.map(pinned => row(h, pinned))),
        ),
    ),
})

// PAGE

export const page = hyperPage({
  name: 'pins',
  component: PinnedPage,
  props: request =>
    Effect.gen(function* () {
      const shell = yield* loadShell(request)
      const data = yield* ExtensionData
      const state = yield* Workspace.use(workspace => workspace.current)
      return { shell, pinned: withIssues(yield* pinsOf(data, shell.me.id), state.issues) } satisfies Props
    }),
})
