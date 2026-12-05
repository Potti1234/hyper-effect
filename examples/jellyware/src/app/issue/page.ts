import { Effect, Option, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema, type View } from 'effect/ui'
import { Html, HtmlCommand, HtmlKeyboard } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { LoadUrl, PageContext, PageNotFound, memoizeLast, sampleLatest } from '@hyper-effect/core'
import { Contributions, NavEntry, SlotCard } from '@hyper-effect/jellyware'

import { Button } from '@/crease/ui/button'
import { DropdownMenu } from '@/crease/ui/dropdown-menu'
import { Icon } from '@/crease/ui/icon'
import { Input } from '@/crease/ui/input'
import { TextareaBehavior } from '@/crease/behaviors/textarea'

import { requireUser } from '../auth'
import { DeleteIssue, Expire, PostComment, RunExtensionCommand, SetTheme, UpdateIssues } from '../commands'
import {
  Activity,
  Comment,
  CommentBody,
  Description,
  Issue,
  type IssueChange,
  Member,
  TEAMS,
  Title,
  firstError,
  firstName,
  formatDate,
  formatDateTime,
  isClosed,
  priorityLabel,
  statusLabel,
  teamName,
} from '../domain'
import { ISSUE_SIDEBAR } from '../extensions'
import { type Shortcut, shortcuts } from '../shortcuts/contract'
import { Viewers, Workspace, type WorkspaceState } from '../store'
import { avatar, labelChip, priorityIcon, statusIcon, teamBadge } from '../view/icons'
import * as Picker from '../view/picker'
import { patchFor, propertyIcon, propertyItems, valuesOf } from '../view/properties'
import { type NavCounts, sidebar } from '../view/shell'

/* One issue: editable title and description, properties changed through the
   picker, comments, the activity log, and who else is looking at it. All of
   it is live: a change anyone makes reaches every open copy of this page.
   Extensions add cards under the properties (slot `issue.sidebar`) and
   entries to the sidebar, each through a Subscription on the
   Contributions; a card's buttons run the extension's command. */

// MODEL

const Counts = S.Struct({ my: S.Number, ENG: S.Number, DES: S.Number })

export const Props = S.Struct({
  me: Member,
  /** Sidebar entries added by extensions, as they are now. */
  extensionNav: S.Array(NavEntry),
  /** Cards extensions show under the properties, as they are now. */
  extensionCards: S.Array(SlotCard),
  identifier: S.String,
  issue: Issue,
  members: S.Array(Member),
  comments: S.Array(Comment),
  activity: S.Array(Activity),
  counts: Counts,
})
export type Props = typeof Props.Type

export const Model = S.Struct({
  me: Member,
  /** Sidebar entries added by extensions. */
  extensionNav: S.Array(NavEntry),
  /** Cards extensions show under the properties (slot `issue.sidebar`). */
  extensionCards: S.Array(SlotCard),
  /** Null once someone deleted it. */
  issue: S.NullOr(Issue),
  members: S.Array(Member),
  comments: S.Array(Comment),
  activity: S.Array(Activity),
  counts: Counts,
  /** Member ids with this issue open right now (me included). */
  viewers: S.Array(S.String),
  /** What the user is typing into the title/description; null when they are
   *  not editing it, so changes from others show at once. */
  titleDraft: S.NullOr(S.String),
  titleError: S.NullOr(S.String),
  descriptionDraft: S.NullOr(S.String),
  comment: S.String,
  commentError: S.NullOr(S.String),
  isPosting: S.Boolean,
  picker: S.NullOr(Picker.Picker),
  isMenuOpen: S.Boolean,
  notice: S.NullOr(S.String),
  seq: S.Number,
})
export type Model = typeof Model.Type

// MESSAGE

const Slice = {
  issue: S.NullOr(Issue),
  members: S.Array(Member),
  comments: S.Array(Comment),
  activity: S.Array(Activity),
  counts: Counts,
}

export const Message = UiSchema.TaggedEnum({
  ChangedTitle: { title: S.String },
  SubmittedTitle: {},
  ChangedDescription: { description: S.String },
  BlurredDescription: {},
  ChangedComment: { text: S.String },
  SubmittedComment: {},
  ClickedOpenPicker: { field: Picker.PickerField, anchor: S.NullOr(S.String) },
  ChangedPickerQuery: { query: S.String },
  PressedPickerKey: { key: S.String },
  ClickedPickerItem: { value: S.String },
  ClickedClosePicker: {},
  OpenedMenu: {},
  ClosedMenu: {},
  PickedMenuItem: { value: S.String },
  ClickedToggleTheme: {},
  ClickedDismissNotice: {},
  PressedShortcut: { shortcut: S.String },
  GotIssue: Slice,
  ChangedViewers: { viewers: S.Array(S.String) },
  SucceededSaveTitle: {},
  SucceededSaveDescription: {},
  SucceededPostComment: {},
  FailedChange: { reason: S.String },
  CompletedChange: {},
  ExpiredNotice: { seq: S.Number },
  GotExtensionNav: { entries: S.Array(NavEntry) },
  GotExtensionCards: { cards: S.Array(SlotCard) },
  ClickedCardAction: { cardId: S.String, index: S.Number },
  CompletedCardAction: { message: S.String },
})
export type Message = typeof Message.Type

