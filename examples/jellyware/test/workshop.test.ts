import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Stream } from 'effect'
import { Component } from 'effect/ui'
import { Story } from 'effect/ui/testing'

import { PageHost, PushUrl, ReplaceUrl } from '@hyper-effect/core'
import { openPage, openStream, readUntil, serve } from '@hyper-effect/core/testing'
import {
  type Activity,
  Changes,
  Contributions,
  CurrentExtension,
  type MemberSettings,
  type ExtensionStatus,
  Extensions,
  type FileDiff,
  ReviewRefused,
  type Run,
  type SettingsChange,
  UndoRefused,
} from '@hyper-effect/jellyware'

import { USER_COOKIE_NAME, cookieValue } from '@/app/auth'
import { SEED_MEMBERS } from '@/app/seed'
import * as Store from '@/app/store'
import { CUSTOMIZATIONS } from '@/app/extensions'
import * as Commands from '@/app/workshop/commands'
import * as Workshop from '@/app/workshop/page'

/* The workshop page: prompts start runs (conversations in Chat, with what
   the agent does as it works), administrators approve or reject them after
   reading the diff, undo only for installed runs and turn extensions off
   and on, members only look; each section renders at a path of its own.
   Effect UI's Story drives update with messages and resolves Commands by
   hand; the page over HTTP runs with the page's Commands and test doubles
   of jellyware's services. */

const ada = SEED_MEMBERS[0]!
const grace = SEED_MEMBERS[1]!

const run = (id: string, state: Run['state']): Run => ({
  id,
  prompt: 'Add a page',
  author: 'Ada',
  startedAt: Date.UTC(2026, 10, 23, 12),
  finishedAt: null,
  state,
  attempts: 1,
  changes: [{ id: 'standup', action: 'changed', before: 'a', after: 'b' }],
  summary: 'Added the page.',
  error: state === 'failed' ? 'standup/page.ts(3,1): error TS2322' : null,
  reviewer: null,
  thread: null,
  options: null,
  warnings: [],
})

/** A follow-up of `thread`. */
const followUp = (id: string, state: Run['state'], thread: string): Run => ({
  ...run(id, state),
  thread,
  startedAt: run(id, state).startedAt + 60_000,
})

const standup: ExtensionStatus = {
  id: 'standup',
  name: 'Stand-up',
  version: '1',
  description: null,
  isolated: false,
  data: null,
  islands: [],
  islandError: null,
  state: 'active',
  running: 1,
  error: null,
  settings: [],
}

const related: ExtensionStatus = {
  id: 'related',
  name: 'Related issues',
  version: '2',
  description: null,
  isolated: false,
  data: null,
  islands: [],
  islandError: null,
  state: 'active',
  running: 1,
  error: null,
  settings: [
    {
      key: 'max',
      spec: {
        type: 'number',
        label: 'Issues shown',
        default: 5,
        min: 1,
        max: 20,
        scope: 'member',
      },
      value: 5,
      isSet: true,
    },
    {
      key: 'urgentAction',
      spec: { type: 'boolean', label: 'Offer Mark urgent', default: true },
      value: true,
      isSet: true,
    },
    {
      key: 'token',
      spec: { type: 'secret', label: 'Token' },
      value: '',
      isSet: true,
    },
  ],
}

const relatedMine: MemberSettings = {
  extension: 'related',
  name: 'Related issues',
  fields: [
    {
      key: 'max',
      spec: {
        type: 'number',
        label: 'Issues shown',
        default: 5,
        min: 1,
        max: 20,
        scope: 'member',
      },
      value: 3,
      isSet: true,
    },
  ],
  own: ['max'],
}

const change = (id: string, state: SettingsChange['state']): SettingsChange => ({
  id,
  extension: 'related',
  author: 'Ada',
  at: Date.UTC(2026, 10, 24, 9),
  before: { max: 5 },
  after: { max: 8 },
  state,
  error: null,
})

const props = (
  runs: ReadonlyArray<Run> = [],
  settingsChanges: ReadonlyArray<SettingsChange> = [],
  me = ada,
  section: Workshop.Section = 'chat',
  thread: string | null = null,
): Workshop.Props => ({
  shell: { me, counts: { my: 0, ENG: 0, DES: 0 }, nav: [] },
  section,
  thread,
  runs,
  extensions: [standup, related],
  settingsChanges,
  members: SEED_MEMBERS,
  inventory: { nav: [], slots: [], badges: [], data: [], commands: [] },
  pages: [],
  mySettings: [relatedMine],
  visit: 1,
})

