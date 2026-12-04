import { Effect, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { PageHost, PageNotFound, type PageRequest, PushUrl, ReplaceUrl } from '@hyper-effect/core'
import {
  Activity,
  type ActivityState,
  Changes,
  Contributions,
  type DiffLine,
  ExtensionStatus,
  Extensions,
  FileDiff,
  Inventory,
  MemberSettings,
  Run,
  type SettingField,
  SettingsChange,
  isMemberSetting,
  parseDeclared,
  threadOf,
} from '@hyper-effect/jellyware'

import { TextareaBehavior } from '@/crease/behaviors/textarea'
import { Button } from '@/crease/ui/button'
import { Icon, type IconName } from '@/crease/ui/icon'

import { Member, Role } from '../domain'
import { CUSTOMIZATIONS, type Customization, Shell, frame, isAdmin, loadShell, shellChanges } from '../extensions'
import { Workspace } from '../store'
import {
  Approve,
  ClearSecret,
  Configure,
  ConfigureMine,
  type Outcome,
  Reject,
  ResetMine,
  SetEnabled,
  SetRole,
  StartRun,
  UndoRun,
  UndoSettings,
  layer as commandsLayer,
} from './commands'

/* Manage extensions, in five sections behind a second sidebar, each at a
   path of its own (links move between them within the session):

   - Extensions (/extensions): every extension with what it adds, its
     settings (with their history and undo) and the member's own settings;
     administrators turn extensions off and on.
   - Chat (/extensions/chat, /extensions/chat/<run>): conversations with
     the agent. Each prompt is a run; while it works the page shows what the
     agent says, every tool it calls and each step of the pipeline (attempts,
     checks, review, install) as they happen. A message in a conversation
     follows up its newest run; the agent carries on from it. A run waiting
     for review is approved or rejected right there.
   - Changes (/extensions/changes): every run, newest first, with its diff,
     review and undo.
   - Customize (/extensions/customize): every place an extension can change
     (CUSTOMIZATIONS in src/app/extensions.ts), what is in it now, and an
     example prompt.
   - People (/extensions/people): who may change the app.

   Administrators do all of that and give others the role; members follow
   the conversations, see the runs and extensions and change their own
   settings. update checks the role for every Message a browser posts, from
   the member as the server knows them (the shell's Subscription keeps it
   current). */

export const PATH = '/extensions'
/** The other paths of the page: its sections, and a conversation. */
export const PATHS = [`${PATH}/:section`, `${PATH}/chat/:thread`]

/** The Commands the page issues, for `main.ts` to provide. */
export const commands = commandsLayer

// MODEL

export const SECTIONS = ['extensions', 'chat', 'changes', 'customize', 'people'] as const
export const Section = S.Literals(SECTIONS)
export type Section = typeof Section.Type

/** The page's path for a section, or a conversation. */
export const pathOf = (section: Section, thread: string | null = null): string =>
  section === 'extensions' ? PATH : section === 'chat' && thread !== null ? `${PATH}/chat/${thread}` : `${PATH}/${section}`

const isSection = (text: string): text is Section => SECTIONS.some(section => section === text)

/** The section and conversation of a URL; null for a path the page does
 *  not serve. */
export const locate = (url: URL): Readonly<{ section: Section; thread: string | null }> | null => {
  const parts = url.pathname
    .split('/')
    .filter(part => part !== '')
    .slice(1)
  if (parts.length === 0) return { section: 'extensions', thread: null }
  const [section = '', thread] = parts
  if (!isSection(section)) return null
  if (thread !== undefined) return section === 'chat' && parts.length === 2 ? { section, thread: decodeURIComponent(thread) } : null
  return { section, thread: null }
}

/** A page served by the page host, and the extension that mounted it. */
const HostedPage = S.Struct({ name: S.String, paths: S.Array(S.String), owner: S.NullOr(S.String) })
type HostedPage = typeof HostedPage.Type

/** The settings form open for one extension: the text of each field, and
 *  whether it is the member's own settings or the extension's (for
 *  administrators). A secret's text is what was typed to replace it. */
const Editing = S.Struct({ extension: S.String, values: S.Record(S.String, S.String), mine: S.Boolean })
type Editing = typeof Editing.Type

export const Props = S.Struct({
  shell: Shell,
  section: Section,
  /** The conversation of the URL (the id of its first run); null for a new
   *  one, or none. */
  thread: S.NullOr(S.String),
  runs: S.Array(Run),
  extensions: S.Array(ExtensionStatus),
  settingsChanges: S.Array(SettingsChange),
  members: S.Array(Member),
  inventory: Inventory,
  pages: S.Array(HostedPage),
  mySettings: S.Array(MemberSettings),
  /** Counts the loads of the props: new props (onUrlChange) move the
   *  Model to their section, even to a URL the page had before (back). */
  visit: S.Number,
})
export type Props = typeof Props.Type

export const Model = S.Struct({
  shell: Shell,
  section: Section,
  /** The conversation open in Chat (the id of its first run); null for a
   *  new one. */
  thread: S.NullOr(S.String),
  runs: S.Array(Run),
  /** What happened in the runs of the open conversation, by run id. */
  activity: S.Record(S.String, S.Array(Activity)),
  extensions: S.Array(ExtensionStatus),
  settingsChanges: S.Array(SettingsChange),
  members: S.Array(Member),
  /** What extensions registered, and the pages they serve. */
  inventory: Inventory,
  pages: S.Array(HostedPage),
  /** The member settings of every extension as this member has them. */
  mySettings: S.Array(MemberSettings),
  /** What runs change, by run id: the runs in review and those in `shown`. */
  diffs: S.Record(S.String, S.Array(FileDiff)),
  /** Runs not in review whose changes the member opened. */
  shown: S.Array(S.String),
  prompt: S.String,
  editing: S.NullOr(Editing),
  notice: S.NullOr(S.String),
})
export type Model = typeof Model.Type

const admin = (model: Model) => isAdmin(model.shell.me)

/** Runs that are not over yet. */
const BUSY: ReadonlySet<Run['state']> = new Set(['queued', 'working', 'checking'])

/** The runs of a conversation, oldest first. */
const runsOf = (runs: ReadonlyArray<Run>, thread: string | null): ReadonlyArray<Run> =>
  thread === null ? [] : runs.filter(run => threadOf(run) === thread).reverse()

/** Whether the agent still works on a conversation. */
const isBusy = (runs: ReadonlyArray<Run>, thread: string | null) => runsOf(runs, thread).some(run => BUSY.has(run.state))

/** The conversations, the latest first: the first run, and the newest. */
const conversations = (runs: ReadonlyArray<Run>) => {
  const seen = new Map<string, { first: Run | undefined; newest: Run }>()
  for (const run of runs) {
    const thread = threadOf(run)
    const known = seen.get(thread)
    if (known === undefined) seen.set(thread, { first: run.thread === null ? run : undefined, newest: run })
    else if (run.thread === null) known.first = run
  }
  return [...seen.entries()].map(([thread, { first, newest }]) => ({ thread, title: (first ?? newest).prompt, newest }))
}

// MESSAGE

export const Message = UiSchema.TaggedEnum({
  ChangedUrl: { section: Section, thread: S.NullOr(S.String) },
  ChangedPrompt: { text: S.String },
  SubmittedPrompt: {},
  ClickedUndo: { runId: S.String },
  ClickedApprove: { runId: S.String },
  ClickedReject: { runId: S.String },
  ClickedShowChanges: { runId: S.String },
  ClickedHideChanges: { runId: S.String },
  ClickedSetRole: { memberId: S.String, role: Role },
  ClickedTryExample: { id: S.String },
  ClickedToggleExtension: { extension: S.String },
  ClickedClearSecret: { key: S.String },
  ClickedEditMine: { extension: S.String },
  ClickedResetMine: { extension: S.String },
  ClickedEditSettings: { extension: S.String },
  ClickedCancelSettings: {},
  ChangedSetting: { key: S.String, value: S.String },
  ClickedToggleSetting: { key: S.String },
  SubmittedSettings: {},
  ClickedUndoSettings: { changeId: S.String },
  GotMySettings: { settings: S.Array(MemberSettings) },
  GotInventory: { inventory: Inventory },
  GotPages: { pages: S.Array(HostedPage) },
  GotShell: { shell: Shell },
  GotMembers: { members: S.Array(Member) },
  GotDiff: { runId: S.String, files: S.Array(FileDiff) },
  GotRuns: { runs: S.Array(Run) },
  GotActivity: { runId: S.String, activity: S.Array(Activity) },
  GotExtensions: { extensions: S.Array(ExtensionStatus) },
  GotSettingsChanges: { changes: S.Array(SettingsChange) },
  CompletedSettings: { message: S.String },
  SucceededStart: { runId: S.String, thread: S.NullOr(S.String) },
  FailedStart: { message: S.String },
  /** Undo, review and roles: done, or refused with a line. */
  CompletedChange: { failure: S.NullOr(S.String) },
})
export type Message = typeof Message.Type

// UPDATE HELPERS

/** The form's text for fields: a secret starts empty (empty keeps it). */
const formValues = (fields: ReadonlyArray<SettingField>): Readonly<Record<string, string>> =>
  Object.fromEntries(fields.map(field => [field.key, field.spec.type === 'secret' ? '' : String(field.value)]))

/** Runs whose changes can be shown: those that got as far as review or
 *  install. */
const HAS_DIFF: ReadonlySet<Run['state']> = new Set(['review', 'installed', 'undone', 'rejected', 'failed'])

const runWith = (model: Model, runId: string, states: ReadonlySet<Run['state']>) =>
  model.runs.find(run => run.id === runId && states.has(run.state) && run.changes.length > 0)

const REVIEW: ReadonlySet<Run['state']> = new Set(['review'])
const INSTALLED: ReadonlySet<Run['state']> = new Set(['installed'])

/** The conversation a run id opens: the thread of a known run. */
const threadFor = (runs: ReadonlyArray<Run>, id: string | null): string | null => {
  if (id === null) return null
  const found = runs.find(run => run.id === id)
  return found === undefined ? null : threadOf(found)
}

/** An undo, review or role change, answered with `CompletedChange`. */
const change = <R, Source>(command: Command.Issued<Outcome, R, Source, 'Effect'>) =>
  command.pipe(Command.map(outcome => Message.CompletedChange({ failure: outcome._tag === 'Failed' ? outcome.message : null })))

/** A settings Command, answered with its line. */
const settingsLine = <R, Source>(command: Command.Issued<string, R, Source, 'Effect'>) =>
  command.pipe(Command.map(message => Message.CompletedSettings({ message })))

// SUBSCRIPTIONS

/** New props (a section link, back and forward): moves the Model there. */
const urlChanges = (props: Props) =>
  Subscription.make('url', props.visit, () => Stream.make(Message.ChangedUrl({ section: props.section, thread: props.thread })))

const inventoryChanges = Subscription.make(
  'inventory',
  Stream.unwrap(
    Effect.gen(function* () {
      const contributions = yield* Contributions
      return contributions.inventoryChanges.pipe(Stream.map(inventory => Message.GotInventory({ inventory })))
    }),
  ),
)

const mySettingsChanges = (memberId: string) =>
  Subscription.make('mySettings', memberId, memberId =>
    Stream.unwrap(
      Effect.gen(function* () {
        const extensions = yield* Extensions
        return extensions.memberSettings(memberId).pipe(Stream.map(settings => Message.GotMySettings({ settings })))
      }),
    ),
  )

/** Pages come and go with extensions: read again after each change. */
const pageChanges = Subscription.make(
  'pages',
  Stream.unwrap(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      const host = yield* PageHost
      return extensions.changes.pipe(
        Stream.mapEffect(() => host.pages),
        Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        Stream.map(pages => Message.GotPages({ pages })),
      )
    }),
  ),
)