// UPDATE HELPERS

const showNotice = <M extends Model>(model: M, text: string) => ({
  model: { ...model, seq: model.seq + 1, notice: text },
  command: Expire.make({ seq: model.seq + 1 }).pipe(Command.map(seq => Message.ExpiredNotice({ seq }))),
})

export const pickerItems = (model: Model, picker: Picker.Picker): ReadonlyArray<Picker.PickerItem> =>
  model.issue === null ? [] : propertyItems(picker.field, valuesOf([model.issue]), model.members, model.me)

const PROPERTY_FIELDS: ReadonlyArray<Picker.PickerField> = ['status', 'priority', 'assignee', 'labels']

const openedPicker = (model: Model, field: Picker.PickerField, anchor: string | null): Picker.Picker | null => {
  if (model.issue === null || !PROPERTY_FIELDS.includes(field)) return null
  const opened = Picker.open(field, 'issues', [model.issue.id], anchor)
  return Picker.isMultiSelect(field) ? opened : { ...opened, active: Picker.checkedIndex(pickerItems(model, opened)) }
}

const focusPicker = HtmlCommand.focus(Picker.PickerInput, () => Message.CompletedChange())

const saveIssue = (changes: ReadonlyArray<IssueChange>, actorId: string, succeeded: Message) =>
  UpdateIssues.make({ changes, actorId }).pipe(
    Command.map(outcome => (outcome._tag === 'Done' ? succeeded : Message.FailedChange({ reason: outcome.reason }))),
  )

const teamHref = (model: Model, identifier: string): string => `/team/${model.issue?.team ?? identifier.split('-')[0] ?? 'ENG'}`

// SUBSCRIPTIONS

type IssueSlice = Readonly<{
  issue: Issue | null
  members: ReadonlyArray<Member>
  comments: ReadonlyArray<Comment>
  activity: ReadonlyArray<Activity>
  counts: NavCounts
}>

const countsOf = (state: WorkspaceState, memberId: string): NavCounts => ({
  my: state.issues.filter(issue => issue.assigneeId === memberId && !isClosed(issue.status)).length,
  ENG: state.issues.filter(issue => issue.team === 'ENG' && !isClosed(issue.status)).length,
  DES: state.issues.filter(issue => issue.team === 'DES' && !isClosed(issue.status)).length,
})

export const sliceOf = (state: WorkspaceState, identifier: string, memberId: string): IssueSlice => {
  const issue = state.issues.find(candidate => candidate.identifier === identifier) ?? null
  return {
    issue,
    members: state.members,
    comments: issue === null ? [] : state.comments.filter(comment => comment.issueId === issue.id),
    activity: issue === null ? [] : state.activity.filter(entry => entry.issueId === issue.id),
    counts: countsOf(state, memberId),
  }
}

const sameItems = <A>(a: ReadonlyArray<A>, b: ReadonlyArray<A>): boolean => a.length === b.length && a.every((item, index) => item === b[index])

const sameSlice = (a: IssueSlice, b: IssueSlice): boolean =>
  a.issue === b.issue &&
  a.members === b.members &&
  sameItems(a.comments, b.comments) &&
  sameItems(a.activity, b.activity) &&
  a.counts.my === b.counts.my &&
  a.counts.ENG === b.counts.ENG &&
  a.counts.DES === b.counts.DES

const issueChanges = (identifier: string, memberId: string) =>
  Subscription.make('issue', [identifier, memberId], ([identifier, memberId]) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const workspace = yield* Workspace
        return workspace.changes.pipe(
          Stream.map(state => sliceOf(state, identifier, memberId)),
          Stream.changesWith(sameSlice),
          // The first slice too: a session restored from its snapshot may be behind.
          Stream.map(slice => Message.GotIssue(slice)),
        )
      }),
    ),
  )

/** Viewing while a browser is connected: joining is scoped to the stream. */
const viewing = (issueId: string, memberId: string) =>
  Subscription.make('viewers', [issueId, memberId], ([issueId, memberId]) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const page = yield* PageContext
        const viewers = yield* Viewers
        return page.connected.pipe(
          Stream.changes,
          Stream.switchMap(isConnected =>
            !isConnected
              ? Stream.empty
              : Stream.unwrap(viewers.join(issueId, memberId).pipe(Effect.as(viewers.of(issueId).pipe(sampleLatest('300 millis'))))),
          ),
          Stream.map(ids => Message.ChangedViewers({ viewers: ids })),
        )
      }),
    ),
  )