/** A Story of the page with these props: Commands are resolved by hand. */
const story = (...args: Parameters<typeof props>) => Story.make(Workshop.WorkshopPage, props(...args))

const fileDiff: FileDiff = {
  extension: 'standup',
  path: 'extension.ts',
  action: 'changed',
  added: 1,
  removed: 1,
  lines: [
    { kind: 'gap', text: '4 unchanged lines' },
    { kind: 'removed', text: "label: 'Stand-up'" },
    { kind: 'added', text: "label: 'Daily'" },
  ],
  truncated: false,
}

const { Message } = Workshop

/** What the agent did in run three. */
const activity: ReadonlyArray<Activity> = [
  {
    _tag: 'Step',
    id: 'agent-1',
    at: 1,
    until: 9000,
    text: 'The agent works on the change',
    state: 'done',
    detail: null,
  },
  {
    _tag: 'Tool',
    id: 'tool-1-a',
    at: 2,
    until: 30,
    name: 'read',
    target: 'standup/page.ts',
    state: 'done',
    detail: null,
  },
  { _tag: 'Said', at: 40, text: 'I renamed the entry.\nChanged: standup' },
  {
    _tag: 'Step',
    id: 'check-1-1',
    at: 50,
    until: 4000,
    text: 'Typecheck',
    state: 'done',
    detail: null,
  },
]

const done: Commands.Outcome = { _tag: 'Done' }

describe('workshop: update (Story)', () => {
  it.effect('starts a run with the prompt and clears the field', () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(Message.SubmittedPrompt())
      assert.strictEqual(s.model.notice, 'Describe the change first.')
      s.send(Message.ChangedPrompt({ text: '  Add a stand-up page  ' }))
        .send(Message.SubmittedPrompt())
        .expectExact(
          Commands.StartRun.make({
            prompt: 'Add a stand-up page',
            author: ada.name,
            thread: null,
          }),
        )
      assert.strictEqual(s.model.prompt, '')
      assert.isNull(s.model.notice)
      // The new conversation opens, and the address bar follows.
      s.resolve(Commands.StartRun, { _tag: 'Started', runId: 'new' })
      assert.strictEqual(s.model.thread, 'new')
      s.expectExact(ReplaceUrl.make({ url: '/extensions/chat/new' })).resolve(ReplaceUrl, Component.noop)
    }).pipe(Effect.scoped),
  )

  it.effect('follows up the open conversation, once the agent is done with it', () =>
    Effect.gen(function* () {
      const s = yield* story([followUp('two', 'working', 'one'), run('one', 'installed')], [], ada, 'chat', 'one')
      s.send(Message.ChangedPrompt({ text: 'Make it blue' }))
        .send(Message.SubmittedPrompt())
        .expectNone()
      assert.include(s.model.notice ?? '', 'still working')
      s.send(
        Message.GotRuns({
          runs: [followUp('two', 'review', 'one'), run('one', 'installed')],
        }),
      )
        .send(Message.SubmittedPrompt())
        .expectExact(
          Commands.StartRun.make({
            prompt: 'Make it blue',
            author: ada.name,
            thread: 'one',
          }),
        )
        // A follow-up stays in its conversation.
        .resolve(Commands.StartRun, { _tag: 'Started', runId: 'three' })
        .expectNone()
      assert.strictEqual(s.model.thread, 'one')
    }).pipe(Effect.scoped),
  )

  it.effect('shows why a run did not start', () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(Message.ChangedPrompt({ text: 'Add a page' }))
        .send(Message.SubmittedPrompt())
        .resolve(Commands.StartRun, {
          _tag: 'Refused',
          message: 'Too many runs.',
        })
        .expectNone()
      assert.strictEqual(s.model.notice, 'Too many runs.')
      assert.isNull(s.model.thread)
    }).pipe(Effect.scoped),
  )

  it.effect('opens sections and conversations from the URL, and keeps only the open conversation’s activity', () =>
    Effect.gen(function* () {
      const said: ReadonlyArray<Activity> = [{ _tag: 'Said', at: 1, text: 'Done.' }]
      const s = yield* story([followUp('two', 'review', 'one'), run('one', 'installed'), run('other', 'failed')], [], ada, 'extensions')
      // A follow-up's id opens its conversation.
      s.send(Message.ChangedUrl({ section: 'chat', thread: 'two' }))
      assert.strictEqual(s.model.section, 'chat')
      assert.strictEqual(s.model.thread, 'one')
      s.send(Message.GotActivity({ runId: 'two', activity: said })).send(Message.GotActivity({ runId: 'other', activity: said }))
      assert.deepStrictEqual(Object.keys(s.model.activity), ['two'])
      s.send(Message.ChangedUrl({ section: 'chat', thread: 'nobody' }))
      assert.isNull(s.model.thread)
      assert.deepStrictEqual(s.model.activity, {})
      assert.deepStrictEqual(Workshop.locate(new URL('http://x/extensions')), { section: 'extensions', thread: null })
      assert.deepStrictEqual(Workshop.locate(new URL('http://x/extensions/changes')), { section: 'changes', thread: null })
      assert.deepStrictEqual(Workshop.locate(new URL('http://x/extensions/chat/abc')), { section: 'chat', thread: 'abc' })
      assert.isNull(Workshop.locate(new URL('http://x/extensions/nothing')))
      assert.isNull(Workshop.locate(new URL('http://x/extensions/people/abc')))
    }).pipe(Effect.scoped),
  )

  it.effect('moves to the section of new props, also back to one it had before', () =>
    Effect.gen(function* () {
      const s = yield* story([], [], ada, 'customize')
      s.send(Message.ClickedTryExample({ id: 'issues.badges' }))
        .expectExact(PushUrl.make({ url: '/extensions/chat' }))
        .resolve(PushUrl, Component.noop)
      assert.strictEqual(s.model.section, 'chat')
      // Back: the same URL as the first props, loaded again, starts the
      // url Subscription anew, which sends the props' place.
      s.props(current => ({
        ...current,
        visit: current.visit + 1,
      })).subscription('url:2', Message.ChangedUrl({ section: 'customize', thread: null }))
      assert.strictEqual(s.model.section, 'customize')
    }).pipe(Effect.scoped),
  )

  it.effect('undoes only installed runs, whatever a browser posts', () =>
    Effect.gen(function* () {
      const s = yield* story([run('one', 'installed'), run('two', 'failed')])
      s.send(Message.ClickedUndo({ runId: 'two' }))
        .send(Message.ClickedUndo({ runId: 'unknown' }))
        .expectNone()
        .send(Message.ClickedUndo({ runId: 'one' }))
        .expectExact(Commands.UndoRun.make({ runId: 'one' }))
        .resolve(Commands.UndoRun, {
          _tag: 'Failed',
          message: 'standup changed since this run.',
        })
      assert.strictEqual(s.model.notice, 'standup changed since this run.')
    }).pipe(Effect.scoped),
  )
})