const shellUpdates = (memberId: string) =>
  Subscription.make('shell', memberId, memberId => shellChanges(memberId).pipe(Stream.map(shell => Message.GotShell({ shell }))))

const runChanges = Subscription.make(
  'runs',
  Stream.unwrap(
    Effect.gen(function* () {
      const changes = yield* Changes
      return changes.changes.pipe(Stream.map(runs => Message.GotRuns({ runs })))
    }),
  ),
)

/** What a run of the open conversation does, as it happens. */
const activityOf = (runId: string) =>
  Subscription.make('activity', runId, runId =>
    Stream.unwrap(
      Effect.gen(function* () {
        const changes = yield* Changes
        return changes.activity(runId).pipe(Stream.map(activity => Message.GotActivity({ runId, activity })))
      }),
    ),
  )

/** What a run changes, read once: a run's files do not change once checked. */
const diffOf = (runId: string) =>
  Subscription.make('diff', runId, runId =>
    Stream.fromEffect(
      Changes.use(changes => changes.diff(runId)).pipe(
        Effect.orElseSucceed((): ReadonlyArray<FileDiff> => []),
        Effect.map(files => Message.GotDiff({ runId, files })),
      ),
    ),
  )

const extensionChanges = Subscription.make(
  'extensions',
  Stream.unwrap(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      return extensions.changes.pipe(Stream.map(list => Message.GotExtensions({ extensions: list })))
    }),
  ),
)

const memberChanges = Subscription.make(
  'members',
  Stream.unwrap(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return workspace.changes.pipe(
        Stream.map(state => state.members),
        Stream.changes,
        Stream.map(members => Message.GotMembers({ members })),
      )
    }),
  ),
)

const settingsChangeUpdates = Subscription.make(
  'settingsChanges',
  Stream.unwrap(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      return extensions.settingsChanges.pipe(Stream.map(changes => Message.GotSettingsChanges({ changes })))
    }),
  ),
)

/** The runs whose diffs the page shows. */
const diffIds = (model: Model) =>
  model.runs.filter(run => run.state === 'review' || (model.shown.includes(run.id) && HAS_DIFF.has(run.state))).map(run => run.id)

// VIEW HELPERS

const STATE_LABEL: Readonly<Record<Run['state'], string>> = {
  queued: 'Queued',
  working: 'Agent working',
  checking: 'Checking',
  review: 'Waiting for review',
  installing: 'Installing',
  installed: 'Live',
  unchanged: 'No change',
  failed: 'Failed',
  rejected: 'Rejected',
  undone: 'Undone',
}

const STATE_CLASS: Readonly<Record<Run['state'], string>> = {
  queued: 'bg-muted text-muted-foreground',
  working: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  checking: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  review: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  installing: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  installed: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  unchanged: 'bg-muted text-muted-foreground',
  failed: 'bg-destructive/10 text-destructive',
  rejected: 'bg-muted text-muted-foreground',
  undone: 'bg-muted text-muted-foreground',
}

/** A dot for a run's state in lists. */
const STATE_DOT: Readonly<Record<Run['state'], string>> = {
  queued: 'bg-muted-foreground/40',
  working: 'bg-blue-500 animate-pulse',
  checking: 'bg-blue-500 animate-pulse',
  review: 'bg-amber-500',
  installing: 'bg-blue-500 animate-pulse',
  installed: 'bg-emerald-500',
  unchanged: 'bg-muted-foreground/40',
  failed: 'bg-destructive',
  rejected: 'bg-muted-foreground/40',
  undone: 'bg-muted-foreground/40',
}

const time = (millis: number) => new Date(millis).toISOString().slice(0, 16).replace('T', ' ')

