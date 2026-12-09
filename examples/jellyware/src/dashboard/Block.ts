/**
 * Block definitions and the registry that turns a stored `BlockItem` into
 * something to draw.
 *
 * A block declares its configuration as a Schema. The registry decodes each
 * item's stored configuration with it, and `resolve` says what came out as
 * one of five states, so the frame can show each case instead of failing or
 * silently dropping the block:
 *
 * - `Ready`: known, unlocked, and its configuration decodes
 * - `UnknownType`: this build has no block of that type (removed, or newer)
 * - `Locked`: the block needs a feature the user doesn't have
 * - `Outdated`: the configuration has a version no migration leads from
 * - `InvalidConfig`: the configuration doesn't decode
 *
 * The item is kept in every case, with its place on the grid.
 *
 * Blocks come two ways. `defineBlock` declares one in code, with its own
 * render function. A `BlockDescription` declares one as data, from a server,
 * a plugin or an extension: the app draws every described block with one
 * renderer (`DescribedRender`), from content it streams in for each
 * (`contentOf`, see `DashboardEditor`). `withDescribed` adds described blocks
 * to a registry while the app runs.
 */
import { Exit, Schema } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { hasIcon, type IconName } from "../crease/behaviors/icon"
import { Size as SizeSchema, type Size, type SizeLimits, SizeLimits as SizeLimitsSchema, unlimited } from "../grid/Geometry"
import type { BlockItem } from "./Layout"

/** A setting shown in the block's menu as a group of choices. */
export interface BlockOption<Config> {
  readonly id: string
  readonly label: string
  readonly choices: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly get: (config: Config) => string
  readonly set: (config: Config, value: string) => Config
}

export interface BlockRenderContext<Config> {
  /** The item's id: key a block's own component with it. */
  readonly id: string
  readonly config: Config
  readonly size: Size
  readonly editing: boolean
  /**
   * The latest content the app gave a described block; undefined until the
   * first arrives. Blocks defined in code get none.
   */
  readonly content?: Schema.Json | undefined
}

export interface BlockSpec<Config, R> {
  readonly type: string
  readonly label: string
  readonly description: string
  /** The catalog topic the block is listed under: a `CatalogTopic` id, or a label of its own. */
  readonly category: string
  readonly icon: IconName
  /** More words the catalog search finds the block by. Its type always counts. */
  readonly keywords?: string
  readonly config: Schema.Codec<Config, any>
  readonly defaultConfig: NoInfer<Config>
  /** The current version of the configuration format. 1 when left out. */
  readonly version?: number
  /** Turns a configuration of an older version into one of the next version. */
  readonly migrations?: Readonly<Record<number, (config: Schema.Json) => Schema.Json>>
  readonly defaultSize: Size
  readonly limits?: SizeLimits
  /** The feature a user needs to see the block's content. */
  readonly feature?: string
  readonly options?: ReadonlyArray<BlockOption<NoInfer<Config>>>
  readonly render: <M>(h: Html.H<M>, context: BlockRenderContext<NoInfer<Config>>) => View.Input<M, R>
}

/** A block definition with its configuration type hidden, as the registry holds it. */
export interface Block<R = never> {
  readonly type: string
  readonly label: string
  readonly description: string
  readonly category: string
  readonly icon: IconName
  readonly keywords: string
  readonly version: number
  readonly defaultSize: Size
  readonly limits: SizeLimits
  readonly feature: string | undefined
  readonly defaultConfig: Schema.Json
  readonly options: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly choices: ReadonlyArray<{ readonly value: string; readonly label: string }>
  }>
  /** Decodes a stored configuration, migrating it first when it is older. */
  readonly decode: (item: Pick<BlockItem, "config" | "configVersion">) => ConfigResult
  /** The option's current choice for a decoded configuration. */
  readonly optionValue: (config: unknown, option: string) => string | undefined
  /** The stored configuration after choosing `value` for `option`. */
  readonly withOption: (config: unknown, option: string, value: string) => Schema.Json
  readonly render: <M>(h: Html.H<M>, context: BlockRenderContext<unknown>) => View.Input<M, R>
  /** Declared as data (`BlockDescription`): its content comes from the app's `contentOf`. */
  readonly described: boolean
  /** For a described block, the content the catalog previews it with. */
  readonly preview: Schema.Json | undefined
}

export type ConfigResult =
  | { readonly _tag: "Decoded"; readonly config: unknown; readonly migrated: boolean }
  | { readonly _tag: "Outdated"; readonly version: number }
  | { readonly _tag: "Invalid"; readonly message: string }