describe('workshop: roles and review (Story)', () => {
  it.effect('lets an administrator approve or reject only runs waiting for review', () =>
    Effect.gen(function* () {
      const s = yield* story([run('waiting', 'review'), run('live', 'installed')])
      s.send(Message.ClickedApprove({ runId: 'live' }))
        .send(Message.ClickedReject({ runId: 'unknown' }))
        .expectNone()
        .send(Message.ClickedApprove({ runId: 'waiting' }))
        .expectExact(Commands.Approve.make({ runId: 'waiting', reviewer: ada.name }))
        .resolve(Commands.Approve, {
          _tag: 'Failed',
          message: 'standup changed since this run started.',
        })
      assert.strictEqual(s.model.notice, 'standup changed since this run started.')
      s.send(Message.ClickedReject({ runId: 'waiting' }))
        .expectExact(Commands.Reject.make({ runId: 'waiting', reviewer: ada.name }))
        .resolve(Commands.Reject, done)
    }).pipe(Effect.scoped),
  )

  it.effect('refuses every change a member’s browser posts', () =>
    Effect.gen(function* () {
      const s = yield* story([run('waiting', 'review'), run('live', 'installed')], [change('two', 'applied')], grace)
      s.send(Message.ChangedPrompt({ text: 'Add a page' }))
        .send(Message.SubmittedPrompt())
        .send(Message.ClickedApprove({ runId: 'waiting' }))
        .send(Message.ClickedReject({ runId: 'waiting' }))
        .send(Message.ClickedUndo({ runId: 'live' }))
        .send(Message.ClickedEditSettings({ extension: 'related' }))
        .send(Message.ClickedUndoSettings({ changeId: 'two' }))
        .send(Message.ClickedSetRole({ memberId: 'grace', role: 'admin' }))
        .send(Message.ClickedToggleExtension({ extension: 'standup' }))
        .send(Message.ClickedTryExample({ id: 'issues.badges' }))
        .expectNone()
      assert.isNull(s.model.editing)
      assert.strictEqual(s.model.prompt, 'Add a page')
      // Looking at a run's changes is for everyone.
      s.send(Message.ClickedShowChanges({ runId: 'live' }))
      assert.deepStrictEqual(s.model.shown, ['live'])
    }).pipe(Effect.scoped),
  )

  it.effect('gives roles to others, and closes the settings form of a member who loses the role', () =>
    Effect.gen(function* () {
      const s = yield* story()
      // Not to oneself, and only to members who exist.
      s.send(Message.ClickedSetRole({ memberId: ada.id, role: 'member' }))
        .send(Message.ClickedSetRole({ memberId: 'nobody', role: 'admin' }))
        .expectNone()
        .send(Message.ClickedSetRole({ memberId: grace.id, role: 'admin' }))
        .expectExact(
          Commands.SetRole.make({
            memberId: grace.id,
            role: 'admin',
            actorId: ada.id,
          }),
        )
        .resolve(Commands.SetRole, done)
        .send(Message.ClickedEditSettings({ extension: 'related' }))
      assert.isNotNull(s.model.editing)
      s.send(
        Message.GotShell({
          shell: {
            me: { ...ada, role: 'member' },
            counts: { my: 0, ENG: 0, DES: 0 },
            nav: [],
          },
        }),
      )
      assert.isNull(s.model.editing)
    }).pipe(Effect.scoped),
  )
})