/** A duration as "4s" or "1m 12s". */
const duration = (from: number, until: number) => {
  const seconds = Math.max(0, Math.round((until - from) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const SECTION_LABEL: Readonly<Record<Section, string>> = {
  extensions: 'Extensions',
  chat: 'Chat',
  changes: 'Changes',
  customize: 'Customize',
  people: 'People',
}

const SECTION_ICON: Readonly<Record<Section, IconName>> = {
  extensions: 'blocks',
  chat: 'message-square',
  changes: 'git-branch',
  customize: 'sparkles',
  people: 'users',
}

const NAV_ITEM =
  'group flex h-7 w-full items-center gap-2 rounded-md px-2 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-accent hover:text-foreground'

const LINE_CLASS: Readonly<Record<DiffLine['kind'], string>> = {
  same: 'px-2',
  added: 'bg-emerald-500/10 px-2 text-emerald-800 dark:text-emerald-300',
  removed: 'bg-destructive/10 px-2 text-destructive',
  gap: 'bg-muted/60 px-2 text-muted-foreground italic',
}

const LINE_PREFIX = { same: '  ', added: '+ ', removed: '- ', gap: '⋯ ' } as const

const TOOL_LABEL: Readonly<Record<string, string>> = {
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  grep: 'Search',
  find: 'Find',
  ls: 'List',
}

const TOOL_ICON: Readonly<Record<string, IconName>> = {
  read: 'file-text',
  edit: 'pencil',
  write: 'file-code',
  grep: 'file-search',
  find: 'file-search',
  ls: 'folder',
}

/** Fields as "max 5, token set". */
const describeFields = (fields: ReadonlyArray<SettingField>) =>
  fields.map(field => `${field.key} ${field.spec.type === 'secret' ? (field.isSet ? 'set' : 'not set') : String(field.value)}`).join(', ')

const describeValues = (values: Readonly<Record<string, string | number | boolean>>) =>
  Object.entries(values)
    .map(([key, value]) => `${key} ${String(value)}`)
    .join(', ')

/** What a settings change changed, as "max 5 → 8". */
const describeChange = (change: SettingsChange) =>
  Object.keys(change.after)
    .filter(key => change.before[key] !== change.after[key])
    .map(key => `${key} ${String(change.before[key])} → ${String(change.after[key])}`)
    .join(', ') || describeValues(change.after)

const titleOfSlot = (slot: string) => CUSTOMIZATIONS.find(each => each.slot === slot)?.title ?? slot

/** What an extension adds to the app, as short phrases. */
const addsOf = (model: Model, id: string): ReadonlyArray<string> => [
  ...model.pages.filter(page => page.owner === id).map(page => `page ${page.paths.join(', ')}`),
  ...model.inventory.nav.filter(nav => nav.owner === id).map(nav => `sidebar entry "${nav.entry.label}"`),
  ...[...model.inventory.slots, ...model.inventory.badges].filter(entry => entry.owner === id).map(entry => titleOfSlot(entry.slot).toLowerCase()),
  ...model.inventory.commands
    .filter(command => command.owner === id)
    .map(command => `command ${command.id}${command.roles === null ? '' : ` (${command.roles.join(', ')} only)`}`),
]

const EXTENSION_STATE: Readonly<Record<ExtensionStatus['state'], readonly [string, string]>> = {
  active: ['Running', STATE_CLASS.installed],
  pending: ['Waiting', STATE_CLASS.queued],
  loading: ['Loading', STATE_CLASS.working],
  failed: ['Failed', STATE_CLASS.failed],
  disabled: ['Off', STATE_CLASS.queued],
}

/** Who fills one way to customize now: extension names, or the app; null
 *  where the page cannot tell (charts and maps are in extensions' code). */
const filledBy = (model: Model, customization: Customization): ReadonlyArray<string> | null => {
  if (customization.id === 'charts' || customization.id === 'maps') return null
  if (customization.id === 'islands') return model.extensions.filter(extension => extension.islands.length > 0).map(extension => extension.name)
  const nameOf = (owner: string | null) => (owner === null ? 'the app' : (model.extensions.find(extension => extension.id === owner)?.name ?? owner))
  const owners =
    customization.slot !== null
      ? [...model.inventory.slots, ...model.inventory.badges].filter(entry => entry.slot === customization.slot).map(entry => entry.owner)
      : customization.id === 'page'
        ? model.pages.map(page => page.owner).filter(owner => owner !== null)
        : model.extensions.filter(extension => extension.settings.length > 0).map(extension => extension.id)
  return [...new Set(owners)].map(nameOf)
}

const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '-')

const headerTitle = (model: Model) =>
  model.section === 'chat' && model.thread !== null
    ? (conversations(model.runs).find(each => each.thread === model.thread)?.title ?? 'Conversation')
    : SECTION_LABEL[model.section]

// COMPONENT

export const WorkshopPage = Html.component({
  name: 'WorkshopPage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({
    shell: $.props.shell,
    section: $.props.section,
    thread: $.props.thread,
    runs: $.props.runs,
    activity: {},
    extensions: $.props.extensions,
    settingsChanges: $.props.settingsChanges,
    members: $.props.members,
    inventory: $.props.inventory,
    pages: $.props.pages,
    mySettings: $.props.mySettings,
    diffs: {},
    shown: [],
    prompt: '',
    editing: null,
    notice: null,
  }),
  update: ($, message) => {
    const model = $.model
    const me = model.shell.me

    return Message.match(message, {
      // A link to another section or conversation, or back and forward.
      ChangedUrl: ({ section, thread }) => {
        const open = threadFor(model.runs, thread)
        return $.evolve({
          section,
          thread: open,
          activity: open === model.thread ? model.activity : {},
          notice: null,
          editing: section === model.section ? model.editing : null,
        })
      },
      ChangedPrompt: ({ text }) => $.evolve({ prompt: text }),
      // Every Message a browser posts that changes the app checks the role.
      // A message in a conversation follows up its newest run, once that is
      // over.
      SubmittedPrompt: () => {
        if (!admin(model) || model.section !== 'chat') return model
        const prompt = model.prompt.trim()
        if (prompt === '') return $.evolve({ notice: 'Describe the change first.' })
        if (isBusy(model.runs, model.thread)) return $.evolve({ notice: 'The agent is still working on this conversation. Wait until it is done.' })
        const thread = model.thread
        return $.evolve({ prompt: '', notice: null }).run(
          StartRun.make({ prompt, author: me.name, thread }).pipe(
            Command.map(started =>
              started._tag === 'Started'
                ? Message.SucceededStart({ runId: started.runId, thread })
                : Message.FailedStart({ message: started.message }),
            ),
          ),
        )
      },
      // A new conversation opens once its first run exists, and the
      // address bar follows.
      SucceededStart: ({ runId, thread }) =>
        thread === null && model.section === 'chat' && model.thread === null
          ? $.evolve({ thread: runId, activity: {} }).run(ReplaceUrl.make({ url: pathOf('chat', runId) }))
          : model,
      FailedStart: ({ message }) => $.evolve({ notice: message }),
      // Posted by a browser: only a run that exists and is installed.
      ClickedUndo: ({ runId }) =>
        admin(model) && runWith(model, runId, INSTALLED) !== undefined ? $.evolve({ notice: null }).run(change(UndoRun.make({ runId }))) : model,
      ClickedApprove: ({ runId }) =>
        admin(model) && runWith(model, runId, REVIEW) !== undefined
          ? $.evolve({ notice: null }).run(change(Approve.make({ runId, reviewer: me.name })))
          : model,
      ClickedReject: ({ runId }) =>
        admin(model) && runWith(model, runId, REVIEW) !== undefined
          ? $.evolve({ notice: null }).run(change(Reject.make({ runId, reviewer: me.name })))
          : model,
      ClickedShowChanges: ({ runId }) =>
        runWith(model, runId, HAS_DIFF) !== undefined && !model.shown.includes(runId) ? $.evolve({ shown: [...model.shown, runId] }) : model,
      ClickedHideChanges: ({ runId }) => $.evolve({ shown: model.shown.filter(id => id !== runId) }),
      ClickedSetRole: ({ memberId, role }) =>
        admin(model) && memberId !== me.id && model.members.some(member => member.id === memberId)
          ? $.evolve({ notice: null }).run(change(SetRole.make({ memberId, role, actorId: me.id })))
          : model,
      // Opens a new conversation with the example of one way to customize
      // the app in the prompt; a new entry in the history, so back returns.
      ClickedTryExample: ({ id }) => {
        const found = CUSTOMIZATIONS.find(each => each.id === id)
        if (!admin(model) || found === undefined) return model
        const moved = model.section !== 'chat' || model.thread !== null
        const next = $.evolve({ section: 'chat', thread: null, activity: {}, prompt: found.example, notice: null, editing: null })
        return moved ? next.run(PushUrl.make({ url: pathOf('chat') })) : next
      },
      ClickedToggleExtension: ({ extension }) => {
        const found = model.extensions.find(other => other.id === extension)
        if (!admin(model) || found === undefined) return model
        const enabled = found.state === 'disabled'
        return $.evolve({ notice: enabled ? `Turning ${found.name} on…` : `Turning ${found.name} off…` }).run(
          settingsLine(SetEnabled.make({ extension, enabled })),
        )
      },
      GotInventory: ({ inventory }) => $.evolve({ inventory }),
      GotPages: ({ pages }) => $.evolve({ pages }),
      // A member who loses the role mid-edit loses the extension's form.
      GotShell: ({ shell }) => $.evolve({ shell, editing: isAdmin(shell.me) || model.editing?.mine === true ? model.editing : null }),
      GotMembers: ({ members }) => $.evolve({ members }),
      GotDiff: ({ runId, files }) => $.evolve({ diffs: { ...model.diffs, [runId]: files } }),
      GotRuns: ({ runs }) => $.evolve({ runs }),
      // Only for the runs of the open conversation.
      GotActivity: ({ runId, activity }) =>
        runsOf(model.runs, model.thread).some(run => run.id === runId) ? $.evolve({ activity: { ...model.activity, [runId]: activity } }) : model,
      GotExtensions: ({ extensions }) => $.evolve({ extensions }),
      GotSettingsChanges: ({ changes }) => $.evolve({ settingsChanges: changes }),
      // Posted by a browser: only an extension with settings.
      ClickedEditSettings: ({ extension }) => {
        if (!admin(model)) return model
        const found = model.extensions.find(other => other.id === extension)
        if (found === undefined || found.settings.length === 0) return model
        return $.evolve({ editing: { extension, values: formValues(found.settings), mine: false }, notice: null })
      },
      // Every member, for their own values of member settings.
      ClickedEditMine: ({ extension }) => {
        const found = model.mySettings.find(other => other.extension === extension)
        if (found === undefined) return model
        return $.evolve({ editing: { extension, values: formValues(found.fields), mine: true }, notice: null })
      },
      ClickedResetMine: ({ extension }) =>
        model.mySettings.some(other => other.extension === extension && other.own.length > 0)
          ? $.evolve({ editing: null, notice: null }).run(settingsLine(ResetMine.make({ extension, memberId: me.id })))
          : model,
      ClickedClearSecret: ({ key }) => {
        const editing = model.editing
        if (editing === null || editing.mine || !admin(model)) return model
        const field = model.extensions.find(other => other.id === editing.extension)?.settings.find(other => other.key === key)
        return field === undefined || field.spec.type !== 'secret' || !field.isSet
          ? model
          : $.evolve({ editing: null, notice: 'Loading the extension without it…' }).run(
              settingsLine(ClearSecret.make({ extension: editing.extension, key, author: me.name })),
            )
      },
      GotMySettings: ({ settings }) => $.evolve({ mySettings: settings }),
      ClickedCancelSettings: () => $.evolve({ editing: null }),
      ChangedSetting: ({ key, value }) =>
        model.editing === null || !(key in model.editing.values)
          ? model
          : $.evolve({ editing: { ...model.editing, values: { ...model.editing.values, [key]: value } } }),
      ClickedToggleSetting: ({ key }) =>
        model.editing === null || !(key in model.editing.values)
          ? model
          : $.evolve({
              editing: { ...model.editing, values: { ...model.editing.values, [key]: model.editing.values[key] === 'true' ? 'false' : 'true' } },
            }),
      // The values are checked against the extension's declaration by
      // `configure`; what a browser sends here is only text.
      SubmittedSettings: () => {
        const editing = model.editing
        if (editing === null) return model
        if (editing.mine) {
          return $.evolve({ editing: null, notice: null }).run(
            settingsLine(ConfigureMine.make({ extension: editing.extension, memberId: me.id, values: editing.values })),
          )
        }
        return !admin(model)
          ? model
          : $.evolve({ editing: null, notice: 'Loading the extension with the new settings…' }).run(
              settingsLine(Configure.make({ extension: editing.extension, values: editing.values, author: me.name })),
            )
      },
      ClickedUndoSettings: ({ changeId }) =>
        admin(model) && model.settingsChanges.some(change => change.id === changeId && change.state === 'applied')
          ? $.evolve({ notice: null }).run(settingsLine(UndoSettings.make({ changeId })))
          : model,
      CompletedSettings: ({ message }) => $.evolve({ notice: message }),
      CompletedChange: ({ failure }) => (failure === null ? model : $.evolve({ notice: failure })),
    })
  },
  subscriptions: $ => {
    const model = $.model
    return [
      urlChanges($.props),
      inventoryChanges,
      mySettingsChanges(model.shell.me.id),
      pageChanges,
      shellUpdates(model.shell.me.id),
      runChanges,
      extensionChanges,
      memberChanges,
      settingsChangeUpdates,
      ...(model.section === 'chat' ? runsOf(model.runs, model.thread).map(run => activityOf(run.id)) : []),
      ...diffIds(model).map(diffOf),
    ]
  },
  head: $ => [Head.title(`${SECTION_LABEL[$.model.section]} · Extensions · Linear`)],
  view: (h, model) => {
    const isAdministrator = admin(model)

    const badge = (text: string, className: string) =>
      h.span.class('rounded px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap', className).children(text)

    const heading = (text: string) =>
      h.div.class('mb-2 flex items-center gap-2').children(h.h2.class('flex-1 text-[12px] font-medium text-muted-foreground').children(text))

    const smallButton = (id: string, label: string, onPress: Message, variant: 'default' | 'outline' | 'ghost', className = 'h-7 text-[12px]') =>
      Button(h, { element: h.button.attr('id', id), variant, size: 'sm', className, onPress }).children(label)

    // THE SECOND SIDEBAR

    const sectionNav = () => {
      const inReview = model.runs.filter(run => run.state === 'review').length
      const working = model.runs.filter(run => BUSY.has(run.state)).length
      const count = (section: Section): View.Input<Message> => {
        switch (section) {
          case 'extensions':
            return h.span.class('text-[11px] tabular-nums text-muted-foreground').children(String(model.extensions.length))
          case 'chat':
            return working === 0
              ? undefined
              : h.span.class('size-1.5 rounded-full bg-blue-500 animate-pulse').attr('aria-label', `${working} working`)
          case 'changes':
            return inReview === 0
              ? undefined
              : h.span
                  .class('rounded bg-amber-500/15 px-1 text-[11px] tabular-nums text-amber-700 dark:text-amber-400')
                  .attr('title', 'Waiting for review')
                  .children(String(inReview))
          case 'customize':
            return undefined
          case 'people':
            return h.span.class('text-[11px] tabular-nums text-muted-foreground').children(String(model.members.length))
        }
      }
      const item = (section: Section) =>
        h.a
          .attrs({ id: `section-${section}`, href: pathOf(section), 'aria-current': model.section === section ? 'page' : undefined })
          .class(NAV_ITEM, model.section === section && 'bg-accent text-foreground')
          .children(
            h.span
              .class('flex w-4 shrink-0 justify-center text-muted-foreground group-hover:text-foreground')
              .children(Icon(h, { name: SECTION_ICON[section], className: 'size-4' })),
            h.span.class('flex-1 truncate').children(SECTION_LABEL[section]),
            count(section),
          )
      const threads = conversations(model.runs).slice(0, 12)
      return h.nav
        .attrs({ id: 'workshop-nav', 'aria-label': 'Manage extensions' })
        .class('flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r p-2')
        .children(
          item('extensions'),
          item('chat'),
          // Conversations under Chat, the latest first.
          h.div
            .attr('id', 'workshop-threads')
            .class('flex flex-col gap-px pl-4')
            .children(
              isAdministrator
                ? h.a
                    .attrs({ id: 'new-chat', href: pathOf('chat') })
                    .class(NAV_ITEM, 'h-6 text-[12px] font-normal', model.section === 'chat' && model.thread === null && 'bg-accent text-foreground')
                    .children(
                      Icon(h, { name: 'plus', className: 'size-3.5 text-muted-foreground' }),
                      h.span.class('flex-1').children('New conversation'),
                    )
                : undefined,
              ...threads.map(({ thread, title, newest }) => {
                const isOpen = model.section === 'chat' && model.thread === thread
                return h.a
                  .key(thread)
                  .attrs({ id: `thread-${thread}`, href: pathOf('chat', thread), title, 'aria-current': isOpen ? 'page' : undefined })
                  .class(NAV_ITEM, 'h-6 text-[12px] font-normal', isOpen && 'bg-accent text-foreground')
                  .children(
                    h.span.class('size-1.5 shrink-0 rounded-full', STATE_DOT[newest.state]).attr('title', STATE_LABEL[newest.state]),
                    h.span.class('min-w-0 flex-1 truncate').children(title),
                  )
              }),
            ),
          item('changes'),
          item('customize'),
          item('people'),
        )
    }

    // RUNS, DIFFS AND REVIEW

    const diffView = (runId: string, files: ReadonlyArray<FileDiff> | undefined) =>
      h.div
        .attr('id', `diff-${runId}`)
        .class('mt-2 flex flex-col gap-2')
        .children(
          ...(files === undefined
            ? [h.p.class('text-[12px] text-muted-foreground').children('Reading the changes…')]
            : files.length === 0
              ? [h.p.class('text-[12px] text-muted-foreground').children('No file changes to show.')]
              : files.map(file =>
                  h.div
                    .key(`${file.extension}/${file.path}`)
                    .attr('data-file', `${file.extension}/${file.path}`)
                    .class('overflow-hidden rounded-md border bg-card')
                    .children(
                      h.div
                        .class('flex items-center gap-2 border-b bg-muted/40 px-2 py-1 text-[11px]')
                        .children(
                          h.span.class('min-w-0 truncate font-mono').children(`${file.extension}/${file.path}`),
                          h.span.class('text-muted-foreground').children(file.action),
                          h.span.class('flex-1'),
                          h.span.class('tabular-nums text-emerald-700 dark:text-emerald-400').children(`+${file.added}`),
                          h.span.class('tabular-nums text-destructive').children(`−${file.removed}`),
                        ),
                      file.lines === null
                        ? h.p.class('px-2 py-1 text-[11px] text-muted-foreground').children('Not a text file.')
                        : h.pre
                            .class('max-h-96 overflow-auto py-1 font-mono text-[11px] leading-[1.5]')
                            .children(
                              ...file.lines.map(line => h.div.class(LINE_CLASS[line.kind]).children(LINE_PREFIX[line.kind] + line.text)),
                              file.truncated ? h.div.class(LINE_CLASS.gap).children('⋯ the rest of this file is left out') : undefined,
                            ),
                    ),
                )),
        )

    const changeChips = (run: Run) =>
      run.changes.length === 0
        ? undefined
        : h.ul
            .class('flex flex-wrap gap-1.5')
            .children(
              ...run.changes.map(change =>
                h.li.class('rounded border px-1.5 py-0.5 font-mono text-[11px]').children(`${change.id} ${change.action}`),
              ),
            )

    /** The diff, review and undo of a run, as Changes and Chat show them. */
    const runActions = (run: Run): ReadonlyArray<View.Input<Message>> => {
      // A decided run's changes open on request; a run in review shows them.
      const canShow = run.state !== 'review' && HAS_DIFF.has(run.state) && run.changes.length > 0
      const canUndo = run.state === 'installed' && isAdministrator
      const isShown = model.shown.includes(run.id)
      return [
        ...(run.state === 'review'
          ? [
              diffView(run.id, model.diffs[run.id]),
              isAdministrator
                ? h.div
                    .class('mt-2 flex items-center justify-end gap-1.5')
                    .children(
                      h.span.class('flex-1 text-[11px] text-muted-foreground').children('Read the changes, then decide. Nothing is live yet.'),
                      smallButton(`reject-${run.id}`, 'Reject', Message.ClickedReject({ runId: run.id }), 'ghost'),
                      smallButton(`approve-${run.id}`, 'Approve and install', Message.ClickedApprove({ runId: run.id }), 'default'),
                    )
                : h.p.class('mt-2 text-[11px] text-muted-foreground').children('Waiting for an administrator to read and approve it.'),
            ]
          : []),
        canShow && isShown ? diffView(run.id, model.diffs[run.id]) : undefined,
        canShow || canUndo
          ? h.div
              .class('mt-2 flex justify-end gap-1.5')
              .children(
                canShow
                  ? isShown
                    ? smallButton(`changes-${run.id}`, 'Hide changes', Message.ClickedHideChanges({ runId: run.id }), 'ghost')
                    : smallButton(`changes-${run.id}`, 'Show changes', Message.ClickedShowChanges({ runId: run.id }), 'ghost')
                  : undefined,
                canUndo ? smallButton(`undo-${run.id}`, 'Undo', Message.ClickedUndo({ runId: run.id }), 'outline') : undefined,
              )
          : undefined,
      ]
    }

    const errorBlock = (text: string, className: string) =>
      h.pre.class('overflow-auto rounded bg-destructive/5 p-2 text-[11px] whitespace-pre-wrap text-destructive', className).children(text)

    /** A run in Changes: what was asked, what came of it. */
    const runView = (run: Run) =>
      h.article
        .key(run.id)
        .attrs({ id: `run-${run.id}`, 'data-state': run.state })
        .class('rounded-lg border bg-card p-3')
        .children(
          h.div
            .class('flex items-start gap-2')
            .children(
              h.p.class('min-w-0 flex-1 text-[13px] font-medium whitespace-pre-wrap').children(run.prompt),
              badge(STATE_LABEL[run.state], STATE_CLASS[run.state]),
            ),
          h.p.class('mt-1 flex items-center gap-1 text-[11px] text-muted-foreground').children(
            h.span
              .class('flex-1')
              .children(
                `${run.author} · ${time(run.startedAt)} UTC${run.attempts > 1 ? ` · ${run.attempts} attempts` : ''}${
                  run.reviewer === null ? '' : ` · ${run.state === 'rejected' ? 'rejected' : 'approved'} by ${run.reviewer}`
                }${run.thread === null ? '' : ' · follow-up'}`,
              ),
            h.a
              .attrs({ id: `open-chat-${run.id}`, href: pathOf('chat', threadOf(run)) })
              .class('inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline')
              .children(Icon(h, { name: 'message-square', className: 'size-3' }), 'Conversation'),
          ),
          run.changes.length === 0 ? undefined : h.div.class('mt-2').children(changeChips(run)),
          run.summary === null ? undefined : h.p.class('mt-2 text-[12.5px] whitespace-pre-wrap').children(run.summary),
          run.error === null ? undefined : errorBlock(run.error, 'mt-2 max-h-48'),
          ...runActions(run),
        )

    const changesSection = () =>
      h.section
        .attr('id', 'workshop-changes')
        .class('mx-auto w-full max-w-3xl p-4')
        .children(
          heading('Every change made by prompt, newest first'),
          h.div
            .attr('id', 'workshop-runs')
            .class('flex flex-col gap-3')
            .children(
              ...(model.runs.length === 0
                ? [h.p.class('text-[13px] text-muted-foreground').children('No changes yet. Start one in Chat.')]
                : model.runs.map(runView)),
            ),
        )

    // CHAT

    const stateIcon = (state: ActivityState) =>
      state === 'running'
        ? Icon(h, { name: 'loader-circle', className: 'size-3.5 animate-spin text-blue-500', ariaLabel: 'Running' })
        : state === 'done'
          ? Icon(h, { name: 'circle-check', className: 'size-3.5 text-emerald-600 dark:text-emerald-400', ariaLabel: 'Done' })
          : state === 'failed'
            ? Icon(h, { name: 'circle-x', className: 'size-3.5 text-destructive', ariaLabel: 'Failed' })
            : Icon(h, { name: 'info', className: 'size-3.5 text-muted-foreground', ariaLabel: 'Note' })

    const detailBlock = (detail: string, failed: boolean) =>
      h.pre
        .class(
          'mt-1 ml-5.5 max-h-48 overflow-auto rounded p-2 font-mono text-[11px] whitespace-pre-wrap',
          failed ? 'bg-destructive/5 text-destructive' : 'bg-muted/50 text-muted-foreground',
        )
        .children(detail)

    /** One tool call: what, on which file, how it went. */
    const toolRow = (entry: Extract<Activity, { _tag: 'Tool' }>) =>
      h.li
        .key(entry.id)
        .attrs({ 'data-tool': entry.name, 'data-state': entry.state })
        .class('px-2.5 py-1')
        .children(
          h.div.class('flex items-center gap-2 text-[12px]').children(
            stateIcon(entry.state),
            Icon(h, { name: TOOL_ICON[entry.name] ?? 'wrench', className: 'size-3.5 text-muted-foreground' }),
            h.span.class('font-medium').children(TOOL_LABEL[entry.name] ?? entry.name),
            h.span.attr('title', entry.target).class('min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted-foreground').children(entry.target),
            // Only calls that took a while.
            entry.until === null || entry.until - entry.at < 2000
              ? undefined
              : h.span.class('tabular-nums text-[11px] text-muted-foreground').children(duration(entry.at, entry.until)),
          ),
          entry.detail === null ? undefined : detailBlock(entry.detail, true),
        )

    /** A step of the pipeline: an attempt, a check, the review, the install. */
    const stepRow = (entry: Extract<Activity, { _tag: 'Step' }>) =>
      h.div
        .key(entry.id)
        .attrs({ 'data-step': entry.id, 'data-state': entry.state })
        .class('text-[12px]')
        .children(
          h.div
            .class('flex items-center gap-2')
            .children(
              stateIcon(entry.state),
              h.span.class('min-w-0 flex-1', entry.state === 'failed' ? 'text-destructive' : 'text-muted-foreground').children(entry.text),
              entry.until === null || entry.until === entry.at
                ? undefined
                : h.span.class('tabular-nums text-[11px] text-muted-foreground').children(duration(entry.at, entry.until)),
            ),
          entry.detail === null ? undefined : detailBlock(entry.detail, entry.state === 'failed'),
        )

    /** What the agent said, without its `Changed:` line. */
    const saidBlock = (text: string) => {
      const said = parseDeclared(text).summary
      return said === '' ? undefined : h.div.class('text-[13.5px] leading-relaxed whitespace-pre-wrap').children(said)
    }

    /** A run's activity in order, consecutive tool calls in one box. */
    const activityView = (entries: ReadonlyArray<Activity>): ReadonlyArray<View.Input<Message>> => {
      const blocks: Array<View.Input<Message>> = []
      let tools: Array<Extract<Activity, { _tag: 'Tool' }>> = []
      const flush = () => {
        if (tools.length === 0) return
        blocks.push(h.ul.class('divide-y rounded-lg border bg-card/60').children(...tools.map(toolRow)))
        tools = []
      }
      for (const entry of entries) {
        if (entry._tag === 'Tool') {
          tools.push(entry)
          continue
        }
        flush()
        blocks.push(entry._tag === 'Said' ? saidBlock(entry.text) : stepRow(entry))
      }
      flush()
      return blocks
    }

    /** One run of a conversation: the message, then what the agent did. */
    const chatRun = (run: Run) => {
      const entries = model.activity[run.id] ?? []
      const busy = BUSY.has(run.state)
      return h.article
        .key(run.id)
        .attrs({ id: `run-${run.id}`, 'data-state': run.state })
        .class('flex flex-col gap-3')
        .children(
          // The message.
          h.div
            .class('flex flex-col items-end gap-1')
            .children(
              h.div
                .class('max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-[13.5px] whitespace-pre-wrap text-primary-foreground')
                .children(run.prompt),
              h.span.class('text-[11px] text-muted-foreground').children(`${run.author} · ${time(run.startedAt)} UTC`),
            ),
          // The agent's turn.
          h.div.class('flex gap-2.5').children(
            h.span
              .attr('title', 'The agent')
              .class('mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border bg-card text-muted-foreground')
              .children(Icon(h, { name: 'bot', className: 'size-3.5' })),
            h.div
              .attr('id', `activity-${run.id}`)
              .class('flex min-w-0 flex-1 flex-col gap-2')
              .children(
                ...activityView(entries),
                // Runs from before activity was kept: the answer and the error.
                ...(entries.length === 0 && !busy
                  ? [saidBlock(run.summary ?? ''), run.error === null ? undefined : errorBlock(run.error, 'max-h-48')]
                  : []),
                busy
                  ? h.div
                      .attrs({ id: `run-status-${run.id}`, 'aria-live': 'polite' })
                      .class('flex items-center gap-2 text-[12px] text-muted-foreground')
                      .children(
                        h.span
                          .class('flex gap-0.5')
                          .children(
                            ...[0, 1, 2].map(n =>
                              h.span.class(
                                'size-1 rounded-full bg-current animate-pulse',
                                n === 1 && '[animation-delay:150ms]',
                                n === 2 && '[animation-delay:300ms]',
                              ),
                            ),
                          ),
                        run.state === 'queued'
                          ? 'Waiting for a free slot…'
                          : run.state === 'checking'
                            ? 'Checking the change…'
                            : 'The agent is working…',
                      )
                  : h.div
                      .class('flex flex-wrap items-center gap-2')
                      .children(
                        badge(STATE_LABEL[run.state], STATE_CLASS[run.state]),
                        changeChips(run),
                        run.reviewer === null
                          ? undefined
                          : h.span
                              .class('text-[11px] text-muted-foreground')
                              .children(`${run.state === 'rejected' ? 'rejected' : 'approved'} by ${run.reviewer}`),
                      ),
                ...runActions(run),
              ),
          ),
        )
    }

    /** A new conversation: what to ask for, with examples to start from. */
    const chatStart = () =>
      h.div
        .attr('id', 'chat-start')
        .class('mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-4 p-6')
        .children(
          h.div
            .class('flex flex-col gap-1')
            .children(
              h.h2.class('text-[15px] font-semibold').children('What should change?'),
              h.p
                .class('text-[13px] text-muted-foreground')
                .children(
                  'Describe a change to the app. The agent writes or changes an extension, the app checks it, and you read the diff before anything goes live. You see every file it reads and writes as it works.',
                ),
            ),
          isAdministrator
            ? h.div.class('grid gap-2 sm:grid-cols-2').children(
                ...CUSTOMIZATIONS.map(customization =>
                  h.button
                    .key(customization.id)
                    .attrs({ id: `suggest-${safeId(customization.id)}`, type: 'button' })
                    .class('flex flex-col gap-1 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-accent')
                    .on('click', Message.ClickedTryExample({ id: customization.id }))
                    .children(
                      h.span.class('text-[12px] font-medium').children(customization.title),
                      h.span.class('text-[12px] text-muted-foreground').children(customization.example),
                    ),
                ),
              )
            : undefined,
        )

    const chatTranscript = () => {
      const runs = runsOf(model.runs, model.thread)
      // Column-reverse keeps the newest at the bottom in view as it grows.
      return h.div
        .attr('id', 'workshop-chat')
        .class('flex min-h-0 flex-1 flex-col-reverse overflow-y-auto')
        .children(
          runs.length === 0 ? chatStart() : h.div.class('mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-6').children(...runs.map(chatRun)),
        )
    }

    const composer = () => {
      const busy = isBusy(model.runs, model.thread)
      return h.div
        .attr('id', 'workshop-form')
        .class('border-t bg-background px-4 py-3')
        .children(
          h.form
            .class('mx-auto max-w-3xl rounded-xl border bg-card shadow-xs focus-within:border-ring')
            .on('submit', Message.SubmittedPrompt(), { preventDefault: true })
            .children(
              TextareaBehavior(h, {
                value: model.prompt,
                onInput: text => Message.ChangedPrompt({ text }),
                element: h.textarea
                  .attrs({
                    id: 'workshop-prompt',
                    'aria-label': 'Message',
                    placeholder:
                      model.thread === null
                        ? 'Describe a change: a new page, a card on issues, a different layout of an extension…'
                        : 'Follow up: what should be different?',
                    rows: '2',
                    'aria-invalid': model.notice !== null && model.notice.includes('Describe') ? 'true' : undefined,
                  })
                  .class(
                    'field-sizing-content block max-h-64 min-h-14 w-full resize-none bg-transparent px-3.5 pt-3 text-[13.5px] outline-none placeholder:text-muted-foreground',
                  ),
              }),
              h.div.class('flex items-center gap-3 px-3 pt-1 pb-2.5').children(
                h.span
                  .attr('id', 'workshop-composer-hint')
                  .class('flex-1 text-[11.5px] text-muted-foreground')
                  .children(
                    busy
                      ? 'The agent is working on this conversation.'
                      : model.thread === null
                        ? 'Starts a new conversation.'
                        : 'Follows up in this conversation: the agent carries on from its last change.',
                  ),
                Button(h, { element: h.button.attr('id', 'workshop-submit'), type: 'submit', size: 'sm', className: 'h-7 text-[12px]' }).children(
                  model.thread === null ? 'Start' : 'Send',
                ),
              ),
            ),
        )
    }

    /** In place of the composer for members. */
    const membersNote = () => {
      const admins = model.members.filter(isAdmin).map(member => member.name)
      return h.div
        .attr('id', 'workshop-form')
        .class('border-t px-4 py-3')
        .children(
          h.p
            .attr('id', 'workshop-members-note')
            .class('mx-auto max-w-3xl rounded-lg border border-dashed px-3.5 py-3 text-[13px] text-muted-foreground')
            .children(`Only administrators change the app. Ask ${admins.join(', ') || 'an administrator'} for a change, or for the role.`),
        )
    }

    // EXTENSIONS

    /** The form for an extension's settings (`prefix` `settings`) or a
     *  member's own (`my-settings`). */
    const settingsForm = (prefix: 'settings' | 'my-settings', extension: string, fields: ReadonlyArray<SettingField>, editing: Editing) =>
      h.form
        .attr('id', `${prefix}-form-${extension}`)
        .class('mt-2 flex flex-col gap-2 rounded-md border bg-background p-2.5')
        .on('submit', Message.SubmittedSettings(), { preventDefault: true })
        .children(
          ...fields.map(field => {
            const id = `${prefix === 'settings' ? 'setting' : 'my-setting'}-${extension}-${field.key}`
            const text = editing.values[field.key] ?? ''
            const changed = (value: string) => Message.ChangedSetting({ key: field.key, value })
            const spec = field.spec
            const input =
              spec.type === 'secret'
                ? h.div.class('flex items-center gap-1.5').children(
                    h.input
                      .attrs({
                        id,
                        type: 'password',
                        autocomplete: 'new-password',
                        placeholder: field.isSet ? 'Set. Type a new value to replace it.' : 'Not set',
                      })
                      .value(text)
                      .class('h-7 w-full rounded-md border bg-background px-2 text-[12px]')
                      .on('input', ({ value }) => changed(value)),
                    field.isSet
                      ? smallButton(`clear-${extension}-${field.key}`, 'Remove', Message.ClickedClearSecret({ key: field.key }), 'ghost')
                      : undefined,
                  )
                : spec.type === 'boolean'
                  ? h.input
                      .attrs({ id, type: 'checkbox' })
                      .checked(text === 'true')
                      .on('click', Message.ClickedToggleSetting({ key: field.key }))
                  : spec.type === 'select'
                    ? h.select
                        .attr('id', id)
                        .class('h-7 rounded-md border bg-background px-2 text-[12px]')
                        .on('change', ({ value }) => changed(value))
                        .children(
                          ...spec.options.map(option =>
                            h.option
                              .key(option)
                              .attr('value', option)
                              .selected(option === text)
                              .children(option),
                          ),
                        )
                    : h.input
                        .attrs({
                          id,
                          type: spec.type === 'number' ? 'number' : 'text',
                          min: spec.type === 'number' && spec.min !== undefined ? String(spec.min) : undefined,
                          max: spec.type === 'number' && spec.max !== undefined ? String(spec.max) : undefined,
                        })
                        .value(text)
                        .class('h-7 w-full rounded-md border bg-background px-2 text-[12px]')
                        .on('input', ({ value }) => changed(value))
            return h.label
              .key(field.key)
              .attr('for', id)
              .class(spec.type === 'boolean' ? 'flex items-center gap-2 text-[12px]' : 'flex flex-col gap-1 text-[12px]')
              .children(
                ...(spec.type === 'boolean'
                  ? [input, spec.label]
                  : [
                      h.span
                        .class('font-medium')
                        .children(
                          spec.label,
                          prefix === 'settings' && isMemberSetting(spec)
                            ? h.span.class('font-normal text-muted-foreground').children(' · the default; each member may choose their own')
                            : undefined,
                        ),
                      input,
                      spec.description === undefined ? undefined : h.span.class('text-[11px] text-muted-foreground').children(spec.description),
                    ]),
              )
          }),
          h.div
            .class('flex justify-end gap-1.5')
            .children(
              smallButton(`${prefix}-cancel-${extension}`, 'Cancel', Message.ClickedCancelSettings(), 'ghost'),
              Button(h, {
                element: h.button.attr('id', `${prefix}-save-${extension}`),
                type: 'submit',
                size: 'sm',
                className: 'h-7 text-[12px]',
              }).children('Save'),
            ),
        )

    const settingsHistory = () =>
      h.section
        .attr('id', 'workshop-settings-history')
        .class('mt-8')
        .children(
          heading('Settings changes'),
          model.settingsChanges.length === 0
            ? h.p.class('text-[12px] text-muted-foreground').children('None yet.')
            : h.ul.class('divide-y rounded-lg border bg-card px-3').children(
                ...model.settingsChanges.slice(0, 20).map(change =>
                  h.li
                    .key(change.id)
                    .attrs({ id: `settings-change-${change.id}`, 'data-state': change.state })
                    .class('py-2 text-[12px]')
                    .children(
                      h.div
                        .class('flex items-center gap-2')
                        .children(
                          h.span
                            .class('min-w-0 flex-1')
                            .children(
                              `${model.extensions.find(extension => extension.id === change.extension)?.name ?? change.extension}: ${describeChange(change)}`,
                            ),
                          badge(
                            change.state === 'applied' ? 'Applied' : change.state === 'reverted' ? 'Put back' : 'Undone',
                            change.state === 'applied'
                              ? STATE_CLASS.installed
                              : change.state === 'reverted'
                                ? STATE_CLASS.failed
                                : STATE_CLASS.undone,
                          ),
                          change.state === 'applied' && isAdministrator
                            ? smallButton(
                                `undo-settings-${change.id}`,
                                'Undo',
                                Message.ClickedUndoSettings({ changeId: change.id }),
                                'outline',
                                'h-6 text-[11px]',
                              )
                            : undefined,
                        ),
                      h.p.class('mt-0.5 text-[11px] text-muted-foreground').children(`${change.author} · ${time(change.at)} UTC`),
                      change.error === null
                        ? undefined
                        : h.pre.class('mt-1 max-h-24 overflow-auto text-[11px] whitespace-pre-wrap text-destructive').children(change.error),
                    ),
                ),
              ),
        )

    /** On and off, for administrators. */
    const toggle = (extension: ExtensionStatus) => {
      const on = extension.state !== 'disabled'
      return h.button
        .attrs({
          id: `toggle-${extension.id}`,
          type: 'button',
          role: 'switch',
          'aria-checked': on ? 'true' : 'false',
          'aria-label': `${extension.name} ${on ? 'on' : 'off'}`,
          title: on ? 'Turn off' : 'Turn on',
        })
        .class('relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors', on ? 'bg-primary' : 'bg-input')
        .on('click', Message.ClickedToggleExtension({ extension: extension.id }))
        .children(
          h.span.class('inline-block size-3.5 rounded-full bg-background shadow-sm transition-transform', on ? 'translate-x-4' : 'translate-x-0.5'),
        )
    }

    /** The member's own values of an extension's member settings. */
    const mySettingsBlock = (settings: MemberSettings) => {
      const editing = model.editing
      const open = editing !== null && editing.mine && editing.extension === settings.extension
      return h.div
        .attr('id', `mine-${settings.extension}`)
        .class('mt-2 rounded-md bg-muted/40 px-2.5 py-2 text-[12px]')
        .children(
          h.div
            .class('flex items-center gap-2')
            .children(
              h.span.class('flex-1 text-[11px] font-medium text-muted-foreground').children('Your settings'),
              open || settings.own.length === 0
                ? undefined
                : smallButton(
                    `mine-reset-${settings.extension}`,
                    'Use defaults',
                    Message.ClickedResetMine({ extension: settings.extension }),
                    'ghost',
                    'h-6 text-[11px]',
                  ),
              open
                ? undefined
                : smallButton(
                    `mine-edit-${settings.extension}`,
                    'Change',
                    Message.ClickedEditMine({ extension: settings.extension }),
                    'outline',
                    'h-6 text-[11px]',
                  ),
            ),
          open
            ? settingsForm('my-settings', settings.extension, settings.fields, editing)
            : h.p
                .attr('id', `mine-values-${settings.extension}`)
                .class('mt-0.5 text-[11px] text-muted-foreground')
                .children(
                  settings.fields
                    .map(field => `${field.spec.label}: ${String(field.value)}${settings.own.includes(field.key) ? ' (yours)' : ' (default)'}`)
                    .join(', '),
                ),
        )
    }

    const extensionRow = (extension: ExtensionStatus) => {
      const editing = model.editing
      const adds = addsOf(model, extension.id)
      const mine = model.mySettings.find(settings => settings.extension === extension.id)
      const [label, tone] = EXTENSION_STATE[extension.state]
      const isOff = extension.state === 'disabled'
      return h.li
        .key(extension.id)
        .attrs({ id: `extension-${extension.id}`, 'data-state': extension.state })
        .class('rounded-lg border bg-card p-3', isOff && 'bg-muted/30')
        .children(
          h.div
            .class('flex items-center gap-2 text-[13px]')
            .children(
              h.span.class('font-medium', isOff && 'text-muted-foreground').children(extension.name),
              badge(label, tone),
              h.span.class('flex-1'),
              isAdministrator ? toggle(extension) : undefined,
            ),
          h.p
            .class('mt-0.5 text-[11px] text-muted-foreground')
            .children(`${extension.id} · version ${extension.version}${extension.isolated ? ' · own process' : ''}`),
          extension.description === null ? undefined : h.p.class('mt-1.5 text-[12px]').children(extension.description),
          adds.length === 0
            ? undefined
            : h.p
                .attr('id', `extension-adds-${extension.id}`)
                .class('mt-1 text-[11px]')
                .children(h.span.class('text-muted-foreground').children('Adds: '), adds.join(' · ')),
          extension.data === null
            ? undefined
            : h.p
                .attr('id', `extension-data-${extension.id}`)
                .class('mt-0.5 text-[11px]')
                .children(
                  h.span.class('text-muted-foreground').children('Data: '),
                  `${extension.data.tables.map(table => table.name).join(', ') || 'no tables'} (${extension.data.migrations} migration${
                    extension.data.migrations === 1 ? '' : 's'
                  })`,
                ),
          extension.islands.length === 0
            ? undefined
            : h.p
                .attr('id', `extension-islands-${extension.id}`)
                .class('mt-0.5 text-[11px]')
                .children(
                  h.span.class('text-muted-foreground').children('Browser code: '),
                  `${extension.islands.join(', ')} (sandboxed, no network)`,
                ),
          extension.islandError === null
            ? undefined
            : h.p
                .attr('id', `extension-island-error-${extension.id}`)
                .class('mt-0.5 text-[11px] text-destructive')
                .children(`Its browser code failed in a browser: ${extension.islandError}`),
          isOff
            ? h.p.class('mt-1 text-[11px] text-muted-foreground').children('Turned off: it does not run. Its files, settings and data are kept.')
            : undefined,
          extension.error === null
            ? undefined
            : h.pre.class('mt-1 max-h-32 overflow-auto text-[11px] whitespace-pre-wrap text-destructive').children(extension.error),
          extension.settings.length === 0
            ? undefined
            : editing !== null && !editing.mine && editing.extension === extension.id
              ? settingsForm('settings', extension.id, extension.settings, editing)
              : h.div
                  .class('mt-2 flex items-center gap-2 border-t pt-2')
                  .children(
                    h.span.class('text-[11px] font-medium text-muted-foreground').children('Settings'),
                    h.span.class('min-w-0 flex-1 truncate text-[11px] text-muted-foreground').children(describeFields(extension.settings)),
                    isAdministrator
                      ? smallButton(
                          `settings-${extension.id}`,
                          'Change',
                          Message.ClickedEditSettings({ extension: extension.id }),
                          'outline',
                          'h-6 text-[11px]',
                        )
                      : undefined,
                  ),
          mine === undefined ? undefined : mySettingsBlock(mine),
        )
    }

    const extensionsSection = () =>
      h.section
        .attr('id', 'workshop-extensions')
        .class('mx-auto w-full max-w-3xl p-4')
        .children(
          heading(
            `${model.extensions.length} extension${model.extensions.length === 1 ? '' : 's'}, ${
              model.extensions.filter(extension => extension.state === 'active').length
            } running`,
          ),
          h.ul.class('flex flex-col gap-2').children(...model.extensions.map(extensionRow)),
          settingsHistory(),
        )

    // CUSTOMIZE AND PEOPLE

    /** Every place an extension can change the app, as bb lists a plugin's
     *  capabilities: where it shows, what is in it now, and an example. */
    const customizeSection = () =>
      h.section
        .attr('id', 'workshop-customize')
        .class('mx-auto w-full max-w-3xl p-4')
        .children(
          heading('What you can customize'),
          h.ul.class('grid gap-2 sm:grid-cols-2').children(
            ...CUSTOMIZATIONS.map(customization => {
              const now = filledBy(model, customization)
              return h.li
                .key(customization.id)
                .attrs({ id: `customize-${safeId(customization.id)}`, 'data-slot': customization.slot ?? '' })
                .class('flex flex-col gap-1 rounded-lg border bg-card p-3')
                .children(
                  h.div
                    .class('flex items-center gap-2')
                    .children(
                      h.span.class('flex-1 text-[13px] font-medium').children(customization.title),
                      customization.slot === null ? undefined : h.code.class('text-[10.5px] text-muted-foreground').children(customization.slot),
                    ),
                  h.p.class('text-[12px] text-muted-foreground').children(customization.where),
                  now === null
                    ? undefined
                    : h.p
                        .class('text-[11.5px]')
                        .children(h.span.class('text-muted-foreground').children('Now: '), now.length === 0 ? 'nothing yet' : now.join(', ')),
                  h.div
                    .class('mt-auto flex items-center justify-end gap-1.5 pt-1')
                    .children(
                      customization.seeAt === null
                        ? undefined
                        : h.a
                            .attr('href', customization.seeAt)
                            .class('text-[11.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline')
                            .children('See it'),
                      isAdministrator
                        ? smallButton(
                            `try-${safeId(customization.id)}`,
                            'Try an example',
                            Message.ClickedTryExample({ id: customization.id }),
                            'outline',
                            'h-6 text-[11px]',
                          )
                        : undefined,
                    ),
                )
            }),
          ),
        )

    const peopleSection = () =>
      h.section
        .attr('id', 'workshop-members')
        .class('mx-auto w-full max-w-3xl p-4')
        .children(
          heading('Who may change the app'),
          h.p
            .class('mb-3 text-[12px] text-muted-foreground')
            .children(
              'Administrators prompt changes, approve and undo them, change settings and turn extensions off and on. Members follow along and choose their own settings.',
            ),
          h.ul.class('divide-y rounded-lg border bg-card px-3').children(
            ...model.members.map(member =>
              h.li
                .key(member.id)
                .attrs({ id: `member-${member.id}`, 'data-role': member.role })
                .class('flex items-center gap-2 py-2 text-[12.5px]')
                .children(
                  h.span.class('min-w-0 flex-1 truncate').children(member.name),
                  badge(isAdmin(member) ? 'Administrator' : 'Member', isAdmin(member) ? STATE_CLASS.review : STATE_CLASS.queued),
                  isAdministrator && member.id !== model.shell.me.id
                    ? smallButton(
                        `role-${member.id}`,
                        isAdmin(member) ? 'Make member' : 'Make administrator',
                        Message.ClickedSetRole({ memberId: member.id, role: isAdmin(member) ? 'member' : 'admin' }),
                        'ghost',
                        'h-6 text-[11px]',
                      )
                    : undefined,
                ),
            ),
          ),
        )

    // THE PAGE

    const scrolling = (content: View.Input<Message>) => h.div.class('min-h-0 flex-1 overflow-y-auto').children(content)

    /** The open section; only it is rendered. */
    const sectionView = (): ReadonlyArray<View.Input<Message>> => {
      switch (model.section) {
        case 'chat':
          return [chatTranscript(), isAdministrator ? composer() : membersNote()]
        case 'extensions':
          return [scrolling(extensionsSection())]
        case 'changes':
          return [scrolling(changesSection())]
        case 'customize':
          return [scrolling(customizeSection())]
        case 'people':
          return [scrolling(peopleSection())]
      }
    }

    const header = h.header
      .attr('id', 'workshop-header')
      .class('flex h-11 shrink-0 items-center gap-2 border-b px-4')
      .children(
        h.h1.class('text-[13px] font-semibold').children('Extensions'),
        Icon(h, { name: 'chevron-right', className: 'size-3.5 text-muted-foreground' }),
        h.span.attr('id', 'workshop-title').class('max-w-md truncate text-[13px] text-muted-foreground').children(headerTitle(model)),
        h.p
          .attrs({ id: 'workshop-notice', 'aria-live': 'polite', title: model.notice ?? '' })
          .class('min-w-0 flex-1 truncate text-right text-[12px] text-muted-foreground')
          .children(model.notice ?? ''),
      )

    return frame(
      h,
      model.shell,
      PATH,
      header,
      h.div.class('flex min-h-0 flex-1').children(sectionNav(), h.div.class('flex min-w-0 flex-1 flex-col').children(...sectionView())),
    )
  },
})

