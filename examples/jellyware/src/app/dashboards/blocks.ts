import { Effect, Schema as S, type Scope, Stream } from 'effect'

import { Contributions, dataSlot } from '@hyper-effect/jellyware'

import { BlockDescription, type DescribedConfig, type DescribedOption } from '@/dashboard/Block'
import { ChartKind, ChartSeries } from '../widgets/chart-contract'

/* Dashboard blocks as contributions: the app and its extensions declare
   blocks as data, and the dashboard page draws them. Extension code never
   runs in the page (pages are closed): a block is a description and a
   Stream of `BlockContent`, which the page renders with the app's own
   components, on the server.

   Two data slots carry them, so they cross an extension's process as JSON
   like every other slot:

   - `dashboard.blocks`: one description per block type (label, topic,
     icon, size, options, a preview), for the catalog and the grid
   - `dashboard.block/<type>`: the content of a block of that type, for a
     context `{ memberId, option:<id>: <choice> }`, now and on every change

   A type whose extension is unloaded leaves the catalog; placed blocks of
   it show as unknown blocks and are kept until it returns. */

export const BlockTone = S.Literals(['neutral', 'info', 'success', 'warning', 'danger'])
export type BlockTone = typeof BlockTone.Type

export const BlockListItem = S.Struct({
  label: S.String,
  detail: S.NullOr(S.String),
  /** A path of the app. */
  href: S.NullOr(S.String),
})
export type BlockListItem = typeof BlockListItem.Type

/** What a block shows: one of the shapes the app can draw. */
export const BlockContent = S.Union([
  /** A number with what it counts, and a line under it. */
  S.TaggedStruct('Stat', { value: S.String, label: S.String, detail: S.NullOr(S.String), tone: BlockTone }),
  /** Rows with a label, a detail and a link; `empty` when there are none. */
  S.TaggedStruct('List', { items: S.Array(BlockListItem), empty: S.String }),
  S.TaggedStruct('Table', { columns: S.Array(S.String), rows: S.Array(S.Array(S.String)), empty: S.String }),
  /** The app's chart widget: an island with tooltips, legend and table view. */
  S.TaggedStruct('Chart', {
    kind: ChartKind,
    label: S.String,
    x: S.Array(S.String),
    series: S.Array(ChartSeries),
    stacked: S.Boolean,
    unit: S.String,
  }),
  S.TaggedStruct('Text', { text: S.String }),
  /** What went wrong, in a line for the member. */
  S.TaggedStruct('Failed', { message: S.String }),
])
export type BlockContent = typeof BlockContent.Type

const contentJson = S.toCodecJson(BlockContent)
export const encodeContent = S.encodeSync(contentJson) as (content: BlockContent) => S.Json
export const decodeContent = S.decodeUnknownOption(contentJson)

/** The slot of the descriptions. */
export const DashboardBlocks = dataSlot('dashboard.blocks', BlockDescription)

/** The slot of a type's content. */
export const contentSlot = (type: string) => `dashboard.block/${type}`

const OPTION = 'option:'

/** The slot context of a block's content: the member and the options. */
export const contentContext = (memberId: string, config: DescribedConfig): Record<string, string> => ({
  memberId,
  ...Object.fromEntries(Object.entries(config).map(([id, value]) => [`${OPTION}${id}`, value])),
})

const configOf = (context: Readonly<Record<string, string>>): DescribedConfig =>
  Object.fromEntries(Object.entries(context).flatMap(([key, value]) => (key.startsWith(OPTION) ? [[key.slice(OPTION.length), value]] : [])))

export type DashboardBlock<R> = Readonly<{
  /** Unique across the app: prefix it with the extension's id (`standup.in-review`). */
  type: string
  label: string
  description: string
  /** The catalog topic: blocks with the same topic are listed together. */
  topic: string
  /** A lucide icon name. */
  icon: string
  keywords?: string
  /** In grid cells: a dashboard has 2 to 6 columns of square cells. */
  size: Readonly<{ w: number; h: number }>
  limits?: Readonly<{ minW: number; minH: number; maxW: number; maxH: number }>
  /** Settings in the block's menu; the content gets the choices. */
  options?: ReadonlyArray<DescribedOption>
  /** Raise it when options change: older blocks keep the choices that still exist. */
  version?: number
  /** What the catalog shows before the block is added. */
  preview: BlockContent
  /** The content for the member looking, with the block's choices: emit at
   *  once, then on every change. */
  content: (context: Readonly<{ memberId: string; config: DescribedConfig }>) => Stream.Stream<BlockContent, never, R>
}>

/** Adds a block type to the dashboards' catalog for the life of the scope. */
export const dashboardBlock = <R>(block: DashboardBlock<R>): Effect.Effect<void, never, Contributions | Scope.Scope | R> =>
  Effect.gen(function* () {
    const description: BlockDescription = {
      type: block.type,
      label: block.label,
      description: block.description,
      category: block.topic,
      icon: block.icon,
      keywords: block.keywords ?? '',
      version: block.version ?? 1,
      defaultSize: block.size,
      limits: block.limits ?? null,
      feature: null,
      options: block.options ?? [],
      preview: encodeContent(block.preview),
    }
    yield* DashboardBlocks.add(block.type, () => Stream.make(description))
    const contributions = yield* Contributions
    yield* contributions.data({
      slot: contentSlot(block.type),
      id: block.type,
      content: context =>
        block.content({ memberId: context['memberId'] ?? '', config: configOf(context) }).pipe(Stream.map(encodeContent)),
    })
  })

/** The descriptions of every block type, for a member, as they come and go. */
export const blockDescriptions = (memberId: string): Stream.Stream<ReadonlyArray<BlockDescription>, never, Contributions> =>
  DashboardBlocks.read({ memberId }, { shared: true }).pipe(
    Stream.map(values => values.map(each => each.value)),
    Stream.changesWith((a, b) => a.length === b.length && a.every((each, i) => JSON.stringify(each) === JSON.stringify(b[i]))),
  )

/** The content of a block, as JSON (the dashboard decodes it when it draws). */
export const blockContent = (
  type: string,
  config: DescribedConfig,
  memberId: string,
  read: Readonly<{ shared: boolean }> = { shared: true },
): Stream.Stream<S.Json, never, Contributions> =>
  Stream.unwrap(
    Contributions.use(contributions =>
      Effect.succeed(
        contributions.slotData(contentSlot(type), contentContext(memberId, config), read).pipe(
          Stream.map(values => values.find(each => each.id === type)),
          Stream.filter(found => found !== undefined),
          Stream.map(found => found.value),
        ),
      ),
    ),
  )