describe('workshop: extensions off and on (Story)', () => {
  it.effect('turns an extension off and on, for administrators only', () =>
    Effect.gen(function* () {
      const off: ExtensionStatus = {
        ...standup,
        state: 'disabled',
        running: null,
      }
      const s = yield* story([], [], ada, 'extensions')
      s.send(Message.ClickedToggleExtension({ extension: 'nothing' }))
        .expectNone()
        .send(Message.ClickedToggleExtension({ extension: 'standup' }))
        .expectExact(Commands.SetEnabled.make({ extension: 'standup', enabled: false }))
        .resolve(Commands.SetEnabled, 'Turned off.')
        .send(Message.GotExtensions({ extensions: [off, related] }))
        .send(Message.ClickedToggleExtension({ extension: 'standup' }))
        .expectExact(Commands.SetEnabled.make({ extension: 'standup', enabled: true }))
        .resolve(Commands.SetEnabled, 'Turned on.')
      assert.strictEqual(s.model.notice, 'Turned on.')
      const member = yield* story([], [], grace, 'extensions')
      member.send(Message.ClickedToggleExtension({ extension: 'standup' })).expectNone()
    }).pipe(Effect.scoped),
  )
})

describe('workshop: what you can customize (Story)', () => {
  it.effect('fills the prompt with an example, for administrators only', () =>
    Effect.gen(function* () {
      const example = CUSTOMIZATIONS.find(each => each.id === 'issues.badges')!.example
      const s = yield* story()
      s.send(Message.ClickedTryExample({ id: 'nothing' }))
      assert.strictEqual(s.model.prompt, '')
      s.send(Message.ClickedTryExample({ id: 'issues.badges' })).expectNone()
      assert.strictEqual(s.model.prompt, example)
      // From another section: a new conversation opens with it.
      const other = yield* story([], [], ada, 'customize')
      other.send(Message.ClickedTryExample({ id: 'issues.badges' }))
      assert.strictEqual(other.model.section, 'chat')
      assert.isNull(other.model.thread)
      assert.strictEqual(other.model.prompt, example)
      other.expectExact(PushUrl.make({ url: '/extensions/chat' })).resolve(PushUrl, Component.noop)
      const member = yield* story([], [], grace)
      member.send(Message.ClickedTryExample({ id: 'issues.badges' }))
      assert.strictEqual(member.model.prompt, '')
    }).pipe(Effect.scoped),
  )
})

