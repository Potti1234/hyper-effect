import { Effect, Option, Schema as S, Stream } from 'effect'
import { Command, Head, Mount, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlCommand, HtmlKeyboard } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { LoadUrl, PageNotFound, type PageRequest, ReplaceUrl, memoizeLast } from '@hyper-effect/core'
import { type BadgeTone, Contributions, NavEntry, SlotBadge, SlotCard } from '@hyper-effect/jellyware'

import { DialogBehavior } from '@/crease/behaviors/dialog'
import { Button } from '@/crease/ui/button'
import { Icon } from '@/crease/ui/icon'
import { Input } from '@/crease/ui/input'
import { Kbd } from '@/crease/ui/kbd'
import { TextareaBehavior } from '@/crease/behaviors/textarea'

import { requireUser } from '../auth'
import { CreateIssue, Expire, RunExtensionCommand, SetTheme, UpdateIssues } from '../commands'
import {
  BOARD_ORDER,
  GROUP_ORDER,
  Issue,
  type IssueChange,
  LABELS,
  Layout,
  Member,
  NewIssue,
  Priority,
  PRIORITIES,
  Query,
  STATUSES,
  Status,
  TEAMS,
  TeamKey,
  compareIssues,
  firstName,
  formatDate,
  hasFilters,
  isClosed,
  labelById,
  matchesQuery,
  priorityLabel,
  queryFromUrl,
  searchForQuery,
  statusLabel,
  teamName,
  validate,
} from '../domain'
import { ISSUES_BADGES, ISSUES_PALETTE } from '../extensions'
import { type Shortcut, shortcuts } from '../shortcuts/contract'
import { Workspace, type WorkspaceState } from '../store'
import { avatar, labelChip, priorityIcon, statusIcon, teamBadge } from '../view/icons'
import * as Picker from '../view/picker'
import { decodeTeam, patchFor, propertyIcon, propertyItems, valuesOf } from '../view/properties'
import { Moved, RovingSelection } from '../view/selection'
import { type NavCounts, VIEWS, hint, sidebar } from '../view/shell'

/* The issue list and board: one page for a team's issues, My issues and
   All issues. Moving between them stays in the session (onUrlChange): the
   sidebar's links change the page's props instead of loading a page.
   Everything a user does here is handled on the server:
   - the shared list arrives live through a Subscription on the workspace;
   - filters, search and the layout live in the Model and in the address bar;
   - shortcuts are a document Subscription (c, j/k, Enter, s/p/a/l, /, Ctrl+K),
     and J/K on the list move the selection in the browser first (a Mount);
   - the picker and the new-issue dialog are part of the Model and the view;
   - extensions add entries to the command palette (slot `issues.palette`,
     read only while it is open), badges to rows and board cards (slot
     `issues.badges`) and entries to the sidebar, each through a
     Subscription on the Contributions. */

// MODEL

export const Scope = S.Union([
  S.TaggedStruct('Team', { team: TeamKey }),
  S.TaggedStruct('Mine', {}),
  S.TaggedStruct('All', {}),
])
export type Scope = typeof Scope.Type

export const Draft = S.Struct({
  team: TeamKey,
  title: S.String,
  description: S.String,
  status: Status,
  priority: Priority,
  assigneeId: S.NullOr(S.String),
  labelIds: S.Array(S.String),
  errors: S.Record(S.String, S.String),
  isSaving: S.Boolean,
})
export type Draft = typeof Draft.Type

export const Toast = S.Struct({ text: S.String, href: S.NullOr(S.String), seq: S.Number })
export type Toast = typeof Toast.Type

export const Props = S.Struct({
  me: Member,
  /** Sidebar entries added by extensions, as they are now. */
  extensionNav: S.Array(NavEntry),
  /** Badges extensions show on issues, as they are now. */
  badges: S.Array(SlotBadge),
  scope: Scope,
  query: Query,
  members: S.Array(Member),
  issues: S.Array(Issue),
  /** `?new=1`: open the new-issue dialog at once (the `c` key on other pages). */
  isCreating: S.Boolean,
  /** The URL the props are for: a new one (onUrlChange) moves the Model there. */
  url: S.String,
})
export type Props = typeof Props.Type

export const Model = S.Struct({
  me: Member,
  /** Sidebar entries added by extensions. */
  extensionNav: S.Array(NavEntry),
  scope: Scope,
  query: Query,
  members: S.Array(Member),
  issues: S.Array(Issue),
  selectedId: S.NullOr(S.String),
  collapsed: S.Array(Status),
  picker: S.NullOr(Picker.Picker),
  draft: S.NullOr(Draft),
  toast: S.NullOr(Toast),
  /** The card being dragged on the board, and the column under it. */
  dragging: S.NullOr(S.String),
  dropTarget: S.NullOr(Status),
  seq: S.Number,
  /** The keyboard shortcuts dialog (`?`), a crease dialog. */
  isHelpOpen: S.Boolean,
  /** Entries extensions add to the command palette while it is open. */
  paletteCards: S.Array(SlotCard),
  /** Badges extensions show on issues. */
  badges: S.Array(SlotBadge),
})
export type Model = typeof Model.Type

// MESSAGE

export const PickerTarget = Picker.Picker.fields.target
const FilterDimension = S.Literals(['status', 'priority', 'assignee', 'label'])

export const Message = UiSchema.TaggedEnum({
  ChangedSearch: { search: S.String },
  ClickedLayout: { layout: Layout },
  ClickedCreate: { status: S.NullOr(Status) },
  ClickedOpenPicker: {
    field: Picker.PickerField,
    target: PickerTarget,
    issueId: S.NullOr(S.String),
    anchor: S.NullOr(S.String),
  },
  ChangedPickerQuery: { query: S.String },
  PressedPickerKey: { key: S.String },
  ClickedPickerItem: { value: S.String },
  ClickedClosePicker: {},
  ClickedRemoveFilter: { dimension: FilterDimension },
  ClickedClearFilters: {},
  ClickedToggleGroup: { status: Status },
  ClickedToggleTheme: {},
  ChangedDraftTitle: { title: S.String },
  ChangedDraftDescription: { description: S.String },
  SubmittedDraft: {},
  ClickedCloseDraft: {},
  ClickedDismissToast: {},
  StartedDrag: { id: S.String },
  EnteredColumn: { status: Status },
  DroppedOnColumn: { status: Status, id: S.String },
  EndedDrag: {},
  PressedShortcut: { shortcut: S.String },
  /** The page already moved the selection to this row (the list's Mount). */
  MovedSelection: { elementId: S.String },
  ChangedUrl: { scope: Scope, query: Query },
  ClosedHelp: {},
  GotWorkspace: { members: S.Array(Member), issues: S.Array(Issue) },
  GotExtensionNav: { entries: S.Array(NavEntry) },
  GotPaletteCards: { cards: S.Array(SlotCard) },
  GotBadges: { badges: S.Array(SlotBadge) },
  CompletedExtensionAction: { message: S.String },
  SucceededCreate: { id: S.String, identifier: S.String },
  FailedCreate: { reason: S.String },
  CompletedChange: {},
  FailedChange: { reason: S.String },
  ExpiredToast: { seq: S.Number },
  Ignored: {},
})
export type Message = typeof Message.Type

// QUERIES OVER THE MODEL

export const basePath = (scope: Scope): string =>
  scope._tag === 'Team' ? `/team/${scope.team}` : scope._tag === 'Mine' ? '/my-issues' : '/issues'

const inScope = (model: Pick<Model, 'scope' | 'me'>) => (issue: Issue): boolean =>
  model.scope._tag === 'Team'
    ? issue.team === model.scope.team
    : model.scope._tag === 'Mine'
      ? issue.assigneeId === model.me.id
      : true

export const visibleIssues = (model: Pick<Model, 'scope' | 'me' | 'issues' | 'query'>): ReadonlyArray<Issue> =>
  model.issues.filter(issue => inScope(model)(issue) && matchesQuery(issue, model.query))

export type Group = Readonly<{ status: Status; issues: ReadonlyArray<Issue> }>