export const defineBlock = <Config, R = never>(spec: BlockSpec<Config, R>): Block<R> => {
  const version = spec.version ?? 1
  const decode = Schema.decodeUnknownExit(spec.config)
  const encode = Schema.encodeSync(spec.config) as (config: Config) => Schema.Json
  const options = spec.options ?? []
  const option = (id: string) => options.find((candidate) => candidate.id === id)
  return {
    type: spec.type,
    label: spec.label,
    description: spec.description,
    category: spec.category,
    icon: spec.icon,
    keywords: spec.keywords ?? "",
    version,
    defaultSize: spec.defaultSize,
    limits: spec.limits ?? unlimited,
    feature: spec.feature,
    defaultConfig: encode(spec.defaultConfig),
    options: options.map(({ id, label, choices }) => ({ id, label, choices })),
    decode: ({ config, configVersion }) => {
      if (configVersion > version) return { _tag: "Outdated", version: configVersion }
      let raw = config
      for (let from = configVersion; from < version; from++) {
        const migrate = spec.migrations?.[from]
        if (migrate === undefined) return { _tag: "Outdated", version: configVersion }
        raw = migrate(raw)
      }
      const exit = decode(raw)
      return Exit.isSuccess(exit)
        ? { _tag: "Decoded", config: exit.value, migrated: configVersion !== version }
        : { _tag: "Invalid", message: exit.cause.toString() }
    },
    optionValue: (config, id) => option(id)?.get(config as Config),
    withOption: (config, id, value) => {
      const found = option(id)
      return encode(found === undefined ? config as Config : found.set(config as Config, value))
    },
    render: (h, context) => spec.render(h, { ...context, config: context.config as Config }),
    described: false,
    preview: undefined
  }
}

// DESCRIBED BLOCKS

/** A setting of a described block: one choice of several, stored as a string. */
export const DescribedOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  choices: Schema.Array(Schema.Struct({ value: Schema.String, label: Schema.String })),
  /** The choice a new block starts with. */
  default: Schema.String
})
export type DescribedOption = typeof DescribedOption.Type

/**
 * A block declared as data. Its configuration is one string per option:
 *
 * - a configuration of an older `version` keeps its choices and takes the
 *   defaults of options it lacks
 * - one of a newer version is `Outdated`
 * - a choice that no longer exists makes it `InvalidConfig`, and the user
 *   resets it from the block's menu
 */
export const BlockDescription = Schema.Struct({
  type: Schema.String,
  label: Schema.String,
  description: Schema.String,
  category: Schema.String,
  /** A CreaseUI icon name. An unknown one shows as a generic block icon. */
  icon: Schema.String,
  keywords: Schema.String,
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  defaultSize: SizeSchema,
  limits: Schema.NullOr(SizeLimitsSchema),
  feature: Schema.NullOr(Schema.String),
  options: Schema.Array(DescribedOption),
  /** Content the catalog previews the block with. */
  preview: Schema.Json
})
export type BlockDescription = typeof BlockDescription.Type

export type DescribedConfig = Readonly<Record<string, string>>

/** What the app's renderer gets for a described block. */
export interface DescribedRenderContext extends BlockRenderContext<DescribedConfig> {
  readonly type: string
}

/** Draws every described block, from its type, configuration and content. */
export type DescribedRender<R> = <M>(h: Html.H<M>, context: DescribedRenderContext) => View.Input<M, R>

const decodeChoices = Schema.decodeUnknownExit(Schema.Record(Schema.String, Schema.String))

export const describedBlock = <R>(description: BlockDescription, render: DescribedRender<R>): Block<R> => {
  const known = (option: DescribedOption, value: string) => option.choices.some((choice) => choice.value === value)
  return {
    type: description.type,
    label: description.label,
    description: description.description,
    category: description.category,
    icon: hasIcon(description.icon) ? description.icon : "blocks",
    keywords: description.keywords,
    version: description.version,
    defaultSize: description.defaultSize,
    limits: description.limits ?? unlimited,
    feature: description.feature ?? undefined,
    defaultConfig: Object.fromEntries(description.options.map((option) => [option.id, option.default])),
    options: description.options.map(({ choices, id, label }) => ({ id, label, choices })),
    decode: ({ config, configVersion }) => {
      if (configVersion > description.version) return { _tag: "Outdated", version: configVersion }
      const exit = decodeChoices(config)
      if (Exit.isFailure(exit)) return { _tag: "Invalid", message: exit.cause.toString() }
      const decoded: Record<string, string> = {}
      for (const option of description.options) {
        const value = exit.value[option.id]
        if (value !== undefined && !known(option, value)) {
          return { _tag: "Invalid", message: `“${value}” is no longer a choice for ${option.label}.` }
        }
        decoded[option.id] = value ?? option.default
      }
      return { _tag: "Decoded", config: decoded, migrated: configVersion !== description.version }
    },
    optionValue: (config, id) => (config as DescribedConfig)[id],
    withOption: (config, id, value) => {
      const option = description.options.find((candidate) => candidate.id === id)
      const current = { ...(config as DescribedConfig) }
      return option === undefined || !known(option, value) ? current : { ...current, [id]: value }
    },
    render: (h, context) => render(h, { ...context, type: description.type, config: context.config as DescribedConfig }),
    described: true,
    preview: description.preview
  }
}

/** The key of a described block's content: its type and configuration. Equal blocks share their content. */
export const contentKey = (type: string, config: unknown): string => {
  const entries = typeof config === "object" && config !== null
    ? Object.entries(config).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    : []
  return JSON.stringify([type, entries])
}

const extended = new WeakMap<Registry<any>, WeakMap<ReadonlyArray<BlockDescription>, Registry<any>>>()