describe('workshop: secrets and your own settings (Story)', () => {
  it.effect('starts a secret empty, sends it as typed, and removes it for administrators only', () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(Message.ClickedEditSettings({ extension: 'related' }))
      assert.deepStrictEqual(s.model.editing?.values, {
        max: '5',
        urgentAction: 'true',
        token: '',
      })
      s.send(Message.ClickedClearSecret({ key: 'max' }))
        .expectNone()
        .send(Message.ClickedClearSecret({ key: 'token' }))
        .expectExact(
          Commands.ClearSecret.make({
            extension: 'related',
            key: 'token',
            author: ada.name,
          }),
        )
      assert.isNull(s.model.editing)
      s.resolve(Commands.ClearSecret, 'Removed.')
    }).pipe(Effect.scoped),
  )

  it.effect('lets every member change and reset their own values, and nothing else', () =>
    Effect.gen(function* () {
      const s = yield* story([], [], grace)
      s.send(Message.ClickedEditSettings({ extension: 'related' }))
      assert.isNull(s.model.editing)
      s.send(Message.ClickedEditMine({ extension: 'related' }))
      assert.deepStrictEqual(s.model.editing, {
        extension: 'related',
        values: { max: '3' },
        mine: true,
      })
      s.send(Message.ClickedClearSecret({ key: 'token' }))
        .send(Message.ChangedSetting({ key: 'max', value: '2' }))
        .send(Message.SubmittedSettings())
        .expectExact(
          Commands.ConfigureMine.make({
            extension: 'related',
            memberId: grace.id,
            values: { max: '2' },
          }),
        )
        .resolve(Commands.ConfigureMine, 'Saved your settings.')
        .send(Message.ClickedResetMine({ extension: 'related' }))
        .expectExact(
          Commands.ResetMine.make({
            extension: 'related',
            memberId: grace.id,
          }),
        )
        .resolve(Commands.ResetMine, 'Back on the defaults.')
    }).pipe(Effect.scoped),
  )
})

describe('workshop: settings (Story)', () => {
  it.effect('edits an extension’s settings as text and sends them to configure', () =>
    Effect.gen(function* () {
      const s = yield* story()
      // An extension without settings has no form.
      s.send(Message.ClickedEditSettings({ extension: 'standup' }))
      assert.isNull(s.model.editing)
      s.send(Message.ClickedEditSettings({ extension: 'related' }))
      assert.deepStrictEqual(s.model.editing, {
        extension: 'related',
        values: { max: '5', urgentAction: 'true', token: '' },
        mine: false,
      })
      s.send(Message.ChangedSetting({ key: 'max', value: '8' }))
        // Keys that are not settings are ignored.
        .send(Message.ChangedSetting({ key: 'other', value: 'x' }))
        .send(Message.ClickedToggleSetting({ key: 'urgentAction' }))
        .send(Message.SubmittedSettings())
        .expectExact(
          Commands.Configure.make({
            extension: 'related',
            values: { max: '8', urgentAction: 'false', token: '' },
            author: ada.name,
          }),
        )
      assert.isNull(s.model.editing)
      s.resolve(Commands.Configure, 'Saved.')
      assert.strictEqual(s.model.notice, 'Saved.')
    }).pipe(Effect.scoped),
  )

  it.effect('undoes only applied settings changes', () =>
    Effect.gen(function* () {
      const s = yield* story([], [change('one', 'reverted'), change('two', 'applied')])
      s.send(Message.ClickedUndoSettings({ changeId: 'one' }))
        .expectNone()
        .send(Message.ClickedUndoSettings({ changeId: 'two' }))
        .expectExact(Commands.UndoSettings.make({ changeId: 'two' }))
        .resolve(Commands.UndoSettings, 'Undone.')
    }).pipe(Effect.scoped),
  )
})