/** Issues by status, in Linear's group order (list) or column order (board). */
export const groupsOf = (issues: ReadonlyArray<Issue>, layout: Layout): ReadonlyArray<Group> =>
  (layout === 'board' ? BOARD_ORDER : GROUP_ORDER).map(status => ({
    status,
    issues: issues.filter(issue => issue.status === status).slice().sort(compareIssues),
  }))

/** The issues j/k walks through, in screen order. */
export const navigationOrder = (model: Model): ReadonlyArray<Issue> =>
  groupsOf(visibleIssues(model), model.query.layout)
    .filter(group => model.query.layout === 'board' || !model.collapsed.includes(group.status))
    .flatMap(group => group.issues)

const emptyDraft = (model: Pick<Model, 'scope' | 'me'>, status: Status | null): Draft => ({
  team: model.scope._tag === 'Team' ? model.scope.team : 'ENG',
  title: '',
  description: '',
  status: status ?? 'todo',
  priority: 0,
  assigneeId: model.scope._tag === 'Mine' ? model.me.id : null,
  labelIds: [],
  errors: {},
  isSaving: false,
})

const targetIssues = (model: Model, picker: Picker.Picker): ReadonlyArray<Issue> =>
  model.issues.filter(issue => picker.issueIds.includes(issue.id))

/** Every item the open picker offers (unfiltered). */
export const pickerItems = (model: Model, picker: Picker.Picker): ReadonlyArray<Picker.PickerItem> => {
  if (picker.target === 'filter') return filterItems(model)
  if (picker.target === 'palette' && picker.field === 'command') return commandItems(model)
  const values =
    picker.target === 'draft' && model.draft !== null
      ? {
          status: model.draft.status,
          priority: model.draft.priority,
          assigneeId: model.draft.assigneeId,
          labelIds: model.draft.labelIds,
          team: model.draft.team,
        }
      : valuesOf(targetIssues(model, picker))
  return propertyItems(picker.field, values, model.members, model.me)
}

const filterItems = (model: Model): ReadonlyArray<Picker.PickerItem> => [
  ...STATUSES.map(status => ({ value: `status:${status}`, label: statusLabel[status], group: 'Status', isChecked: model.query.status.includes(status) })),
  ...PRIORITIES.map(priority => ({
    value: `priority:${priority}`,
    label: priorityLabel[priority],
    group: 'Priority',
    isChecked: model.query.priority.includes(priority),
  })),
  { value: 'assignee:none', label: 'No assignee', group: 'Assignee', isChecked: model.query.assignee.includes('none') },
  ...model.members.map(member => ({
    value: `assignee:${member.id}`,
    label: member.name,
    group: 'Assignee',
    isChecked: model.query.assignee.includes(member.id),
  })),
  ...LABELS.map(label => ({ value: `label:${label.id}`, label: label.name, group: 'Label', isChecked: model.query.label.includes(label.id) })),
]

const commandItems = (model: Model): ReadonlyArray<Picker.PickerItem> => {
  const selected = model.issues.find(issue => issue.id === model.selectedId)
  return [
    { value: 'create', label: 'Create new issue', group: 'Issues', shortcut: 'C' },
    ...(selected === undefined
      ? []
      : [
          { value: 'status', label: `Change status of ${selected.identifier}…`, group: selected.identifier, shortcut: 'S' },
          { value: 'priority', label: `Set priority of ${selected.identifier}…`, group: selected.identifier, shortcut: 'P' },
          { value: 'assignee', label: `Assign ${selected.identifier} to…`, group: selected.identifier, shortcut: 'A' },
          { value: 'labels', label: `Change labels of ${selected.identifier}…`, group: selected.identifier, shortcut: 'L' },
          { value: 'open', label: `Open ${selected.identifier}`, group: selected.identifier, keywords: selected.title },
        ]),
    // Extensions' entries titled with the selected issue's identifier join
    // its group (the picker groups neighbours).
    ...extensionItems(model, card => selected !== undefined && card.content.title === selected.identifier),
    { value: 'filter', label: 'Filter…', group: 'View', keywords: 'status priority label assignee' },
    {
      value: 'layout',
      label: model.query.layout === 'board' ? 'Switch to list layout' : 'Switch to board layout',
      group: 'View',
      shortcut: 'Ctrl B',
    },
    ...(hasFilters(model.query) ? [{ value: 'clear', label: 'Clear filters', group: 'View' }] : []),
    { value: 'theme', label: model.me.isDark ? 'Switch to light theme' : 'Switch to dark theme', group: 'View' },
    { value: 'go:/my-issues', label: 'Go to My issues', group: 'Navigation', shortcut: 'G M' },
    { value: 'go:/issues', label: 'Go to All issues', group: 'Navigation' },
    ...TEAMS.map(team => ({ value: `go:/team/${team.key}`, label: `Go to ${team.name}`, group: 'Navigation', shortcut: `G ${team.key.charAt(0)}` })),
    ...VIEWS.map(view => ({ value: `go:${view.href}`, label: `Open view: ${view.label}`, group: 'Navigation' })),
    // The other extensions' entries: those titled Navigation join the group above.
    ...extensionItems(model, card => card.content.title === 'Navigation'),
    ...extensionItems(model, card => card.content.title !== 'Navigation' && (selected === undefined || card.content.title !== selected.identifier)),
    ...model.issues
      .filter(inScope(model))
      .slice()
      .sort(compareIssues)
      .map(issue => ({ value: `issue:${issue.identifier}`, label: `${issue.identifier} ${issue.title}`, group: 'Issues in this view', keywords: statusLabel[issue.status] })),
  ]
}

/** The palette entries of the extensions' cards that `include` picks. */
const extensionItems = (model: Model, include: (card: SlotCard) => boolean): ReadonlyArray<Picker.PickerItem> =>
  model.paletteCards.filter(include).flatMap(card => [
    ...card.content.actions.map((action, index) => ({ value: `ext:${index}:${card.id}`, label: action.label, group: card.content.title })),
    ...card.content.items.flatMap((item, index) =>
      item.href !== null && isAppPath(item.href)
        ? [{ value: `extgo:${index}:${card.id}`, label: item.label, group: card.content.title, keywords: item.detail ?? '' }]
        : [],
    ),
  ])

/** A path of this app (not another site). */
const isAppPath = (href: string) => href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')

/** The card and position named by a palette value `ext:<index>:<card id>`. */
const extensionEntry = (model: Model, value: string) => {
  const [, index = '', ...rest] = value.split(':')
  const card = model.paletteCards.find(candidate => candidate.id === rest.join(':'))
  return card === undefined ? undefined : { card, index: Number(index) }
}

const toggle = <A>(values: ReadonlyArray<A>, value: A): ReadonlyArray<A> =>
  values.includes(value) ? values.filter(candidate => candidate !== value) : [...values, value]

const decodeStatus = S.decodeUnknownOption(Status)
const decodePriority = S.decodeUnknownOption(Priority)

/** The query a filter choice leads to, or undefined for a value the browser made up. */
const toggledFilter = (model: Model, value: string): Query | undefined => {
  const [dimension, raw = ''] = value.split(':')
  const query = model.query
  return dimension === 'status'
    ? Option.match(decodeStatus(raw), { onNone: () => undefined, onSome: status => ({ ...query, status: toggle(query.status, status) }) })
    : dimension === 'priority'
      ? Option.match(decodePriority(Number(raw)), {
          onNone: () => undefined,
          onSome: priority => ({ ...query, priority: toggle(query.priority, priority) }),
        })
      : dimension === 'assignee' && (raw === 'none' || model.members.some(member => member.id === raw))
        ? { ...query, assignee: toggle(query.assignee, raw) }
        : dimension === 'label' && labelById(raw) !== undefined
          ? { ...query, label: toggle(query.label, raw) }
          : undefined
}

const sameQuery = (a: Query, b: Query): boolean => searchForQuery(a) === searchForQuery(b)
const sameScope = (a: Scope, b: Scope): boolean => basePath(a) === basePath(b)

// REFS (focus and scrolling after a render)

const SearchInput = Html.ref('SearchInput', 'input')
const DraftTitle = Html.ref('DraftTitle', 'input')
const Row = Html.ref('IssueRow', 'div')

// SUBSCRIPTIONS