const gotExtensionNav = memoizeLast((entries: ReadonlyArray<NavEntry>) => Message.GotExtensionNav({ entries }))

/** Sidebar entries added by extensions, as they come and go. */
const extensionNavChanges = Subscription.make(
  'extensionNav',
  Stream.unwrap(Contributions.use(contributions => Effect.succeed(contributions.navChanges.pipe(Stream.map(gotExtensionNav))))),
)

/** Cards extensions show for this issue, as extensions and data change. */
const extensionCards = (issueId: string, identifier: string, memberId: string) =>
  Subscription.make('extensionCards', [issueId, identifier, memberId], ([issueId, identifier, memberId]) =>
    Stream.unwrap(
      Contributions.use(contributions =>
        Effect.succeed(
          contributions
            .slotCards(ISSUE_SIDEBAR, { issueId, identifier, memberId }, { shared: true })
            .pipe(Stream.map(cards => Message.GotExtensionCards({ cards }))),
        ),
      ),
    ),
  )

// VIEW HELPERS

const anchorName = (field: string) => `--anchor-detail-${field}`

const memberOf = (members: ReadonlyArray<Member>, id: string | null): Member | undefined =>
  id === null ? undefined : members.find(member => member.id === id)

type TimelineEntry = Readonly<{ _tag: 'activity'; entry: Activity } | { _tag: 'comment'; comment: Comment }>

const timeline = (model: Model): ReadonlyArray<TimelineEntry> =>
  [
    ...model.activity.map(entry => ({ _tag: 'activity' as const, entry, at: entry.at })),
    ...model.comments.map(comment => ({ _tag: 'comment' as const, comment, at: comment.createdAt })),
  ]
    .sort((a, b) => a.at - b.at)
    .map(({ at: _at, ...item }) => item as TimelineEntry)

const ACTIVITY_ICON: Readonly<Record<Activity['kind'], string>> = {
  created: 'circle-plus',
  status: 'circle-dot',
  priority: 'chart-column',
  assignee: 'user',
  labels: 'tag',
  title: 'pencil',
  description: 'file-text',
}

const MENU_ITEMS = [
  { value: 'back', label: 'Back to list' },
  { value: 'delete', label: 'Delete issue' },
]

/** Mod+Enter on a form's field: submits that form. */
const modEnter = <Msg>(message: Msg) => HtmlKeyboard.shortcuts([{ key: 'Enter', mod: true, whileTyping: true, message }])

// COMPONENT