/**
 * The registry with `descriptions` added, drawn by `render`. A description
 * whose type a block in code has is left out; of two with one type, the
 * first counts. The result is kept per descriptions array, so passing the
 * same array again costs nothing.
 */
export const withDescribed = <R, RD>(
  registry: Registry<R>,
  descriptions: ReadonlyArray<BlockDescription>,
  render: DescribedRender<RD>
): Registry<R | RD> => {
  if (descriptions.length === 0) return registry
  const byDescriptions = extended.get(registry) ?? new WeakMap<ReadonlyArray<BlockDescription>, Registry<any>>()
  extended.set(registry, byDescriptions)
  const cached = byDescriptions.get(descriptions)
  if (cached !== undefined) return cached
  const taken = new Set(registry.blocks.map((block) => block.type))
  const added: Array<Block<RD>> = []
  for (const description of descriptions) {
    if (taken.has(description.type)) continue
    taken.add(description.type)
    added.push(describedBlock(description, render))
  }
  const next = makeRegistry<R | RD>([...registry.blocks, ...added], registry.catalog)
  byDescriptions.set(descriptions, next)
  return next
}

export type BlockState<R> =
  | { readonly _tag: "Ready"; readonly block: Block<R>; readonly config: unknown }
  | { readonly _tag: "UnknownType"; readonly type: string }
  | { readonly _tag: "Locked"; readonly block: Block<R>; readonly feature: string }
  | { readonly _tag: "Outdated"; readonly block: Block<R>; readonly version: number }
  | { readonly _tag: "InvalidConfig"; readonly block: Block<R>; readonly message: string }

/** The limits of a block whose type the registry doesn't know. */
export const unknownBlockLimits: SizeLimits = unlimited

/** A group of blocks in the catalog's sidebar. */
export interface CatalogTopic {
  readonly id: string
  readonly label: string
  readonly icon: IconName
  /** The `CatalogDomain` the topic belongs to, for the catalog's filter. */
  readonly domain?: string
}

/** A filter above the catalog: the topics of one area. */
export interface CatalogDomain {
  readonly id: string
  readonly label: string
}

export interface CatalogOptions {
  /** Topics in the order the sidebar shows them. A block category not listed becomes a topic of its own, after these. */
  readonly topics?: ReadonlyArray<CatalogTopic>
  /** With two or more, the catalog offers them as a filter, after "All". */
  readonly domains?: ReadonlyArray<CatalogDomain>
}

export interface Registry<R = never> {
  readonly blocks: ReadonlyArray<Block<R>>
  /** Every topic that has blocks, declared ones first. */
  readonly topics: ReadonlyArray<CatalogTopic>
  readonly domains: ReadonlyArray<CatalogDomain>
  /** The catalog options the registry was made with. */
  readonly catalog: CatalogOptions
  readonly find: (type: string) => Block<R> | undefined
  readonly limitsOf: (item: Pick<BlockItem, "type">) => SizeLimits
  readonly resolve: (item: BlockItem, features: ReadonlySet<string>) => BlockState<R>
  /** A new item of `block` at `cell`, with the block's defaults. */
  readonly createItem: (block: Pick<Block<unknown>, "type" | "version" | "defaultSize" | "defaultConfig">, id: string, cell: { readonly x: number; readonly y: number }) => BlockItem
}

export const makeRegistry = <R = never>(blocks: ReadonlyArray<Block<R>>, catalog: CatalogOptions = {}): Registry<R> => {
  const byType = new Map<string, Block<R>>()
  for (const block of blocks) {
    if (byType.has(block.type)) throw new Error(`Two blocks share the type "${block.type}"`)
    byType.set(block.type, block)
  }
  const find = (type: string) => byType.get(type)
  const declared = catalog.topics ?? []
  const categories = [...new Set(blocks.map((block) => block.category))]
  const topics = [
    ...declared.filter((topic) => categories.includes(topic.id)),
    ...categories
      .filter((category) => !declared.some((topic) => topic.id === category))
      .map((category) => ({ id: category, label: category, icon: blocks.find((block) => block.category === category)!.icon }))
  ]
  return {
    blocks,
    topics,
    domains: catalog.domains ?? [],
    catalog,
    find,
    limitsOf: (item) => find(item.type)?.limits ?? unknownBlockLimits,
    resolve: (item, features) => {
      const block = find(item.type)
      if (block === undefined) return { _tag: "UnknownType", type: item.type }
      if (block.feature !== undefined && !features.has(block.feature)) {
        return { _tag: "Locked", block, feature: block.feature }
      }
      const result = block.decode(item)
      switch (result._tag) {
        case "Decoded":
          return { _tag: "Ready", block, config: result.config }
        case "Outdated":
          return { _tag: "Outdated", block, version: result.version }
        case "Invalid":
          return { _tag: "InvalidConfig", block, message: result.message }
      }
    },
    createItem: (block, id, cell) => ({
      id,
      x: cell.x,
      y: cell.y,
      w: block.defaultSize.w,
      h: block.defaultSize.h,
      type: block.type,
      configVersion: block.version,
      config: block.defaultConfig
    })
  }
}