// The same Message for every session per workspace change (built once).
const gotWorkspace = memoizeLast((state: Pick<WorkspaceState, 'members' | 'issues'>) =>
  Message.GotWorkspace({ members: state.members, issues: state.issues }),
)
// One object per state, so `memoizeLast` sees the same input for every session.
const sharedSlice = memoizeLast((state: WorkspaceState) => ({ members: state.members, issues: state.issues }))

const workspaceChanges = Subscription.make(
  'workspace',
  Stream.unwrap(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return workspace.changes.pipe(
        // Comments and activity do not change the list.
        Stream.changesWith((a, b) => a.members === b.members && a.issues === b.issues),
        Stream.map(state => gotWorkspace(sharedSlice(state))),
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

/** Badges extensions show on issues: one shared stream for every session. */
const badgeChanges = Subscription.make(
  'badges',
  Stream.unwrap(
    Contributions.use(contributions =>
      Effect.succeed(contributions.slotBadges(ISSUES_BADGES, {}, { shared: true }).pipe(Stream.map(badges => Message.GotBadges({ badges })))),
    ),
  ),
)

/** The palette's extension entries, read only while it is open, for the
 *  member and the issue selected then. Closed, it empties them. */
const paletteCards = (open: boolean, memberId: string, issueId: string, identifier: string) =>
  Subscription.make('paletteCards', [open, memberId, issueId, identifier] as const, ([open, memberId, issueId, identifier]) =>
    open
      ? Stream.unwrap(
          Contributions.use(contributions =>
            Effect.succeed(
              contributions
                .slotCards(ISSUES_PALETTE, { memberId, issueId, identifier }, { shared: true })
                .pipe(Stream.map(cards => Message.GotPaletteCards({ cards }))),
            ),
          ),
        )
      : Stream.make(Message.GotPaletteCards({ cards: [] })),
  )

/** A new URL in the session (a sidebar link, back/forward): its props come
 *  through onUrlChange, and this moves the Model there. */
const urlChanges = (props: Props) =>
  Subscription.make('url', props.url, () => Stream.make(Message.ChangedUrl({ scope: props.scope, query: props.query })))

// VIEW HELPERS

export const counts = (model: Pick<Model, 'issues' | 'me'>): NavCounts => ({
  my: model.issues.filter(issue => issue.assigneeId === model.me.id && !isClosed(issue.status)).length,
  ENG: model.issues.filter(issue => issue.team === 'ENG' && !isClosed(issue.status)).length,
  DES: model.issues.filter(issue => issue.team === 'DES' && !isClosed(issue.status)).length,
})

const scopeTitle = (scope: Scope): string =>
  scope._tag === 'Team' ? teamName(scope.team) : scope._tag === 'Mine' ? 'My issues' : 'All issues'

const activeHref = (model: Model): string => {
  const base = basePath(model.scope)
  const search = searchForQuery(model.query)
  const view = VIEWS.find(candidate => candidate.href === `${base}${search}`)
  if (view !== undefined) return view.href
  return model.query.layout === 'board' && model.scope._tag === 'Team' ? `${base}?view=board` : base
}

const anchorName = (key: string) => `--anchor-${key.replace(/[^a-zA-Z0-9-]/g, '-')}`

const memberOf = (members: ReadonlyArray<Member>, id: string | null): Member | undefined =>
  id === null ? undefined : members.find(member => member.id === id)

const filterField = (value: string): Picker.PickerField => {
  const dimension = value.split(':')[0]
  return dimension === 'status' ? 'status' : dimension === 'priority' ? 'priority' : dimension === 'assignee' ? 'assignee' : 'labels'
}

const HELP_SHORTCUTS: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
  [['J', 'K'], 'Move the selection'],
  [['Enter'], 'Open the selected issue'],
  [['C'], 'Create an issue'],
  [['S'], 'Change status'],
  [['P'], 'Change priority'],
  [['A'], 'Change assignee'],
  [['L'], 'Change labels'],
  [['/'], 'Search'],
  [['⌘', 'K'], 'Command palette'],
  [['G', 'M'], 'Go to My issues'],
  [['⌘', 'B'], 'Switch list and board'],
  [['?'], 'Show these shortcuts'],
]

const DRAG_TYPE = 'application/x-linear-issue'

const BADGE_TONE: Readonly<Record<BadgeTone, string>> = {
  neutral: 'bg-muted text-muted-foreground',
  info: 'bg-blue-500/10 text-blue-700 dark:text-blue-400',
  success: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  warning: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  danger: 'bg-destructive/10 text-destructive',
}

const badgesOf = (model: Pick<Model, 'badges'>, issue: Issue): ReadonlyArray<SlotBadge> =>
  model.badges.filter(badge => badge.target === issue.id)

const propertyButtonClass =
  'flex h-7 items-center gap-1.5 rounded-md border px-2 text-[12px] font-medium text-foreground/80 hover:bg-accent hover:text-foreground'

// COMPONENT

export const IssueList = Html.component({
  name: 'IssueList',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => {
    const model: Model = {
      me: $.props.me,
      extensionNav: $.props.extensionNav,
      scope: $.props.scope,
      query: $.props.query,
      members: $.props.members,
      issues: $.props.issues,
      selectedId: null,
      collapsed: [],
      picker: null,
      draft: null,
      toast: null,
      dragging: null,
      dropTarget: null,
      seq: 0,
      isHelpOpen: false,
      paletteCards: [],
      badges: $.props.badges,
    }
    // The title field has `autofocus` for this first render.
    return $.props.isCreating ? { ...model, draft: emptyDraft(model, null) } : model
  },
  update: ($, message) => {
    const model = $.model
    const done = () => Message.CompletedChange()

    const withQuery = (next: Model, query: Query) =>
      $.evolve({ ...next, query }).run(ReplaceUrl.make({ url: `${basePath(next.scope)}${searchForQuery(query)}` }))

    const openDraft = (next: Model, status: Status | null) =>
      $.evolve({ ...next, picker: null, draft: emptyDraft(next, status) }).run(HtmlCommand.focus(DraftTitle, done))

    const openPicker = (next: Model, opened: Picker.Picker) => {
      const picker = Picker.isMultiSelect(opened.field) ? opened : { ...opened, active: Picker.checkedIndex(pickerItems(next, opened)) }
      return $.evolve({ ...next, picker }).run(HtmlCommand.focus(Picker.PickerInput, done))
    }

    const showToast = (next: Model, text: string, href: string | null) => {
      const seq = next.seq + 1
      return $.evolve({ ...next, seq, toast: { text, href, seq } }).run(
        Expire.make({ seq }).pipe(Command.map(seq => Message.ExpiredToast({ seq }))),
      )
    }

    const updateIssues = (changes: ReadonlyArray<IssueChange>) =>
      UpdateIssues.make({ changes, actorId: model.me.id }).pipe(
        Command.map(outcome => (outcome._tag === 'Done' ? done() : Message.FailedChange({ reason: outcome.reason }))),
      )

    const setTheme = () => SetTheme.make({ memberId: model.me.id, isDark: !model.me.isDark }).pipe(Command.map(done))

    const load = (url: string) => LoadUrl.make({ url })

    /** A choice in a property picker. */
    const chooseProperty = (picker: Picker.Picker, value: string) => {
      if (picker.target === 'draft') {
        const draft = model.draft
        if (draft === null) return $.evolve({ picker: null })
        const close = (next: Draft) => $.evolve({ draft: next, picker: null }).run(HtmlCommand.focus(DraftTitle, done))
        switch (picker.field) {
          case 'status':
            return Option.match(decodeStatus(value), { onNone: () => model, onSome: status => close({ ...draft, status }) })
          case 'priority':
            return Option.match(decodePriority(Number(value)), { onNone: () => model, onSome: priority => close({ ...draft, priority }) })
          case 'assignee':
            return value === 'none'
              ? close({ ...draft, assigneeId: null })
              : model.members.some(member => member.id === value)
                ? close({ ...draft, assigneeId: value })
                : model
          case 'labels':
            return labelById(value) === undefined ? model : $.evolve({ draft: { ...draft, labelIds: toggle(draft.labelIds, value) } })
          case 'team':
            return Option.match(decodeTeam(value), { onNone: () => model, onSome: team => close({ ...draft, team }) })
          default:
            return model
        }
      }
      const issues = targetIssues(model, picker)
      if (issues.length === 0) return $.evolve({ picker: null })
      return Option.match(patchFor(picker.field, value, issues, model.members), {
        onNone: () => model,
        // Labels stay open for several toggles, like Linear's.
        onSome: changes => $.evolve({ picker: Picker.isMultiSelect(picker.field) ? picker : null }).run(updateIssues(changes)),
      })
    }

    const runCommand = (value: string) => {
      const closed = { ...model, picker: null }
      const selected = model.issues.find(issue => issue.id === model.selectedId)
      if (value.startsWith('go:')) {
        const href = value.slice(3)
        const isKnown =
          href === '/my-issues' || href === '/issues' || TEAMS.some(team => href === `/team/${team.key}`) || VIEWS.some(view => view.href === href)
        return isKnown ? $.evolve(closed).run(load(href)) : model
      }
      // An extension's entry, offered by the palette (checked in `choose`).
      if (value.startsWith('ext:')) {
        const found = extensionEntry(model, value)
        const action = found?.card.content.actions[found.index]
        return action === undefined
          ? model
          : $.evolve(closed).run(
              RunExtensionCommand.make({ command: action.command, args: action.args, memberId: model.me.id }).pipe(
                Command.map(message => Message.CompletedExtensionAction({ message })),
              ),
            )
      }
      if (value.startsWith('extgo:')) {
        const found = extensionEntry(model, value)
        const href = found?.card.content.items[found.index]?.href
        return href === undefined || href === null || !isAppPath(href) ? model : $.evolve(closed).run(load(href))
      }
      if (value.startsWith('issue:')) {
        const issue = model.issues.find(candidate => candidate.identifier === value.slice(6))
        return issue === undefined ? model : $.evolve(closed).run(load(`/issue/${issue.identifier}`))
      }
      switch (value) {
        case 'create':
          return openDraft(closed, null)
        case 'status':
        case 'priority':
        case 'assignee':
        case 'labels':
          return selected === undefined ? $.evolve(closed) : openPicker(closed, Picker.open(value, 'issues', [selected.id], null))
        case 'open':
          return selected === undefined ? $.evolve(closed) : $.evolve(closed).run(load(`/issue/${selected.identifier}`))
        case 'filter':
          return openPicker(closed, Picker.open('filter', 'filter', [], null))
        case 'layout':
          return withQuery(closed, { ...model.query, layout: model.query.layout === 'board' ? 'list' : 'board' })
        case 'clear':
          return withQuery(closed, { ...model.query, status: [], priority: [], assignee: [], label: [] })
        case 'theme':
          return $.evolve(closed).run(setTheme())
        default:
          return model
      }
    }

    const choose = (value: string) => {
      const picker = model.picker
      if (picker === null) return model
      // Only values the picker offers are accepted (the browser may post anything).
      if (!pickerItems(model, picker).some(item => item.value === value)) return model
      switch (picker.target) {
        case 'filter': {
          const query = toggledFilter(model, value)
          return query === undefined ? model : withQuery(model, query)
        }
        case 'palette':
          return runCommand(value)
        default:
          return chooseProperty(picker, value)
      }
    }

    const moveSelection = (delta: 1 | -1) => {
      const order = navigationOrder(model)
      if (order.length === 0) return model
      const index = order.findIndex(issue => issue.id === model.selectedId)
      const next = order[index === -1 ? (delta === 1 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, index + delta))]
      return next === undefined
        ? model
        : $.evolve({ selectedId: next.id }).run(HtmlCommand.scrollIntoView(Row.at(next.identifier), done, { block: 'nearest' }))
    }

    const submitDraft = () => {
      const draft = model.draft
      if (draft === null || draft.isSaving) return model
      const result = validate(NewIssue, {
        team: draft.team,
        title: draft.title.trim(),
        description: draft.description.trim(),
        status: draft.status,
        priority: draft.priority,
        assigneeId: draft.assigneeId,
        labelIds: draft.labelIds,
      })
      if (!result.ok) return $.evolve({ draft: { ...draft, errors: result.errors } }).run(HtmlCommand.focus(DraftTitle, done))
      return $.evolve({ draft: { ...draft, errors: {}, isSaving: true } }).run(
        CreateIssue.make({ input: result.value, actorId: model.me.id }).pipe(
          Command.map(created =>
            created._tag === 'Created'
              ? Message.SucceededCreate({ id: created.id, identifier: created.identifier })
              : Message.FailedCreate({ reason: created.reason }),
          ),
        ),
      )
    }

    const onShortcut = (shortcut: Shortcut) => {
      const selected = model.issues.find(issue => issue.id === model.selectedId)
      const property = (field: Picker.PickerField) =>
        selected === undefined || model.picker !== null || model.draft !== null
          ? model
          : openPicker(model, Picker.open(field, 'issues', [selected.id], null))
      switch (shortcut) {
        case 'create':
          return model.draft === null ? openDraft(model, null) : model
        case 'down':
          return moveSelection(1)
        case 'up':
          return moveSelection(-1)
        case 'open':
          return selected === undefined ? model : $.run(load(`/issue/${selected.identifier}`))
        case 'status':
        case 'priority':
        case 'assignee':
        case 'labels':
          return property(shortcut)
        case 'search':
          return $.run(HtmlCommand.focus(SearchInput, done))
        case 'palette':
          return model.picker?.field === 'command'
            ? $.evolve({ picker: null })
            : openPicker(model, Picker.open('command', 'palette', [], null))
        case 'escape':
          return model.picker !== null
            ? $.evolve({ picker: null })
            : model.draft !== null
              ? $.evolve({ draft: null })
              : $.evolve({ selectedId: null })
        case 'goMyIssues':
          return $.run(load('/my-issues'))
        case 'goEngineering':
          return $.run(load('/team/ENG'))
        case 'goDesign':
          return $.run(load('/team/DES'))
        case 'toggleLayout':
          return withQuery(model, { ...model.query, layout: model.query.layout === 'board' ? 'list' : 'board' })
        case 'help':
          return $.evolve({ isHelpOpen: true })
      }
    }

    return Message.match(message, {
      ChangedSearch: ({ search }) => withQuery(model, { ...model.query, search: search.slice(0, 100) }),
      ClickedLayout: ({ layout }) => withQuery(model, { ...model.query, layout }),
      ClickedCreate: ({ status }) => openDraft(model, status),
      ClickedOpenPicker: ({ field, target, issueId, anchor }) => {
        if (target === 'issues') {
          const issue = model.issues.find(candidate => candidate.id === issueId)
          return issue === undefined || field === 'filter' || field === 'command' || field === 'team'
            ? model
            : openPicker({ ...model, selectedId: issue.id }, Picker.open(field, 'issues', [issue.id], anchor))
        }
        if (target === 'draft') {
          return model.draft === null || field === 'filter' || field === 'command' ? model : openPicker(model, Picker.open(field, 'draft', [], anchor))
        }
        return openPicker(model, Picker.open(target === 'filter' ? 'filter' : 'command', target, [], anchor))
      },
      ChangedPickerQuery: ({ query }) =>
        model.picker === null ? model : $.evolve({ picker: { ...model.picker, query: query.slice(0, 100), active: 0 } }),
      PressedPickerKey: ({ key }) => {
        const picker = model.picker
        if (picker === null) return model
        const action = Picker.keyAction(picker, pickerItems(model, picker), key)
        switch (action._tag) {
          case 'move':
            return $.evolve({ picker: { ...picker, active: action.active } }).run(
              HtmlCommand.scrollIntoView(Picker.PickerOption.at(action.active), done, { block: 'nearest' }),
            )
          case 'choose':
            return choose(action.value)
          case 'close':
            return model.draft !== null ? $.evolve({ picker: null }).run(HtmlCommand.focus(DraftTitle, done)) : $.evolve({ picker: null })
          case 'none':
            return model
        }
      },
      ClickedPickerItem: ({ value }) => choose(value),
      ClickedClosePicker: () => $.evolve({ picker: null }),
      ClickedRemoveFilter: ({ dimension }) => withQuery(model, { ...model.query, [dimension]: [] }),
      ClickedClearFilters: () => withQuery(model, { ...model.query, status: [], priority: [], assignee: [], label: [] }),
      ClickedToggleGroup: ({ status }) => $.evolve({ collapsed: toggle(model.collapsed, status) }),
      ClickedToggleTheme: () => $.run(setTheme()),
      ChangedDraftTitle: ({ title }) =>
        model.draft === null ? model : $.evolve({ draft: { ...model.draft, title, errors: { ...model.draft.errors, title: '' } } }),
      ChangedDraftDescription: ({ description }) => (model.draft === null ? model : $.evolve({ draft: { ...model.draft, description } })),
      SubmittedDraft: submitDraft,
      ClickedCloseDraft: () => $.evolve({ draft: null, picker: null }),
      ClickedDismissToast: () => $.evolve({ toast: null }),
      StartedDrag: ({ id }) => (model.issues.some(issue => issue.id === id) ? $.evolve({ dragging: id, dropTarget: null, picker: null }) : model),
      EnteredColumn: ({ status }) => (model.dragging === null ? model : $.evolve({ dropTarget: status })),
      DroppedOnColumn: ({ status, id }) => {
        const issue = model.issues.find(candidate => candidate.id === id)
        const dropped = { dragging: null, dropTarget: null }
        return issue === undefined || issue.status === status
          ? $.evolve(dropped)
          : $.evolve({ ...dropped, selectedId: issue.id }).run(updateIssues([{ id: issue.id, patch: { status } }]))
      },
      EndedDrag: () => $.evolve({ dragging: null, dropTarget: null }),
      PressedShortcut: ({ shortcut }) => onShortcut(shortcut as Shortcut),
      ClosedHelp: () => $.evolve({ isHelpOpen: false }),
      MovedSelection: ({ elementId }) => {
        const issue = navigationOrder(model).find(candidate => `row-${candidate.identifier}` === elementId)
        return issue === undefined ? model : $.evolve({ selectedId: issue.id })
      },
      ChangedUrl: ({ scope, query }) =>
        sameScope(scope, model.scope) && sameQuery(query, model.query)
          ? model
          : $.evolve({ scope, query, selectedId: null, picker: null }),
      GotWorkspace: ({ members, issues }) => {
        const me = members.find(member => member.id === model.me.id) ?? model.me
        // A selection or picker on an issue someone deleted goes away.
        const selectedId = issues.some(issue => issue.id === model.selectedId) ? model.selectedId : null
        const picker =
          model.picker !== null && model.picker.target === 'issues' && !model.picker.issueIds.every(id => issues.some(issue => issue.id === id))
            ? null
            : model.picker
        return $.evolve({ me, members, issues, selectedId, picker })
      },
      SucceededCreate: ({ id, identifier }) => showToast({ ...model, draft: null, selectedId: id }, `Created ${identifier}`, `/issue/${identifier}`),
      FailedCreate: ({ reason }) =>
        model.draft === null ? model : $.evolve({ draft: { ...model.draft, isSaving: false, errors: { '': reason } } }),
      CompletedChange: () => model,
      FailedChange: ({ reason }) => showToast(model, reason, null),
      ExpiredToast: ({ seq }) => (model.toast?.seq === seq ? $.evolve({ toast: null }) : model),
      GotExtensionNav: ({ entries }) => $.evolve({ extensionNav: entries }),
      GotPaletteCards: ({ cards }) => $.evolve({ paletteCards: cards }),
      GotBadges: ({ badges }) => $.evolve({ badges }),
      CompletedExtensionAction: ({ message }) => showToast(model, message, null),
      Ignored: () => model,
    })
  },
  subscriptions: $ => {
    const model = $.model
    const hasOverlay = model.picker !== null || model.draft !== null || model.isHelpOpen
    const selected = model.issues.find(issue => issue.id === model.selectedId)
    return [
      workspaceChanges,
      extensionNavChanges,
      badgeChanges,
      paletteCards(model.picker?.target === 'palette', model.me.id, selected?.id ?? '', selected?.identifier ?? ''),
      urlChanges($.props),
      shortcuts(hasOverlay, shortcut => Message.PressedShortcut({ shortcut }), model.query.layout === 'list'),
    ]
  },
  head: $ => [Head.title(`${scopeTitle($.model.scope)} · Linear`)],
  view: (h, model) => {
    const visible = visibleIssues(model)
    const groups = groupsOf(visible, model.query.layout)
    const active = activeHref(model)
    const hasOverlay = model.picker !== null || model.draft !== null || model.isHelpOpen

    const openPickerButton = (config: {
      readonly field: Picker.PickerField
      readonly target: Picker.Picker['target']
      readonly issueId: string | null
      readonly anchorKey: string
      readonly label: string
      readonly className: string
      readonly id?: string
    }) => {
      const anchor = anchorName(config.anchorKey)
      return h.button
        .attrs({ type: 'button', id: config.id, 'aria-label': config.label, title: config.label, 'aria-haspopup': 'dialog' })
        .class(config.className)
        .style({ anchorName: anchor })
        .on('click', Message.ClickedOpenPicker({ field: config.field, target: config.target, issueId: config.issueId, anchor }))
    }

    // HEADER

    const scope = model.scope
    const view = VIEWS.find(candidate => candidate.href === active)
    const header = h.header
      .attr('id', 'header')
      .class('flex h-12 shrink-0 items-center gap-2 border-b px-4')
      .children(
        scope._tag === 'Team' ? teamBadge(h, TEAMS.find(team => team.key === scope.team)?.color ?? 'bg-slate-500', scope.team.charAt(0)) : undefined,
        h.h1.class('text-[13px] font-semibold').children(scopeTitle(scope)),
        view === undefined ? undefined : Icon(h, { name: 'chevron-right', className: 'size-3.5 text-muted-foreground' }),
        view === undefined ? undefined : h.span.class('text-[13px] font-medium').children(view.label),
        h.div
          .attrs({ role: 'group', 'aria-label': 'Layout' })
          .class('ml-3 flex items-center rounded-md border p-0.5')
          .children(
            ...(['list', 'board'] as const).map(layout =>
              h.button
                .key(layout)
                .attrs({
                  type: 'button',
                  id: `layout-${layout}`,
                  'aria-pressed': model.query.layout === layout ? 'true' : 'false',
                  'aria-label': layout === 'list' ? 'List layout' : 'Board layout',
                  title: layout === 'list' ? 'List' : 'Board',
                })
                .class(
                  'flex h-6 items-center gap-1.5 rounded-[5px] px-2 text-[12px] font-medium text-muted-foreground hover:text-foreground',
                  model.query.layout === layout && 'bg-accent text-foreground shadow-xs',
                )
                .on('click', Message.ClickedLayout({ layout }))
                .children(Icon(h, { name: layout === 'list' ? 'list' : 'columns-3', className: 'size-3.5' }), layout === 'list' ? 'List' : 'Board'),
            ),
          ),
        h.div.class('flex-1'),
        h.div
          .class('relative w-56')
          .children(
            h.span
              .class('pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground')
              .children(Icon(h, { name: 'search', className: 'size-3.5' })),
            Input(h, {
              id: 'search',
              className: 'h-7 pl-7 text-[13px] md:text-[13px] shadow-none',
              element: h.input
                .ref(SearchInput)
                .attrs({ type: 'search', placeholder: 'Search issues…', 'aria-label': 'Search issues', autocomplete: 'off' }),
              props: { value: model.query.search },
              onUpdate: ({ value }) => Message.ChangedSearch({ search: value }),
            }),
            h.span.class('pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2').children(hint(h, '/')),
          ),
        Button(h, {
          element: h.button.attr('id', 'new-issue'),
          size: 'xs',
          className: 'h-7 px-2.5 text-[12px]',
          onPress: Message.ClickedCreate({ status: null }),
        }).children(Icon(h, { name: 'plus', className: 'size-3.5' }), 'New issue'),
      )

    // FILTER BAR

    const query = model.query
    const memberName = (id: string) => (id === 'none' ? 'No assignee' : firstName(model.members.find(member => member.id === id)?.name ?? id))
    const chip = (dimension: typeof FilterDimension.Type, label: string, values: ReadonlyArray<string>) =>
      values.length === 0
        ? undefined
        : h.div
            .key(dimension)
            .attr('data-filter', dimension)
            .class('flex h-6 items-center overflow-hidden rounded-md border text-[12px]')
            .children(
              h.span.class('px-2 text-muted-foreground').children(label),
              h.span.class('border-l px-2 text-muted-foreground').children(values.length > 1 ? 'is any of' : 'is'),
              h.span.class('max-w-56 truncate border-l px-2 font-medium').children(values.join(', ')),
              h.button
                .attrs({ type: 'button', 'aria-label': `Remove ${label} filter` })
                .class('flex h-full items-center border-l px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground')
                .on('click', Message.ClickedRemoveFilter({ dimension }))
                .children(Icon(h, { name: 'x', className: 'size-3' })),
            )
    const filterBar = h.div
      .attr('id', 'filter-bar')
      .class('flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 border-b px-4 py-1.5')
      .children(
        openPickerButton({
          id: 'filter-button',
          field: 'filter',
          target: 'filter',
          issueId: null,
          anchorKey: 'filter',
          label: 'Filter',
          className: 'flex h-6 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground',
        }).children(Icon(h, { name: 'list-filter', className: 'size-3.5' }), 'Filter'),
        chip('status', 'Status', query.status.map(status => statusLabel[status])),
        chip('priority', 'Priority', query.priority.map(priority => priorityLabel[priority])),
        chip('assignee', 'Assignee', query.assignee.map(memberName)),
        chip('label', 'Label', query.label.map(id => labelById(id)?.name ?? id)),
        hasFilters(query)
          ? h.button
              .key('clear')
              .attr('type', 'button')
              .class('h-6 rounded-md px-2 text-[12px] text-muted-foreground hover:bg-accent hover:text-foreground')
              .on('click', Message.ClickedClearFilters())
              .children('Clear')
          : undefined,
      )

    /** Badges extensions show on an issue. */
    const badgeChips = (issue: Issue) =>
      badgesOf(model, issue).map(badge =>
        h.span
          .attr('data-badge', badge.source)
          .class('shrink-0 rounded px-1.5 py-px text-[11px] font-medium', BADGE_TONE[badge.tone])
          .children(badge.label),
      )

    // LIST

    const issueRow = (issue: Issue) => {
      const assignee = memberOf(model.members, issue.assigneeId)
      const isSelected = issue.id === model.selectedId
      return h.div
        .key(issue.id)
        .ref(Row.at(issue.identifier))
        .attrs({ id: `row-${issue.identifier}`, 'data-selected': String(isSelected), 'data-status': issue.status })
        .class(
          'group relative flex h-[38px] items-center gap-2 border-b border-border/60 pr-4 pl-3 text-[13px] transition-colors hover:bg-accent/60',
          // Styled from data-selected, which the list's Mount moves before the server answers.
          'data-[selected=true]:bg-accent data-[selected=true]:before:absolute data-[selected=true]:before:inset-y-0 data-[selected=true]:before:left-0 data-[selected=true]:before:w-0.5 data-[selected=true]:before:bg-primary',
        )
        .children(
          // The whole row opens the issue; the property buttons sit above the link.
          h.a.attrs({ href: `/issue/${issue.identifier}`, 'aria-label': `${issue.identifier} ${issue.title}` }).class('absolute inset-0'),
          openPickerButton({
            field: 'priority',
            target: 'issues',
            issueId: issue.id,
            anchorKey: `priority-${issue.identifier}`,
            label: `Priority: ${priorityLabel[issue.priority]}`,
            className: 'relative z-10 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent',
          }).children(priorityIcon(h, issue.priority)),
          h.span.class('w-[52px] shrink-0 text-[12px] tabular-nums text-muted-foreground').children(issue.identifier),
          openPickerButton({
            field: 'status',
            target: 'issues',
            issueId: issue.id,
            anchorKey: `status-${issue.identifier}`,
            label: `Status: ${statusLabel[issue.status]}`,
            className: 'relative z-10 flex size-6 shrink-0 items-center justify-center rounded hover:bg-accent',
          }).children(statusIcon(h, issue.status)),
          h.span.class('min-w-0 flex-1 truncate font-medium', isClosed(issue.status) && 'text-muted-foreground').children(issue.title),
          ...badgeChips(issue),
          h.span.class('hidden shrink-0 items-center gap-1 md:flex').children(...issue.labelIds.map(id => labelChip(h, id))),
          h.span.class('w-12 shrink-0 text-right text-[12px] text-muted-foreground').children(formatDate(issue.createdAt)),
          openPickerButton({
            field: 'assignee',
            target: 'issues',
            issueId: issue.id,
            anchorKey: `assignee-${issue.identifier}`,
            label: assignee === undefined ? 'Assign' : `Assignee: ${assignee.name}`,
            className: 'relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-accent',
          }).children(avatar(h, assignee, 'sm')),
        )
    }

    const newInGroup = (status: Status) =>
      h.button
        .attrs({ type: 'button', 'aria-label': `New issue in ${statusLabel[status]}`, title: `New issue in ${statusLabel[status]}` })
        .class('flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground')
        .on('click', Message.ClickedCreate({ status }))
        .children(Icon(h, { name: 'plus', className: 'size-3.5' }))

    const groupHeader = (group: Group, isCollapsed: boolean) =>
      h.div
        .attr('data-group', group.status)
        .class('sticky top-0 z-20 flex h-9 items-center gap-2 border-b bg-muted/70 pr-3 pl-3 backdrop-blur supports-[backdrop-filter]:bg-muted/60')
        .children(
          h.button
            .attrs({ type: 'button', 'aria-expanded': isCollapsed ? 'false' : 'true', 'aria-label': `${statusLabel[group.status]}: ${group.issues.length} issues` })
            .class('flex flex-1 items-center gap-2 text-left')
            .on('click', Message.ClickedToggleGroup({ status: group.status }))
            .children(
              Icon(h, { name: isCollapsed ? 'chevron-right' : 'chevron-down', className: 'size-3 text-muted-foreground' }),
              statusIcon(h, group.status),
              h.span.class('text-[13px] font-medium').children(statusLabel[group.status]),
              h.span.attr('data-count', '').class('text-[13px] text-muted-foreground tabular-nums').children(String(group.issues.length)),
            ),
          newInGroup(group.status),
        )

    const filtered = hasFilters(model.query) || model.query.search !== ''
    const emptyState = h.div
      .class('flex flex-1 flex-col items-center justify-center gap-3 py-24 text-center')
      .children(
        h.div.class('flex size-10 items-center justify-center rounded-lg border text-muted-foreground').children(Icon(h, { name: 'inbox', className: 'size-5' })),
        h.p.class('text-[14px] font-medium').children(filtered ? 'No issues match' : 'No issues here'),
        h.p.class('max-w-xs text-[13px] text-muted-foreground').children(filtered ? 'Try removing a filter or changing the search.' : 'Create the first one with C.'),
      )

    const listView = h.div
      .key('list')
      .attrs({ id: 'issue-list', role: 'list', 'aria-label': 'Issues' })
      .class('min-h-0 flex-1 overflow-y-auto')
      // J/K move the selection here before the server answers.
      .onMount(Mount.map(RovingSelection({ enabled: !hasOverlay }), moved => (S.is(Moved)(moved) ? Message.MovedSelection(moved) : Message.Ignored())))
      .children(
        ...(groups.every(group => group.issues.length === 0)
          ? [emptyState]
          : groups
              .filter(group => group.issues.length > 0)
              .map(group => {
                const isCollapsed = model.collapsed.includes(group.status)
                return h.section
                  .key(group.status)
                  .attrs({ id: `group-${group.status}`, 'aria-label': statusLabel[group.status] })
                  .children(groupHeader(group, isCollapsed), ...(isCollapsed ? [] : group.issues.map(issueRow)))
              })),
      )

    // BOARD

    const boardCard = (issue: Issue) => {
      const assignee = memberOf(model.members, issue.assigneeId)
      const isSelected = issue.id === model.selectedId
      return h.div
        .key(issue.id)
        .ref(Row.at(issue.identifier))
        .attrs({ id: `row-${issue.identifier}`, 'data-selected': String(isSelected), 'data-status': issue.status })
        // Native drag and drop: the card carries its id, the column takes it.
        .draggable({ [DRAG_TYPE]: issue.id })
        .on('dragstart', Message.StartedDrag({ id: issue.id }))
        .on('dragend', Message.EndedDrag())
        .class(
          'group relative grid cursor-grab gap-2 rounded-lg border bg-card p-3 text-[13px] shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition-colors hover:border-foreground/20 active:cursor-grabbing',
          isSelected && 'border-primary/60 ring-1 ring-primary/40',
        )
        .children(
          h.a
            .attrs({ href: `/issue/${issue.identifier}`, draggable: 'false', 'aria-label': `${issue.identifier} ${issue.title}` })
            .class('absolute inset-0 rounded-lg'),
          h.div
            .class('flex items-center justify-between')
            .children(
              h.span.class('text-[12px] text-muted-foreground').children(issue.identifier),
              openPickerButton({
                field: 'assignee',
                target: 'issues',
                issueId: issue.id,
                anchorKey: `assignee-${issue.identifier}`,
                label: assignee === undefined ? 'Assign' : `Assignee: ${assignee.name}`,
                className: 'relative z-10 rounded-full',
              }).children(avatar(h, assignee, 'sm')),
            ),
          h.div
            .class('flex items-start gap-2')
            .children(
              openPickerButton({
                field: 'status',
                target: 'issues',
                issueId: issue.id,
                anchorKey: `status-${issue.identifier}`,
                label: `Status: ${statusLabel[issue.status]} (move)`,
                className: 'relative z-10 mt-px flex size-[18px] shrink-0 items-center justify-center rounded hover:bg-accent',
              }).children(statusIcon(h, issue.status)),
              h.span.class('line-clamp-2 font-medium leading-snug').children(issue.title),
            ),
          h.div
            .class('flex flex-wrap items-center gap-1')
            .children(
              openPickerButton({
                field: 'priority',
                target: 'issues',
                issueId: issue.id,
                anchorKey: `priority-${issue.identifier}`,
                label: `Priority: ${priorityLabel[issue.priority]}`,
                className: 'relative z-10 flex h-5 w-6 items-center justify-center rounded border text-muted-foreground hover:bg-accent',
              }).children(priorityIcon(h, issue.priority, 'size-3')),
              ...issue.labelIds.map(id => labelChip(h, id)),
              ...badgeChips(issue),
            ),
        )
    }

    const boardView = h.div
      .key('board')
      .attrs({ id: 'issue-list', 'aria-label': 'Board' })
      .class('flex min-h-0 flex-1 gap-3 overflow-x-auto bg-muted p-3')
      .children(
        ...groups.map(group =>
          h.section
            .key(group.status)
            .attrs({ id: `column-${group.status}`, 'aria-label': statusLabel[group.status], 'data-drop-target': String(model.dropTarget === group.status) })
            .dropTarget({ accepts: [DRAG_TYPE], dropEffect: 'move' })
            .on('dragenter', Message.EnteredColumn({ status: group.status }))
            .on('drop', ({ data }) => {
              const id = data[DRAG_TYPE]
              return id === undefined ? Message.EndedDrag() : Message.DroppedOnColumn({ status: group.status, id })
            })
            .class(
              'flex w-[300px] shrink-0 flex-col rounded-lg transition-colors',
              model.dragging !== null && model.dropTarget === group.status && 'bg-primary/5 ring-1 ring-primary/30',
            )
            .children(
              h.div
                .class('flex h-9 shrink-0 items-center gap-2 px-1')
                .children(
                  statusIcon(h, group.status),
                  h.span.class('text-[13px] font-medium').children(statusLabel[group.status]),
                  h.span.attr('data-count', '').class('text-[13px] tabular-nums text-muted-foreground').children(String(group.issues.length)),
                  h.div.class('flex-1'),
                  newInGroup(group.status),
                ),
              h.div.class('flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pb-4').children(...group.issues.map(boardCard)),
            ),
        ),
      )

    // NEW ISSUE DIALOG

    const draftDialog = (draft: Draft) => {
      const team = TEAMS.find(candidate => candidate.key === draft.team) ?? TEAMS[0]!
      const assignee = memberOf(model.members, draft.assigneeId)
      const titleError = draft.errors['title'] ?? ''
      const formError = draft.errors[''] ?? draft.errors['description'] ?? ''
      const property = (field: Picker.PickerField, label: string) =>
        openPickerButton({ id: `draft-${field}`, field, target: 'draft', issueId: null, anchorKey: `draft-${field}`, label, className: propertyButtonClass })
      return h.div
        .attr('id', 'new-issue-layer')
        .class('contents')
        .children(
          h.div.attr('aria-hidden', 'true').class('fixed inset-0 z-30 bg-black/30 dark:bg-black/50').on('click', Message.ClickedCloseDraft()),
          h.form
            .attrs({ id: 'new-issue-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'New issue' })
            .class(
              'fixed top-[12vh] left-1/2 z-30 flex w-[min(720px,calc(100vw-32px))] -translate-x-1/2 flex-col rounded-xl border bg-popover text-popover-foreground shadow-[0_16px_70px_rgb(0_0_0/0.2)]',
            )
            .on('submit', Message.SubmittedDraft(), { preventDefault: true })
            // Mod+Enter anywhere in the dialog creates the issue.
            .on('keydown', HtmlKeyboard.shortcuts([{ key: 'Enter', mod: true, whileTyping: true, message: Message.SubmittedDraft() }]), {
              preventDefault: true,
            })
            .children(
              h.div
                .class('flex items-center gap-2 px-4 pt-3.5')
                .children(
                  property('team', `Team: ${team.name}`).children(teamBadge(h, team.color, team.key.charAt(0), 'size-4 text-[9px]'), team.key),
                  Icon(h, { name: 'chevron-right', className: 'size-3.5 text-muted-foreground' }),
                  h.span.class('text-[13px] text-muted-foreground').children('New issue'),
                  h.div.class('flex-1'),
                  h.button
                    .attrs({ type: 'button', 'aria-label': 'Close' })
                    .class('flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground')
                    .on('click', Message.ClickedCloseDraft())
                    .children(Icon(h, { name: 'x', className: 'size-4' })),
                ),
              h.div
                .class('grid gap-1 px-4 pt-3')
                .children(
                  Input(h, {
                    id: 'draft-title',
                    invalid: titleError !== '',
                    className:
                      'h-9 border-0 px-0 text-[18px] font-semibold shadow-none focus-visible:ring-0 md:text-[18px] dark:bg-transparent aria-invalid:ring-0',
                    element: h.input
                      .ref(DraftTitle)
                      .attrs({ placeholder: 'Issue title', 'aria-label': 'Issue title', autocomplete: 'off', autofocus: '' }),
                    props: { value: draft.title },
                    onUpdate: ({ value }) => Message.ChangedDraftTitle({ title: value }),
                  }),
                  titleError === '' ? undefined : h.p.attr('id', 'draft-title-error').class('text-[12px] text-destructive').children(titleError),
                  TextareaBehavior(h, {
                    value: draft.description,
                    onInput: description => Message.ChangedDraftDescription({ description }),
                    element: h.textarea
                      .attrs({ id: 'draft-description', 'aria-label': 'Description', placeholder: 'Add description…', rows: '4' })
                      .class(
                        'min-h-24 w-full resize-none border-0 bg-transparent px-0 py-1 text-[14px] leading-relaxed outline-none placeholder:text-muted-foreground',
                      ),
                  }),
                ),
              h.div
                .class('flex flex-wrap items-center gap-1.5 px-4 pt-2 pb-3')
                .children(
                  property('status', `Status: ${statusLabel[draft.status]}`).children(statusIcon(h, draft.status), statusLabel[draft.status]),
                  property('priority', `Priority: ${priorityLabel[draft.priority]}`).children(
                    priorityIcon(h, draft.priority, 'text-muted-foreground'),
                    draft.priority === 0 ? 'Priority' : priorityLabel[draft.priority],
                  ),
                  property('assignee', assignee === undefined ? 'Assignee' : `Assignee: ${assignee.name}`).children(
                    avatar(h, assignee, 'xs'),
                    assignee === undefined ? 'Assignee' : firstName(assignee.name),
                  ),
                  property('labels', 'Labels').children(
                    ...(draft.labelIds.length === 0
                      ? [Icon(h, { name: 'tag', className: 'size-3.5 text-muted-foreground' }), 'Labels']
                      : draft.labelIds.map(id =>
                          h.span
                            .key(id)
                            .class('flex items-center gap-1')
                            .children(h.span.class('size-2 rounded-full', labelById(id)?.dot ?? ''), labelById(id)?.name ?? id),
                        )),
                  ),
                ),
              h.div
                .class('flex items-center gap-3 border-t px-4 py-2.5')
                .children(
                  h.p.attrs({ id: 'draft-error', 'aria-live': 'polite' }).class('flex-1 text-[12px] text-destructive').children(formError),
                  h.span.class('text-[12px] text-muted-foreground').children(hint(h, 'Ctrl', 'Enter')),
                  Button(h, {
                    element: h.button.attr('id', 'draft-submit'),
                    type: 'submit',
                    size: 'sm',
                    className: 'h-8 text-[13px]',
                    isLoading: draft.isSaving,
                  }).children(draft.isSaving ? 'Creating…' : 'Create issue'),
                ),
            ),
        )
    }

    // TOAST, PICKER, HELP

    const toast = h.div
      .attrs({ id: 'toast', 'aria-live': 'polite' })
      .class('pointer-events-none fixed right-4 bottom-4 z-50')
      .children(
        model.toast === null
          ? undefined
          : h.div
              .class('pointer-events-auto flex items-center gap-3 rounded-lg border bg-popover px-3.5 py-2.5 text-[13px] shadow-lg')
              .children(
                Icon(h, { name: 'circle-check', className: 'size-4 text-emerald-600' }),
                h.span.class('font-medium').children(model.toast.text),
                model.toast.href === null
                  ? undefined
                  : h.a
                      .attr('href', model.toast.href)
                      .class('font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline')
                      .children('View issue'),
                h.button
                  .attrs({ type: 'button', 'aria-label': 'Dismiss' })
                  .class('text-muted-foreground hover:text-foreground')
                  .on('click', Message.ClickedDismissToast())
                  .children(Icon(h, { name: 'x', className: 'size-3.5' })),
              ),
      )

    const picker = model.picker
    const pickerTitle =
      picker === null || picker.target !== 'issues'
        ? undefined
        : (() => {
            const issues = targetIssues(model, picker)
            return issues.length === 1 ? `${issues[0]?.identifier} ${issues[0]?.title}` : `${issues.length} issues`
          })()
    const pickerLayer = h.div
      .attr('id', 'picker-root')
      .children(
        picker === null
          ? undefined
          : Picker.pickerView(h, {
              picker,
              items: pickerItems(model, picker),
              itemIcon: item =>
                picker.target === 'filter'
                  ? propertyIcon(h, filterField(item.value), item.value.split(':')[1] ?? '', model.members)
                  : picker.target === 'palette'
                    ? undefined
                    : propertyIcon(h, picker.field, item.value, model.members),
              onQuery: query => Message.ChangedPickerQuery({ query }),
              onKey: key => Message.PressedPickerKey({ key }),
              onChoose: value => Message.ClickedPickerItem({ value }),
              onClose: Message.ClickedClosePicker(),
              ...(pickerTitle === undefined ? {} : { title: pickerTitle }),
            }),
      )

    const help = DialogBehavior(h, {
      key: 'help',
      props: { id: 'shortcuts-help', open: model.isHelpOpen },
      onEmit: {
        Opened: () => undefined,
        Closed: () => Message.ClosedHelp(),
      },
      view: dialog =>
        h.div.attr('id', 'help').children(
          dialog.portal(h.div.attr('data-slot', 'dialog'))?.children(
            dialog.backdrop(h.div.class('fixed inset-0 z-50 bg-black/50')),
            dialog.viewport(h.div.class('fixed inset-0 z-50 grid place-items-center p-4')).children(
              dialog
                .popup(h.div.class('relative grid w-full max-w-md gap-4 rounded-lg border bg-background p-6 shadow-lg'))
                .children(
                  h.div
                    .class('flex flex-col gap-2')
                    .children(
                      dialog.title(h.h2.class('text-lg leading-none font-semibold')).children('Keyboard shortcuts'),
                      dialog.description(h.p.class('text-sm text-muted-foreground')).children('Available on every issue list.'),
                    ),
                  h.ul.class('flex flex-col gap-2 text-sm').children(
                    ...HELP_SHORTCUTS.map(([keys, label]) =>
                      h.li
                        .key(label)
                        .class('flex items-center justify-between gap-4')
                        .children(h.span.children(label), h.span.class('flex gap-1').children(...keys.map(key => Kbd(h, { children: [key] })))),
                    ),
                  ),
                  dialog
                    .close(h.button.class('absolute top-4 right-4 rounded-xs opacity-70 transition-opacity hover:opacity-100').attr('aria-label', 'Close'))
                    .children(Icon(h, { name: 'x', className: 'size-4' })),
                ),
            ),
          ),
        ),
    })

    return h.div
      .attr('id', 'app')
      .class('flex h-screen overflow-hidden bg-background text-foreground', model.me.isDark && 'dark')
      .children(
        sidebar(h, {
          me: model.me,
          active,
          counts: counts(model),
          extensions: model.extensionNav,
          onCreate: { message: Message.ClickedCreate({ status: null }) },
          onPalette: Message.ClickedOpenPicker({ field: 'command', target: 'palette', issueId: null, anchor: null }),
          isDark: model.me.isDark,
          onToggleTheme: Message.ClickedToggleTheme(),
        }),
        h.main.class('flex min-w-0 flex-1 flex-col bg-background').children(header, filterBar, model.query.layout === 'board' ? boardView : listView),
        help,
        h.div.attr('id', 'new-issue-root').children(model.draft === null ? undefined : draftDialog(model.draft)),
        pickerLayer,
        toast,
      )
  },
})

// PAGE

const scopeOf = (request: PageRequest): Effect.Effect<Scope, PageNotFound> => {
  if (request.url.pathname === '/my-issues') return Effect.succeed({ _tag: 'Mine' })
  if (request.url.pathname === '/issues') return Effect.succeed({ _tag: 'All' })
  return Option.match(decodeTeam((request.params['team'] ?? '').toUpperCase()), {
    onNone: () => Effect.fail(new PageNotFound()),
    onSome: team => Effect.succeed({ _tag: 'Team' as const, team }),
  })
}

const propsOf = (request: PageRequest) =>
  Effect.gen(function* () {
    const user = yield* requireUser(request)
    const scope = yield* scopeOf(request)
    const workspace = yield* Workspace
    const me = yield* workspace.memberFor(user)
    const state = yield* workspace.current
    const contributions = yield* Contributions
    const extensionNav = yield* contributions.navEntries
    // The badges as they are now, so the first render shows them; later
    // ones arrive through the Subscription.
    const badges = yield* Stream.runHead(contributions.slotBadges(ISSUES_BADGES, {})).pipe(
      Effect.timeoutOption('300 millis'),
      Effect.map(found => Option.getOrElse(Option.flatten(found), () => [])),
    )
    return {
      me,
      extensionNav,
      badges,
      scope,
      query: queryFromUrl(request.url),
      members: state.members,
      issues: state.issues,
      isCreating: request.url.searchParams.get('new') === '1',
      url: request.url.pathname + request.url.search,
    }
  })

/** Serves `/team/:team`, `/my-issues` and `/issues` (see `paths`). */
export const page = Hyper.page({
  name: 'issues',
  component: IssueList,
  props: propsOf,
  // The session stays: the new props move the Model (see `urlChanges`).
  onUrlChange: propsOf,
})

export const paths = ['/my-issues', '/issues']