export const IssuePage = Html.component({
  name: 'IssuePage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({
    me: $.props.me,
    extensionNav: $.props.extensionNav,
    extensionCards: $.props.extensionCards,
    issue: $.props.issue,
    members: $.props.members,
    comments: $.props.comments,
    activity: $.props.activity,
    counts: $.props.counts,
    viewers: [],
    titleDraft: null,
    titleError: null,
    descriptionDraft: null,
    comment: '',
    commentError: null,
    isPosting: false,
    picker: null,
    isMenuOpen: false,
    notice: null,
    seq: 0,
  }),
  update: ($, message) => {
    const model = $.model
    const back = () => LoadUrl.make({ url: teamHref(model, $.props.identifier) })

    const openPicker = (field: Picker.PickerField, anchor: string | null) => {
      const picker = openedPicker(model, field, anchor)
      return picker === null ? model : $.evolve({ picker }).run(focusPicker)
    }

    const choose = (value: string) => {
      const picker = model.picker
      const issue = model.issue
      if (picker === null || issue === null || !pickerItems(model, picker).some(item => item.value === value)) return model
      return Option.match(patchFor(picker.field, value, [issue], model.members), {
        onNone: () => model,
        onSome: changes =>
          $.evolve({ picker: Picker.isMultiSelect(picker.field) ? picker : null }).run(
            saveIssue(changes, model.me.id, Message.CompletedChange()),
          ),
      })
    }

    const saveTitle = () => {
      const issue = model.issue
      if (issue === null || model.titleDraft === null) return model
      const title = model.titleDraft.trim()
      if (title === issue.title) return $.evolve({ titleDraft: null, titleError: null })
      const error = firstError(Title, title)
      return error !== null
        ? $.evolve({ titleError: error })
        : $.evolve({ titleError: null }).run(saveIssue([{ id: issue.id, patch: { title } }], model.me.id, Message.SucceededSaveTitle()))
    }

    const saveDescription = () => {
      const issue = model.issue
      if (issue === null || model.descriptionDraft === null) return model
      const description = model.descriptionDraft.trim()
      if (description === issue.description) return $.evolve({ descriptionDraft: null })
      const error = firstError(Description, description)
      if (error !== null) {
        const shown = showNotice(model, error)
        return $.evolve(shown.model).run(shown.command)
      }
      return $.run(saveIssue([{ id: issue.id, patch: { description } }], model.me.id, Message.SucceededSaveDescription()))
    }

    const submitComment = () => {
      const issue = model.issue
      if (issue === null || model.isPosting) return model
      const body = model.comment.trim()
      const error = firstError(CommentBody, body)
      return error !== null
        ? $.evolve({ commentError: error })
        : $.evolve({ isPosting: true, commentError: null }).run(
            PostComment.make({ issueId: issue.id, body, authorId: model.me.id }).pipe(
              Command.map(outcome =>
                outcome._tag === 'Done' ? Message.SucceededPostComment() : Message.FailedChange({ reason: outcome.reason }),
              ),
            ),
          )
    }

    const onShortcut = (shortcut: Shortcut) => {
      switch (shortcut) {
        case 'status':
        case 'priority':
        case 'assignee':
        case 'labels':
          return model.picker === null ? openPicker(shortcut, null) : model
        case 'escape':
          return model.picker !== null
            ? $.evolve({ picker: null })
            : model.isMenuOpen
              ? $.evolve({ isMenuOpen: false })
              : $.run(back())
        case 'create':
          return $.run(LoadUrl.make({ url: `${teamHref(model, $.props.identifier)}?new=1` }))
        case 'palette':
          return $.run(back())
        case 'goMyIssues':
          return $.run(LoadUrl.make({ url: '/my-issues' }))
        case 'goEngineering':
          return $.run(LoadUrl.make({ url: '/team/ENG' }))
        case 'goDesign':
          return $.run(LoadUrl.make({ url: '/team/DES' }))
        default:
          return model
      }
    }

    return Message.match(message, {
      ChangedTitle: ({ title }) => $.evolve({ titleDraft: title, titleError: null }),
      SubmittedTitle: saveTitle,
      ChangedDescription: ({ description }) => $.evolve({ descriptionDraft: description }),
      BlurredDescription: saveDescription,
      ChangedComment: ({ text }) => $.evolve({ comment: text, commentError: null }),
      SubmittedComment: submitComment,
      ClickedOpenPicker: ({ field, anchor }) => openPicker(field, anchor),
      ChangedPickerQuery: ({ query }) =>
        model.picker === null ? model : $.evolve({ picker: { ...model.picker, query: query.slice(0, 100), active: 0 } }),
      PressedPickerKey: ({ key }) => {
        const picker = model.picker
        if (picker === null) return model
        const action = Picker.keyAction(picker, pickerItems(model, picker), key)
        switch (action._tag) {
          case 'move':
            return $.evolve({ picker: { ...picker, active: action.active } }).run(
              HtmlCommand.scrollIntoView(Picker.PickerOption.at(action.active), () => Message.CompletedChange()),
            )
          case 'choose':
            return choose(action.value)
          case 'close':
            return $.evolve({ picker: null })
          case 'none':
            return model
        }
      },
      ClickedPickerItem: ({ value }) => choose(value),
      ClickedClosePicker: () => $.evolve({ picker: null }),
      OpenedMenu: () => $.evolve({ isMenuOpen: true, picker: null }),
      ClosedMenu: () => $.evolve({ isMenuOpen: false }),
      PickedMenuItem: ({ value }) => {
        const closed = $.evolve({ isMenuOpen: false })
        if (value === 'back') return closed.run(back())
        if (value === 'delete' && model.issue !== null) {
          const team = model.issue.team
          return closed.run(
            DeleteIssue.make({ issueId: model.issue.id }).pipe(Command.map(() => Message.CompletedChange())),
            LoadUrl.make({ url: `/team/${team}` }),
          )
        }
        return closed
      },
      ClickedToggleTheme: () =>
        $.run(SetTheme.make({ memberId: model.me.id, isDark: !model.me.isDark }).pipe(Command.map(() => Message.CompletedChange()))),
      ClickedDismissNotice: () => $.evolve({ notice: null }),
      PressedShortcut: ({ shortcut }) => onShortcut(shortcut as Shortcut),
      GotIssue: ({ issue, members, comments, activity, counts }) =>
        $.evolve({
          issue,
          members,
          comments,
          activity,
          counts,
          me: members.find(member => member.id === model.me.id) ?? model.me,
          picker: issue === null ? null : model.picker,
        }),
      ChangedViewers: ({ viewers }) => $.evolve({ viewers }),
      // The draft goes only once the save is done, so the field never shows the old text in between.
      SucceededSaveTitle: () => $.evolve({ titleDraft: null }),
      SucceededSaveDescription: () => $.evolve({ descriptionDraft: null }),
      SucceededPostComment: () => $.evolve({ comment: '', isPosting: false, commentError: null }),
      FailedChange: ({ reason }) => {
        const shown = showNotice({ ...model, isPosting: false }, reason)
        return $.evolve(shown.model).run(shown.command)
      },
      CompletedChange: () => model,
      ExpiredNotice: ({ seq }) => (model.seq === seq ? $.evolve({ notice: null }) : model),
      GotExtensionNav: ({ entries }) => $.evolve({ extensionNav: entries }),
      GotExtensionCards: ({ cards }) => $.evolve({ extensionCards: cards }),
      // Posted by a browser: only an action this page shows runs.
      ClickedCardAction: ({ cardId, index }) => {
        const action = model.extensionCards.find(card => card.id === cardId)?.content.actions[index]
        return action === undefined
          ? model
          : $.run(
              RunExtensionCommand.make({ command: action.command, args: action.args, memberId: model.me.id }).pipe(
                Command.map(message => Message.CompletedCardAction({ message })),
              ),
            )
      },
      CompletedCardAction: ({ message }) => {
        const shown = showNotice(model, message)
        return $.evolve(shown.model).run(shown.command)
      },
    })
  },
  subscriptions: $ => [
    issueChanges($.props.identifier, $.model.me.id),
    $.model.issue === null ? undefined : viewing($.model.issue.id, $.model.me.id),
    extensionNavChanges,
    $.model.issue === null ? undefined : extensionCards($.model.issue.id, $.props.identifier, $.model.me.id),
    shortcuts($.model.picker !== null || $.model.isMenuOpen, shortcut => Message.PressedShortcut({ shortcut })),
  ],
  head: $ => [
    Head.title($.model.issue === null ? `${$.props.identifier} · Linear` : `${$.model.issue.identifier} ${$.model.issue.title} · Linear`),
  ],
  view: (h, model) => {
    const identifier = h.props.identifier
    const issue = model.issue

    const propertyButton = (field: Picker.PickerField, label: string, ...children: ReadonlyArray<View.Input<Message>>) =>
      h.button
        .attrs({ type: 'button', id: `property-${field}`, 'aria-label': label, 'aria-haspopup': 'dialog' })
        .class('flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] font-medium hover:bg-accent')
        .style({ anchorName: anchorName(field) })
        .on('click', Message.ClickedOpenPicker({ field, anchor: anchorName(field) }))
        .children(...children)

    const propertiesPanel = (issue: Issue) => {
      const assignee = memberOf(model.members, issue.assigneeId)
      const creator = memberOf(model.members, issue.creatorId)
      const row = (label: string, value: View.Input<Message>) =>
        h.div.class('grid grid-cols-[84px_1fr] items-center gap-1').children(h.span.class('text-[12px] text-muted-foreground').children(label), value)
      const team = TEAMS.find(candidate => candidate.key === issue.team)
      return h.aside
        .attrs({ id: 'properties', 'aria-label': 'Properties' })
        .class('flex flex-col gap-1 px-4 py-4')
        .children(
          h.div.class('px-2 pb-2 text-[12px] font-medium text-muted-foreground').children('Properties'),
          row('Status', propertyButton('status', `Status: ${statusLabel[issue.status]}`, statusIcon(h, issue.status), statusLabel[issue.status])),
          row(
            'Priority',
            propertyButton(
              'priority',
              `Priority: ${priorityLabel[issue.priority]}`,
              priorityIcon(h, issue.priority, 'text-muted-foreground'),
              priorityLabel[issue.priority],
            ),
          ),
          row(
            'Assignee',
            propertyButton(
              'assignee',
              assignee === undefined ? 'Assignee: none' : `Assignee: ${assignee.name}`,
              avatar(h, assignee, 'sm'),
              h.span.class('truncate', assignee === undefined && 'text-muted-foreground').children(assignee?.name ?? 'Unassigned'),
            ),
          ),
          row(
            'Labels',
            propertyButton(
              'labels',
              'Labels',
              issue.labelIds.length === 0
                ? h.span.class('text-muted-foreground').children('Add label')
                : h.span.class('flex min-w-0 flex-1 flex-wrap gap-1 py-1').children(...issue.labelIds.map(id => labelChip(h, id))),
            ),
          ),
          h.div.class('my-3 border-t'),
          row(
            'Team',
            h.a
              .attr('href', `/team/${issue.team}`)
              .class('flex h-8 items-center gap-2 rounded-md px-2 text-[13px] font-medium hover:bg-accent')
              .children(teamBadge(h, team?.color ?? 'bg-slate-500', issue.team.charAt(0), 'size-4 text-[9px]'), teamName(issue.team)),
          ),
          row(
            'Created',
            h.span.class('px-2 text-[13px]').children(formatDate(issue.createdAt), creator === undefined ? '' : ` by ${firstName(creator.name)}`),
          ),
          row('Updated', h.span.attr('id', 'updated-at').class('px-2 text-[13px]').children(formatDateTime(issue.updatedAt))),
        )
    }

    /** Cards extensions show under the properties, rendered here from plain
     *  data: links only to paths of this app, actions only as this page's
     *  own Message (checked in update). */
    const extensionCardsView = h.div
      .attr('id', 'extension-cards')
      .class('flex flex-col gap-3 px-4 pb-4')
      .children(
        ...model.extensionCards.map(card => {
          const key = card.id.replace(/[^A-Za-z0-9_-]/g, '-')
          const { title, items, note, actions } = card.content
          return h.section
            .key(card.id)
            .attr('id', `card-${key}`)
            .class('rounded-lg border bg-card p-3')
            .children(
              h.h3.class('mb-1.5 text-[12px] font-medium text-muted-foreground').children(title),
              items.length === 0
                ? undefined
                : h.ul.class('flex flex-col gap-0.5').children(
                    ...items.map(item =>
                      h.li
                        .class('flex items-baseline gap-2 text-[12.5px]')
                        .children(
                          item.href !== null && item.href.startsWith('/') && !item.href.startsWith('//') && !item.href.startsWith('/\\')
                            ? h.a.attr('href', item.href).class('min-w-0 flex-1 truncate hover:underline').children(item.label)
                            : h.span.class('min-w-0 flex-1 truncate').children(item.label),
                          item.detail === null ? undefined : h.span.class('shrink-0 text-[11px] text-muted-foreground').children(item.detail),
                        ),
                    ),
                  ),
              note === null ? undefined : h.p.class('text-[12px] text-muted-foreground').children(note),
              actions.length === 0
                ? undefined
                : h.div.class('mt-2 flex flex-wrap gap-1.5').children(
                    ...actions.map((action, index) =>
                      h.button
                        .attrs({ type: 'button', id: `card-${key}-action-${index}` })
                        .class('h-7 rounded-md border bg-background px-2.5 text-[12px] font-medium shadow-xs hover:bg-accent')
                        .on('click', Message.ClickedCardAction({ cardId: card.id, index }))
                        .children(action.label),
                    ),
                  ),
            )
        }),
      )

    const others = model.viewers
      .filter(id => id !== model.me.id)
      .map(id => memberOf(model.members, id))
      .filter((member): member is Member => member !== undefined)
    const viewers = h.div
      .attrs({ id: 'viewers', 'aria-live': 'polite' })
      .class('flex items-center gap-2')
      .children(
        others.length === 0
          ? undefined
          : h.div
              .class('flex -space-x-1.5')
              .children(...others.map(member => h.span.key(member.id).class('rounded-full ring-2 ring-background').children(avatar(h, member, 'md')))),
        others.length === 0
          ? undefined
          : h.span
              .class('text-[12px] text-muted-foreground')
              .children(`${others.map(member => firstName(member.name)).join(', ')} ${others.length === 1 ? 'is' : 'are'} viewing`),
      )

    const menu = DropdownMenu(h, {
      key: 'issue-menu',
      label: 'Issue actions',
      className: 'w-48 text-[13px]',
      trigger: h.button
        .attrs({ type: 'button', 'aria-label': 'Issue actions' })
        .class('flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground')
        .children(Icon(h, { name: 'ellipsis', className: 'size-4' })),
      props: {
        open: model.isMenuOpen,
        items: MENU_ITEMS,
        align: 'end',
        // Hover is styled in CSS: no round trip per item crossed.
        highlightItemOnHover: false,
      },
      decorateItem: item =>
        item.value === 'back'
          ? { icon: Icon(h, { name: 'arrow-left', className: 'size-4' }), shortcut: 'Esc' }
          : { icon: Icon(h, { name: 'trash-2', className: 'size-4' }), tone: 'destructive', separatorBefore: true },
      onEmit: {
        RequestedOpen: () => Message.OpenedMenu(),
        RequestedClose: () => Message.ClosedMenu(),
        Picked: ({ value }) => Message.PickedMenuItem({ value }),
        Settled: () => undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
    })

    const team = TEAMS.find(candidate => candidate.key === issue?.team)
    const topBar = h.header
      .attr('id', 'issue-header')
      .class('flex h-12 shrink-0 items-center gap-2 border-b px-4')
      .children(
        team === undefined
          ? undefined
          : h.a
              .attr('href', `/team/${team.key}`)
              .class('flex items-center gap-2 rounded-md px-1 py-0.5 text-[13px] font-medium hover:bg-accent')
              .children(teamBadge(h, team.color, team.key.charAt(0)), team.name),
        team === undefined ? undefined : Icon(h, { name: 'chevron-right', className: 'size-3.5 text-muted-foreground' }),
        h.span.class('text-[13px] font-medium text-muted-foreground').children(identifier),
        h.div.class('flex-1'),
        viewers,
        issue === null ? undefined : h.div.attr('id', 'issue-menu-region').children(menu),
      )

    const titleEditor = (issue: Issue) =>
      h.form
        .attr('id', 'title-form')
        .class('grid gap-1')
        .on('submit', Message.SubmittedTitle(), { preventDefault: true })
        .on('focusout', ({ within }) => (within ? undefined : Message.SubmittedTitle()))
        .children(
          Input(h, {
            id: 'issue-title',
            invalid: model.titleError !== null,
            className:
              'h-auto border-0 px-0 py-1 text-[22px] font-semibold tracking-[-0.01em] shadow-none focus-visible:ring-0 md:text-[22px] dark:bg-transparent aria-invalid:ring-0',
            element: h.input.attrs({ 'aria-label': 'Issue title', autocomplete: 'off' }),
            props: { value: model.titleDraft ?? issue.title },
            onUpdate: ({ value }) => Message.ChangedTitle({ title: value }),
          }),
          model.titleError === null ? undefined : h.p.attr('id', 'title-error').class('text-[12px] text-destructive').children(model.titleError),
        )

    const descriptionEditor = (issue: Issue) =>
      TextareaBehavior(h, {
        value: model.descriptionDraft ?? issue.description,
        onInput: description => Message.ChangedDescription({ description }),
        element: h.textarea
          .attrs({ id: 'issue-description', 'aria-label': 'Description', placeholder: 'Add description…', rows: '3' })
          .class(
            'flex field-sizing-content min-h-20 w-full resize-none rounded-md border border-transparent bg-transparent px-0 py-1 text-[14px] leading-relaxed outline-none placeholder:text-muted-foreground',
          )
          // Saved when the field loses focus, or with Mod+Enter.
          .on('blur', Message.BlurredDescription())
          .on('keydown', modEnter(Message.BlurredDescription()), { preventDefault: true }),
      })

    const activitySection = h.section
      .attrs({ id: 'activity', 'aria-label': 'Activity' })
      .children(
        h.div
          .class('flex items-center justify-between border-b pb-2')
          .children(
            h.h2.class('text-[13px] font-semibold').children('Activity'),
            h.span
              .class('text-[12px] text-muted-foreground')
              .children(`${model.comments.length} ${model.comments.length === 1 ? 'comment' : 'comments'}`),
          ),
        h.ol.class('mt-2').children(
          ...timeline(model).map(item => {
            if (item._tag === 'activity') {
              const entry = item.entry
              const actor = memberOf(model.members, entry.actorId)
              return h.li
                .key(entry.id)
                .attrs({ id: `activity-${entry.id}`, 'data-kind': entry.kind })
                .class('flex items-center gap-2.5 py-1.5 pl-1 text-[12px] text-muted-foreground')
                .children(
                  h.span.class('flex size-5 items-center justify-center').children(Icon(h, { name: ACTIVITY_ICON[entry.kind] as never, className: 'size-3.5' })),
                  h.span
                    .class('min-w-0 flex-1')
                    .children(
                      h.span.class('font-medium text-foreground/80').children(actor?.name ?? 'Someone'),
                      ` ${entry.text}`,
                      h.span.class('mx-1.5').children('·'),
                      formatDateTime(entry.at),
                    ),
                )
            }
            const comment = item.comment
            const author = memberOf(model.members, comment.authorId)
            return h.li
              .key(comment.id)
              .attr('id', `comment-${comment.id}`)
              .class('my-2 rounded-lg border bg-card px-3.5 py-3 shadow-[0_1px_2px_rgb(0_0_0/0.03)]')
              .children(
                h.div
                  .class('flex items-center gap-2 text-[12px]')
                  .children(
                    avatar(h, author, 'sm'),
                    h.span.class('font-medium').children(author?.name ?? 'Someone'),
                    h.span.class('text-muted-foreground').children(formatDateTime(comment.createdAt)),
                  ),
                h.p.class('mt-1.5 pl-7 text-[13.5px] leading-relaxed whitespace-pre-wrap').children(comment.body),
              )
          }),
        ),
      )

    const commentForm = h.form
      .attr('id', 'comment-form')
      .class('mt-3 rounded-lg border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.03)] focus-within:border-ring')
      .on('submit', Message.SubmittedComment(), { preventDefault: true })
      .children(
        TextareaBehavior(h, {
          value: model.comment,
          onInput: text => Message.ChangedComment({ text }),
          element: h.textarea
            .attrs({
              id: 'comment-input',
              'aria-label': 'Comment',
              placeholder: 'Leave a comment…',
              rows: '2',
              'aria-invalid': model.commentError === null ? undefined : 'true',
            })
            .class(
              'field-sizing-content block min-h-16 w-full resize-none bg-transparent px-3.5 pt-3 text-[13.5px] outline-none placeholder:text-muted-foreground',
            )
            .on('keydown', modEnter(Message.SubmittedComment()), { preventDefault: true }),
        }),
        h.div
          .class('flex items-center gap-3 px-3 pt-1 pb-2.5')
          .children(
            h.p.attrs({ id: 'comment-error', 'aria-live': 'polite' }).class('flex-1 text-[12px] text-destructive').children(model.commentError ?? ''),
            h.span.class('text-[11px] text-muted-foreground').children('Ctrl+Enter'),
            Button(h, {
              element: h.button.attr('id', 'comment-submit'),
              type: 'submit',
              size: 'sm',
              variant: 'outline',
              className: 'h-7 text-[12px]',
              isLoading: model.isPosting,
            }).children('Comment'),
          ),
      )

    const body =
      issue === null
        ? h.div
            .attr('id', 'issue-body')
            .class('flex flex-1 flex-col items-center justify-center gap-3 text-center')
            .children(
              h.p.class('text-[15px] font-medium').children(`${identifier} was deleted`),
              h.a
                .attr('href', teamHref(model, identifier))
                .class('text-[13px] text-muted-foreground underline-offset-4 hover:underline')
                .children('Back to the list'),
            )
        : h.div
            .attr('id', 'issue-body')
            .class('flex min-h-0 flex-1')
            .children(
              h.div.class('min-w-0 flex-1 overflow-y-auto').children(
                h.div
                  .class('mx-auto w-full max-w-[760px] px-10 pt-8 pb-24')
                  .children(titleEditor(issue), descriptionEditor(issue), h.div.class('my-8 border-t'), activitySection, commentForm),
              ),
              h.div
                .attr('id', 'issue-side')
                .class('flex w-[280px] shrink-0 flex-col overflow-y-auto border-l bg-muted/20')
                .children(propertiesPanel(issue), extensionCardsView),
            )

    const picker =
      model.picker === null || issue === null
        ? undefined
        : Picker.pickerView(h, {
            picker: model.picker,
            items: pickerItems(model, model.picker),
            itemIcon: item => propertyIcon(h, model.picker?.field ?? 'status', item.value, model.members),
            onQuery: query => Message.ChangedPickerQuery({ query }),
            onKey: key => Message.PressedPickerKey({ key }),
            onChoose: value => Message.ClickedPickerItem({ value }),
            onClose: Message.ClickedClosePicker(),
            title: `${issue.identifier} ${issue.title}`,
          })

    const notice = h.div
      .attrs({ id: 'notice', 'aria-live': 'polite' })
      .class('pointer-events-none fixed right-4 bottom-4 z-50')
      .children(
        model.notice === null
          ? undefined
          : h.div
              .class('pointer-events-auto flex items-center gap-3 rounded-lg border bg-popover px-3.5 py-2.5 text-[13px] shadow-lg')
              .children(
                Icon(h, { name: 'circle-alert', className: 'size-4 text-amber-600' }),
                model.notice,
                h.button
                  .attrs({ type: 'button', 'aria-label': 'Dismiss' })
                  .class('text-muted-foreground hover:text-foreground')
                  .on('click', Message.ClickedDismissNotice())
                  .children(Icon(h, { name: 'x', className: 'size-3.5' })),
              ),
      )

    return h.div
      .attr('id', 'app')
      .class('flex h-screen overflow-hidden bg-background text-foreground', model.me.isDark && 'dark')
      .children(
        sidebar(h, {
          me: model.me,
          active: '',
          counts: model.counts,
          extensions: model.extensionNav,
          onCreate: { href: `${teamHref(model, identifier)}?new=1` },
          isDark: model.me.isDark,
          onToggleTheme: Message.ClickedToggleTheme(),
        }),
        h.main.class('flex min-w-0 flex-1 flex-col bg-background').children(topBar, body),
        h.div.attr('id', 'picker-root').children(picker),
        notice,
      )
  },
})

// PAGE

export const page = Hyper.page({
  name: 'issue',
  component: IssuePage,
  props: request =>
    Effect.gen(function* () {
      const user = yield* requireUser(request)
      const identifier = (request.params['identifier'] ?? '').toUpperCase()
      const workspace = yield* Workspace
      const me = yield* workspace.memberFor(user)
      const state = yield* workspace.current
      const slice = sliceOf(state, identifier, me.id)
      const issue = slice.issue
      if (issue === null) return yield* new PageNotFound()
      const contributions = yield* Contributions
      const extensionNav = yield* contributions.navEntries
      // The cards as they are now, so the first render shows them; a card
      // whose content takes longer arrives through the Subscription.
      const extensionCards = yield* Stream.runHead(
        contributions.slotCards(ISSUE_SIDEBAR, { issueId: issue.id, identifier, memberId: me.id }),
      ).pipe(
        Effect.timeoutOption('300 millis'),
        Effect.map(found => Option.getOrElse(Option.flatten(found), () => [])),
      )
      return { me, extensionNav, extensionCards, identifier, ...slice, issue }
    }),
})