describe('workshop: the page over HTTP', () => {
  // Related's card and command, registered as the loader would: owned by it.
  const contributions = Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* Contributions
      yield* registry.slot({
        slot: 'issue.sidebar',
        id: 'related',
        content: () => Stream.never,
      })
      yield* registry.command({
        id: 'related.mark-urgent',
        run: () => Effect.succeed(''),
      })
    }).pipe(Effect.provideService(CurrentExtension, 'related')),
  ).pipe(Layer.provideMerge(Contributions.layer))
  const pageHost = Layer.succeed(
    PageHost,
    PageHost.of({
      mount: () => Effect.void,
      mountRoutes: () => Effect.void,
      names: Effect.succeed(['standup']),
      pages: Effect.succeed([{ name: 'standup', paths: ['/standup'], owner: 'standup' }]),
    }),
  )
  const services = Workshop.commands.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Store.layer,
        contributions,
        pageHost,
        Layer.succeed(
          Changes,
          Changes.of({
            changes: Stream.make([run('one', 'installed'), run('two', 'failed'), run('three', 'review')]),
            current: Effect.succeed([run('one', 'installed'), run('two', 'failed'), run('three', 'review')]),
            start: () => Effect.succeed('four'),
            activity: runId => Stream.make(runId === 'three' ? activity : []),
            undo: () => Effect.fail(new UndoRefused({ message: 'no' })),
            approve: () => Effect.void,
            reject: () => Effect.void,
            diff: runId => (runId === 'three' ? Effect.succeed([fileDiff]) : Effect.fail(new ReviewRefused({ message: 'no' }))),
          }),
        ),
        Layer.succeed(
          Extensions,
          Extensions.of({
            changes: Stream.make([standup, related]),
            current: Effect.succeed([standup, related]),
            reload: () => Effect.void,
            configure: () => Effect.fail('not in this test'),
            undoSettings: () => Effect.void,
            settingsChanges: Stream.make([change('two', 'applied')]),
            currentSettingsChanges: Effect.succeed([change('two', 'applied')]),
            clearSecrets: () => Effect.fail('not in this test'),
            memberSettings: () => Stream.make([relatedMine]),
            configureMember: () => Effect.void,
            resetMember: () => Effect.void,
            setEnabled: () => Effect.void,
            islandCode: () => Effect.succeedNone,
            reportIslandError: () => Effect.void,
          }),
        ),
      ),
    ),
  )

  const options = { path: Workshop.PATH, paths: Workshop.PATHS }
  /** Each section of the page as `name` sees it. */
  const sections = async (handler: Parameters<typeof openPage>[0], name: string) => {
    const cookie = `${USER_COOKIE_NAME}=${cookieValue(name)}`
    const html: Record<string, string> = {}
    for (const path of [
      '/extensions',
      '/extensions/chat',
      '/extensions/chat/three',
      '/extensions/changes',
      '/extensions/customize',
      '/extensions/people',
    ]) {
      const page = await openPage(handler, path, cookie)
      assert.strictEqual(page.response.status, 200, path)
      html[path] = page.html
    }
    return html
  }

  it('renders each section for an administrator', async () => {
    const server = serve(Workshop.page, options, undefined, services)
    try {
      const html = await sections(server.handler, 'Ada')
      const extensions = html['/extensions']!
      const chat = html['/extensions/chat']!
      const thread = html['/extensions/chat/three']!
      const changes = html['/extensions/changes']!
      const customize = html['/extensions/customize']!
      const people = html['/extensions/people']!
      // The second sidebar, on every section, with the conversations.
      for (const page of Object.values(html)) {
        for (const section of Workshop.SECTIONS) assert.include(page, `id="section-${section}"`)
        assert.include(page, 'id="thread-three"')
        assert.include(page, 'Manage extensions')
      }
      assert.match(extensions, /<a[^>]*aria-current="page"[^>]*id="section-extensions"|<a[^>]*id="section-extensions"[^>]*aria-current="page"/)
      // Extensions: what each adds, its settings, on and off.
      assert.include(extensions, 'id="extension-standup"')
      assert.include(extensions, 'id="toggle-standup"')
      assert.match(extensions, /id="extension-adds-related"[^>]*>.*cards on an issue · command related\.mark-urgent/)
      assert.match(extensions, /id="extension-adds-standup"[^>]*>.*page \/standup/)
      assert.include(extensions, 'id="settings-related"')
      assert.notInclude(extensions, 'id="settings-standup"')
      assert.include(extensions, 'id="undo-settings-two"')
      assert.include(extensions, 'max 5 → 8')
      assert.include(extensions, 'id="mine-edit-related"')
      assert.notInclude(extensions, 'id="workshop-prompt"')
      // Chat: a new conversation with examples; a conversation with its run.
      assert.include(chat, 'id="workshop-prompt"')
      assert.include(chat, 'id="suggest-issues-badges"')
      assert.include(thread, 'id="run-three"')
      assert.include(thread, 'id="approve-three"')
      assert.include(thread, 'id="diff-three"')
      assert.include(thread, 'Follow up')
      // Changes: every run, with review and undo.
      assert.include(changes, 'id="run-one"')
      assert.include(changes, 'id="undo-one"')
      assert.include(changes, 'id="approve-three"')
      assert.include(changes, 'id="reject-three"')
      assert.include(changes, 'id="changes-one"')
      assert.include(changes, 'id="open-chat-one"')
      assert.notInclude(changes, 'id="undo-two"')
      assert.include(changes, 'error TS2322')
      // Every way to customize, with what fills it now and an example.
      for (const each of CUSTOMIZATIONS) assert.include(customize, `>${each.title}<`)
      assert.include(customize, 'id="try-issues-badges"')
      assert.match(customize, /id="customize-issue-sidebar"[\s\S]*?Now: <\/span>Related issues/)
      assert.match(customize, /id="customize-issues-badges"[\s\S]*?Now: <\/span>nothing yet/)
      assert.include(people, 'id="role-grace"')
      assert.notInclude(people, 'id="role-ada"')
      // A path the page does not serve.
      const missing = await openPage(server.handler, '/extensions/nothing', `${USER_COOKIE_NAME}=${cookieValue('Ada')}`)
      assert.strictEqual(missing.response.status, 404)
    } finally {
      await server.dispose()
    }
  })

  it('streams what the agent does in a conversation', async () => {
    const server = serve(Workshop.page, options, undefined, services)
    try {
      const page = await openPage(server.handler, '/extensions/chat/three', `${USER_COOKIE_NAME}=${cookieValue('Ada')}`)
      const stream = await readUntil(await openStream(server.handler, page), 'Typecheck')
      assert.include(stream, 'data-tool="read"')
      assert.include(stream, 'standup/page.ts')
      assert.include(stream, 'I renamed the entry.')
      assert.notInclude(stream, 'Changed: standup')
    } finally {
      await server.dispose()
    }
  })

  it('shows a member the runs and their changes, but nothing to change', async () => {
    const server = serve(Workshop.page, options, undefined, services)
    try {
      const html = await sections(server.handler, 'Grace')
      const all = Object.values(html).join('\n')
      assert.include(html['/extensions/chat']!, 'Only administrators change the app. Ask Ada Lovelace')
      assert.notInclude(all, 'id="workshop-prompt"')
      assert.notInclude(all, 'id="new-chat"')
      assert.include(html['/extensions/changes']!, 'id="run-three"')
      assert.include(html['/extensions/changes']!, 'Waiting for an administrator')
      for (const id of [
        'approve-three',
        'reject-three',
        'undo-one',
        'settings-related',
        'undo-settings-two',
        'role-ada',
        'toggle-standup',
        'suggest-issues-badges',
      ]) {
        assert.notInclude(all, `id="${id}"`)
      }
      assert.include(html['/extensions/changes']!, 'id="changes-one"')
      assert.include(html['/extensions/customize']!, 'id="customize-issues-palette"')
      assert.notInclude(all, 'id="try-issues-palette"')
      // Their own settings, with what is theirs and what is the default.
      assert.include(html['/extensions']!, 'id="mine-edit-related"')
      assert.include(html['/extensions']!, 'Issues shown: 3 (yours)')
      // A secret shows only as set.
      assert.include(html['/extensions']!, 'token set')
    } finally {
      await server.dispose()
    }
  })
})

describe('workspace roles', () => {
  it.effect('only administrators give roles, and one administrator always stays', () =>
    Effect.gen(function* () {
      const workspace = yield* Store.Workspace
      const reason = (effect: Effect.Effect<void, Store.InvalidChange>) =>
        effect.pipe(
          Effect.as('done'),
          Effect.catchTag('InvalidChange', error => Effect.succeed(error.reason)),
        )
      const newcomer = yield* workspace.memberFor('Lukas')
      assert.strictEqual(newcomer.role, 'member')
      assert.strictEqual(yield* reason(workspace.setRole('lukas', 'admin', 'grace')), 'Only administrators give roles.')
      assert.strictEqual(yield* reason(workspace.setRole('ada', 'member', 'ada')), 'The workspace needs at least one administrator.')
      assert.strictEqual(yield* reason(workspace.setRole('lukas', 'admin', 'ada')), 'done')
      assert.strictEqual(yield* reason(workspace.setRole('ada', 'member', 'lukas')), 'done')
      const roles = (yield* workspace.current).members.map(member => `${member.id}:${member.role}`)
      assert.includeMembers(roles, ['ada:member', 'lukas:admin'])
    }).pipe(Effect.provide(Store.layer)),
  )
})
