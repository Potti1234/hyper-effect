import { Effect, Option, Schema as S, Stream } from 'effect'
import { Command, Component, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { LoadUrl, page as hyperPage, PageContext, PageNotFound, PageRedirect, type PageRequest } from '@hyper-effect/core'

import { BlockDescription, contentKey, type DescribedConfig, makeRegistry, withDescribed } from '@/dashboard/Block'
import { makeDashboardEditor } from '@/dashboard/DashboardEditor'
import { DashboardStore } from '@/dashboard/DashboardStore'
import { CachedDraft, DashboardDocument, type DashboardLayout, DashboardSummary } from '@/dashboard/Layout'
import { Button } from '@/crease/ui/button'
import { Icon } from '@/crease/ui/icon'

import type { Contributions } from '@hyper-effect/jellyware'

import { requireUser } from '../auth'
import { frame, loadShell, Shell, shellChanges } from '../extensions'
import { Workspace } from '../store'
import { blockContent, blockDescriptions, DashboardBlocks } from './blocks'
import { renderBlock } from './render'
import { MemberDrafts } from './store'

/* Dashboards: the dashboard library's editor as a hyper-effect page. The
   editor runs in the page's session on the server; the browser runs only
   the grid's gesture tracking (the TrackGrid Mount, in src/client.ts) and
   the chart islands, and gets everything else as morphs.

   Its blocks are contributions (src/app/dashboards/blocks.ts): the catalog
   follows them as extensions come and go, and each block's content is a
   Stream the editor follows while the block is shown. The first render
   waits briefly for the content of the blocks on the dashboard, so the page
   arrives filled in; what takes longer streams in. */

export const PATH = '/dashboards'
export const PATHS = [`${PATH}/:id`]

/** How long the first render waits for a block's content. */
const FIRST_CONTENT = '300 millis'

// THE EDITOR

/** The member of the session the current effect runs in. */
const sessionMemberId = Effect.gen(function* () {
  const page = yield* PageContext
  const name = yield* Effect.orDie(requireUser(page.request()))
  const member = yield* Workspace.use(workspace => workspace.memberFor(name))
  return member.id
})

/** No blocks in code: every block is a contribution, the app's own too. */
const registry = makeRegistry([])

export const Editor = makeDashboardEditor(registry, {
  describedBlocks: {
    render: renderBlock,
    contentOf: ({ config, type }) => Stream.unwrap(Effect.map(sessionMemberId, memberId => blockContent(type, config, memberId))),
  },
})

// PROPS AND MODEL

export const Props = S.Struct({
  shell: Shell,
  dashboards: S.Array(DashboardSummary),
  document: DashboardDocument,
  draft: S.NullOr(CachedDraft),
  startEditing: S.Boolean,
  blocks: S.Array(BlockDescription),
  content: S.Record(S.String, S.Json),
})
export type Props = typeof Props.Type

export const Model = S.Struct({
  shell: Shell,
  dashboards: S.Array(DashboardSummary),
  blocks: S.Array(BlockDescription),
  creating: S.Boolean,
  notice: S.NullOr(S.String),
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = UiSchema.TaggedEnum({
  GotShell: { shell: Shell },
  GotBlocks: { blocks: S.Array(BlockDescription) },
  SavedDashboard: { document: DashboardDocument },
  ClickedNew: {},
  CreatedDashboard: { id: S.String },
  FailedCreateDashboard: { reason: S.String },
})
export type Message = typeof Message.Type

// COMMANDS

export class CreateDashboard extends Command.Service<CreateDashboard>()('jellyware/CreateDashboard', {
  args: {},
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* DashboardStore
      return () =>
        store.create({ name: 'Untitled dashboard', columns: 4, items: [] }).pipe(
          Effect.match({
            onSuccess: document => Message.CreatedDashboard({ id: document.id }),
            onFailure: error => Message.FailedCreateDashboard({ reason: error.reason }),
          }),
        )
    }),
  )
}

// SUBSCRIPTIONS

const shellUpdates = (memberId: string) =>
  Subscription.make('shell', memberId, memberId => shellChanges(memberId).pipe(Stream.map(shell => Message.GotShell({ shell }))))

const blockUpdates = (memberId: string) =>
  Subscription.make('dashboard-blocks', memberId, memberId =>
    blockDescriptions(memberId).pipe(Stream.map(blocks => Message.GotBlocks({ blocks }))),
  )

// VIEW

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const tabs = (h: Html.H<Message>, model: Model, activeId: string) =>
  h.nav
    .attr('aria-label', 'Dashboards')
    .class('flex min-w-0 flex-1 items-center gap-1 overflow-x-auto')
    .children(
      model.dashboards.map(dashboard =>
        h.a
          .key(dashboard.id)
          .attr('href', `${PATH}/${dashboard.id}`)
          .attr('aria-current', dashboard.id === activeId ? 'page' : undefined)
          .class(
            'shrink-0 rounded-md px-2 py-1 text-[13px] hover:bg-accent',
            dashboard.id === activeId ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground',
          )
          .children(dashboard.name || 'Untitled dashboard'),
      ),
    )

// COMPONENT

export const DashboardsPage = Html.component({
  name: 'DashboardsPage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({ shell: $.props.shell, dashboards: $.props.dashboards, blocks: $.props.blocks, creating: false, notice: null }),
  update: ($, message) =>
    Message.match(message, {
      GotShell: ({ shell }) => $.evolve({ shell }),
      // A new array only when they changed: the editor rebuilds its catalog for it.
      GotBlocks: ({ blocks }) => (sameJson(blocks, $.model.blocks) ? $.model : $.evolve({ blocks })),
      SavedDashboard: ({ document }) =>
        $.evolve({
          dashboards: dashboards =>
            dashboards.map(each => (each.id === document.id ? { ...each, name: document.layout.name } : each)),
        }),
      ClickedNew: () => ($.model.creating ? $.model : $.evolve({ creating: true, notice: null }).run(CreateDashboard.make({}))),
      CreatedDashboard: ({ id }) => $.evolve({ creating: false }).run(LoadUrl.make({ url: `${PATH}/${id}?edit=1` })),
      FailedCreateDashboard: ({ reason }) => $.evolve({ creating: false, notice: `Couldn't create a dashboard: ${reason}` }),
    }),
  subscriptions: $ => [shellUpdates($.model.shell.me.id), blockUpdates($.model.shell.me.id)],
  head: $ => [Head.title(`${$.props.document.layout.name || 'Dashboard'} · Linear`)],
  view: (h, model) =>
    frame(
      h,
      model.shell,
      PATH,
      h.header
        .attr('id', 'dashboards-header')
        .class('flex h-11 shrink-0 items-center gap-3 border-b px-4')
        .children(
          h.span.class('flex shrink-0 items-center gap-1.5 text-[13px] font-semibold').children(
            Icon(h, { name: 'layout-dashboard', size: 'sm' }),
            'Dashboards',
          ),
          tabs(h, model, h.props.document.id),
          Button(h, { variant: 'ghost', size: 'sm', isLoading: model.creating, onPress: Message.ClickedNew() }).children(
            Icon(h, { name: 'plus', size: 'xs' }),
            'New dashboard',
          ),
        ),
      h.div
        .attr('id', 'dashboard')
        .class('min-h-0 flex-1 overflow-y-auto p-4')
        .children(
          model.notice !== null && h.p.class('mb-3 text-sm text-destructive').attr('role', 'alert').children(model.notice),
          Editor(h, {
            key: h.props.document.id,
            props: {
              document: h.props.document,
              draft: h.props.draft,
              features: [],
              startEditing: h.props.startEditing,
              blocks: model.blocks,
              content: h.props.content,
            },
            onEmit: event => (event._tag === 'Saved' ? Message.SavedDashboard({ document: event.document }) : undefined),
          }),
        ),
    ),
}).pipe(Component.provide(CreateDashboard.layer))

// PAGE

/** The content of the blocks a layout shows, as far as it comes within
 *  `FIRST_CONTENT`, by the editor's content key. */
const firstContent = (layout: DashboardLayout, blocks: ReadonlyArray<BlockDescription>, memberId: string) => {
  const known = withDescribed(registry, blocks, renderBlock)
  const wanted = new Map<string, { type: string; config: DescribedConfig }>()
  for (const item of layout.items) {
    const block = known.find(item.type)
    const decoded = block?.described === true ? block.decode(item) : undefined
    if (decoded?._tag === 'Decoded') {
      const config = decoded.config as DescribedConfig
      wanted.set(contentKey(item.type, config), { type: item.type, config })
    }
  }
  return Effect.forEach(
    [...wanted],
    ([key, { config, type }]) =>
      // Not shared: a one-off read of a shared stream may see an older value.
      Stream.runHead(blockContent(type, config, memberId, { shared: false })).pipe(
        Effect.timeoutOption(FIRST_CONTENT),
        Effect.map(found => Option.map(Option.flatten(found), content => [key, content] as const)),
      ),
    { concurrency: 'unbounded' },
  ).pipe(Effect.map(found => Object.fromEntries(found.flatMap(Option.toArray))))
}

const loadProps = (request: PageRequest) =>
  Effect.gen(function* () {
    const user = yield* requireUser(request)
    const shell = yield* loadShell(request)
    const store = yield* DashboardStore
    const dashboards = yield* Effect.orDie(store.list)
    const id = request.params['id']
    if (id === undefined) {
      const first = dashboards[0]
      return yield* first === undefined
        ? new PageNotFound()
        : new PageRedirect({ location: `${PATH}/${encodeURIComponent(first.id)}` })
    }
    const document = yield* store.load(id).pipe(
      Effect.catchTag('DashboardNotFound', () => new PageNotFound()),
      Effect.catchTag('StoreUnavailable', error => Effect.die(error)),
    )
    const draft = yield* Effect.flatMap(MemberDrafts, drafts => drafts.of(user, id))
    const blocks = (yield* DashboardBlocks.current({ memberId: shell.me.id })).map(each => each.value)
    const shown = Option.match(draft, { onNone: () => document.layout, onSome: each => each.layout })
    const content = yield* firstContent(shown, blocks, shell.me.id)
    return {
      shell,
      dashboards,
      document,
      draft: Option.getOrNull(draft),
      startEditing: request.url.searchParams.get('edit') === '1',
      blocks,
      content,
    } satisfies Props
  })

/** What the page needs: the session gives PageContext and LoadUrl, the server the rest. */
type Services = Contributions | Workspace | DashboardStore | MemberDrafts | PageContext | LoadUrl

export const page = hyperPage<Props, Services>({ name: 'dashboards', component: DashboardsPage, props: loadProps })