// PAGE

/** The section and conversation of a request; a path the page does not
 *  serve is not found. */
const placeOf = (request: PageRequest) => {
  const place = locate(request.url)
  return place === null ? Effect.fail(new PageNotFound()) : Effect.succeed(place)
}

let visits = 0

const propsOf = (request: PageRequest) =>
  Effect.gen(function* () {
    const shell = yield* loadShell(request)
    const place = yield* placeOf(request)
    const runs = yield* Changes.use(changes => changes.current)
    const extensions = yield* Extensions.use(extensions => extensions.current)
    const settingsChanges = yield* Extensions.use(extensions => extensions.currentSettingsChanges)
    const members = (yield* Workspace.use(workspace => workspace.current)).members
    const inventory = yield* Contributions.use(contributions => contributions.inventory)
    const pages = yield* PageHost.use(host => host.pages)
    const mySettings = yield* Extensions.use(extensions => Stream.runHead(extensions.memberSettings(shell.me.id))).pipe(
      Effect.map(head => (head._tag === 'Some' ? head.value : [])),
    )
    visits += 1
    return {
      shell,
      section: place.section,
      thread: threadFor(runs, place.thread),
      runs,
      extensions,
      settingsChanges,
      members,
      inventory,
      pages,
      mySettings,
      visit: visits,
    } satisfies Props
  })

export const page = Hyper.page({
  name: 'workshop',
  component: WorkshopPage,
  props: propsOf,
  // Links between the sections and conversations stay in the session.
  onUrlChange: propsOf,
})
