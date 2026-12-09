/**
 * The block catalog, as maas-ng's: a sidebar of topics, each listing its
 * blocks, next to live previews of the active topic's blocks at their real
 * proportions, smallest first. A domain filter and a search narrow both.
 *
 * Its states are explicit:
 *
 * - The chosen topic or block may be filtered away: the first one left
 *   takes its place (`catalogView`), so something is always selected while
 *   anything matches.
 * - Nothing matches: the sidebar and the previews each say so.
 * - A locked block is listed and previewed, with the reason; it can't be
 *   added, and the Add button says why.
 * - A dashboard that can't take another block disables the trigger, with the
 *   reason as its title.
 *
 * The catalog owns its filters and selection. Its parent owns whether it is
 * open and what adding does: it emits `Added`.
 */
import { Schema } from "effect"
import { Component, UiSchema, type View } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { DialogBehavior } from "../crease/behaviors/dialog"
import { Button } from "../crease/ui/button"
import { Icon } from "../crease/ui/icon"
import { Input } from "../crease/ui/input"
import { type Block, BlockDescription, type CatalogTopic, type DescribedRender, type Registry, withDescribed } from "./Block"
import { BlockFrame } from "./BlockFrame"

export const BlockCatalogProps = Schema.Struct({
  open: Schema.Boolean,
  features: Schema.Array(Schema.String),
  /** Why no block can be added now, such as a full dashboard. Disables the trigger. */
  disabledReason: Schema.NullOr(Schema.String),
  /** Shows "Request a block", which emits `RequestedBlock`. */
  canRequest: Schema.Boolean,
  /** Blocks declared as data, listed after the registry's own (see `withDescribed`). */
  blocks: Schema.optionalKey(Schema.Array(BlockDescription))
})
export type BlockCatalogProps = typeof BlockCatalogProps.Type

export const BlockCatalogModel = Schema.Struct({
  /** A domain id, or "all". */
  domain: Schema.String,
  query: Schema.String,
  /** The topic the previews show; the first visible one when it isn't visible. */
  topic: Schema.NullOr(Schema.String),
  /** The block to add; the active topic's first when it isn't visible. */
  selected: Schema.NullOr(Schema.String),
  expanded: Schema.Array(Schema.String)
})
export type BlockCatalogModel = typeof BlockCatalogModel.Type

export const BlockCatalogMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedDomain: { domain: Schema.String },
  UpdatedQuery: { query: Schema.String },
  ClickedClearQuery: {},
  ToggledTopic: { topic: Schema.String },
  ToggledAllTopics: {},
  /** `reveal` scrolls the block's preview into view: picked from the sidebar. */
  SelectedBlock: { type: Schema.String, reveal: Schema.Boolean },
  ClickedAdd: {},
  ClickedRequest: {}
})

export const BlockCatalogEvents = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Added: { type: Schema.String },
  RequestedBlock: {}
})

const normalized = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()

/** True when `query` is empty or found in any of `texts`, ignoring case and accents. */
export const matchesSearch = (query: string, ...texts: ReadonlyArray<string>): boolean => {
  const wanted = normalized(query.trim())
  return wanted === "" || normalized(texts.join(" ")).includes(wanted)
}

/** Smallest area first, then the narrower, then by name. */
export const bySize = <R>(a: Block<R>, b: Block<R>): number =>
  a.defaultSize.w * a.defaultSize.h - b.defaultSize.w * b.defaultSize.h ||
  a.defaultSize.w - b.defaultSize.w ||
  a.label.localeCompare(b.label)

export interface VisibleTopic<R> {
  readonly topic: CatalogTopic
  readonly blocks: ReadonlyArray<Block<R>>
}

/** The topics the domain and the search leave, each with its matching blocks. A topic whose name matches keeps all of its blocks. */
export const visibleTopics = <R>(registry: Registry<R>, domain: string, query: string): ReadonlyArray<VisibleTopic<R>> =>
  registry.topics
    .filter((topic) => domain === "all" || topic.domain === domain)
    .map((topic) => {
      const topicMatches = query.trim() !== "" && matchesSearch(query, topic.label)
      return {
        topic,
        blocks: registry.blocks
          .filter((block) =>
            block.category === topic.id &&
            (topicMatches || matchesSearch(query, block.label, block.description, block.type, block.keywords))
          )
          .sort(bySize)
      }
    })
    .filter((visible) => visible.blocks.length > 0)

/**
 * What the catalog shows for `model`. A topic or block the filters removed
 * gives way to the first one left.
 */
export const catalogView = <R>(registry: Registry<R>, model: BlockCatalogModel) => {
  const topics = visibleTopics(registry, model.domain, model.query)
  const active = topics.find((visible) => visible.topic.id === model.topic) ?? topics[0]
  const blocks = active?.blocks ?? []
  const selected = blocks.find((block) => block.type === model.selected) ?? blocks[0]
  return { topics, active, blocks, selected }
}

/** With a search, every matching topic opens; without one, only the first. */
const expandedFor = <R>(registry: Registry<R>, domain: string, query: string): ReadonlyArray<string> => {
  const topics = visibleTopics(registry, domain, query).map((visible) => visible.topic.id)
  return query.trim() === "" ? topics.slice(0, 1) : topics
}

const isLocked = <R>(block: Block<R>, features: ReadonlyArray<string>) =>
  block.feature !== undefined && !features.includes(block.feature)

const lockedHint = <R>(block: Block<R>) => `Needs the “${block.feature}” feature.`

const Preview = Html.ref("BlockCatalog.preview", "div")
const silent = () => Component.noop

/**
 * The catalog of `registry`'s blocks. With `describe`, it also lists the
 * blocks its `blocks` prop declares, drawn by `describe`.
 */
export const makeBlockCatalog = <R, RD = never>(base: Registry<R>, describe?: DescribedRender<RD>) => {
  const registryFor = (blocks: ReadonlyArray<BlockDescription> | undefined): Registry<R | RD> =>
    describe === undefined || blocks === undefined ? base : withDescribed(base, blocks, describe)
  return Html.component({
    name: "BlockCatalog",
    props: BlockCatalogProps,
    model: BlockCatalogModel,
    message: BlockCatalogMessage,
    events: BlockCatalogEvents
  }).make({
    init: ({ props }) => ({
      domain: "all",
      query: "",
      topic: null,
      selected: null,
      expanded: expandedFor(registryFor(props.blocks), "all", "")
    }),
    update: ($, message) => {
      const model = $.model
      const registry = registryFor($.props.blocks)
      const filtered = (domain: string, query: string) =>
        $.set({ domain, query, topic: null, selected: null, expanded: expandedFor(registry, domain, query) })
      return BlockCatalogMessage.match(message, {
        RequestedOpen: () => $.emit(BlockCatalogEvents.Opened()),
        RequestedClose: () => $.emit(BlockCatalogEvents.Closed()),
        PickedDomain: ({ domain }) => filtered(domain, model.query),
        UpdatedQuery: ({ query }) => filtered(model.domain, query),
        ClickedClearQuery: () => filtered(model.domain, ""),
        ToggledTopic: ({ topic }) =>
          $.set({
            ...model,
            topic,
            selected: null,
            expanded: model.expanded.includes(topic)
              ? model.expanded.filter((open) => open !== topic)
              : [...model.expanded, topic]
          }),
        ToggledAllTopics: () => {
          const ids = catalogView(registry, model).topics.map((visible) => visible.topic.id)
          const allOpen = ids.length > 0 && ids.every((id) => model.expanded.includes(id))
          return $.set({ ...model, expanded: allOpen ? [] : ids })
        },
        SelectedBlock: ({ type, reveal }) => {
          const block = registry.find(type)
          if (block === undefined) return $.model
          const next = $.set({
            ...model,
            topic: block.category,
            selected: type,
            expanded: model.expanded.includes(block.category) ? model.expanded : [...model.expanded, block.category]
          })
          return reveal ? next.run(HtmlCommand.scrollIntoView(Preview.at(type), silent, { block: "nearest" })) : next
        },
        ClickedAdd: () => {
          const { selected } = catalogView(registry, model)
          return selected === undefined || isLocked(selected, $.props.features) || $.props.disabledReason !== null
            ? $.model
            : $.emit(BlockCatalogEvents.Added({ type: selected.type }))
        },
        ClickedRequest: () => $.emit(BlockCatalogEvents.RequestedBlock())
      })
    },
    view: (h, model): View.Content<typeof BlockCatalogMessage.Type, R | RD> => {
      const registry = registryFor(h.props.blocks)
      const { features, disabledReason, canRequest } = h.props
      const view = catalogView(registry, model)
      const allOpen = view.topics.length > 0 && view.topics.every((visible) => model.expanded.includes(visible.topic.id))
      const selected = view.selected
      const addHint = selected === undefined
        ? "Choose a block first."
        : isLocked(selected, features)
        ? lockedHint(selected)
        : disabledReason

      const lock = (block: Block<R | RD>, className = "") =>
        h.span
          .class(`inline-flex shrink-0 text-muted-foreground ${className}`)
          .attrs({ role: "img", "aria-label": lockedHint(block), title: lockedHint(block) })
          .children(Icon(h, { name: "lock-keyhole", size: "sm" }))

      const domainFilter = registry.domains.length >= 2 &&
        h.div.class("flex flex-wrap gap-1.5 pt-2").attrs({ role: "group", "aria-label": "Areas" }).children(
          [{ id: "all", label: "All" }, ...registry.domains].map((domain) =>
            h.button
              .key(domain.id)
              .class(
                model.domain === domain.id
                  ? "h-9 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  : "h-9 rounded-full px-4 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              )
              .attrs({ type: "button", "aria-pressed": model.domain === domain.id ? "true" : "false" })
              .on("click", BlockCatalogMessage.PickedDomain({ domain: domain.id }))
              .children(domain.label)
          )
        )

      const search = h.div.class("relative").children(
        h.span.class("pointer-events-none absolute start-3 top-1/2 flex -translate-y-1/2 text-muted-foreground").children(
          Icon(h, { name: "search", size: "sm" })
        ),
        Input(h, {
          id: "block-catalog-search",
          element: h.input.attrs({ "aria-label": "Search blocks", placeholder: "Search blocks…" }),
          className: "ps-9 pe-9",
          props: { value: model.query },
          onUpdate: ({ value }) => BlockCatalogMessage.UpdatedQuery({ query: value })
        }),
        model.query !== "" &&
          h.div.class("absolute end-1 top-1/2 -translate-y-1/2").children(
            Button(h, {
              variant: "ghost",
              size: "icon-xs",
              element: h.button.attr("aria-label", "Clear search"),
              onPress: BlockCatalogMessage.ClickedClearQuery()
            }).children(Icon(h, { name: "x", size: "xs" }))
          )
      )

      const topicRow = ({ topic, blocks }: VisibleTopic<R | RD>) => {
        const active = topic.id === view.active?.topic.id
        const open = model.expanded.includes(topic.id)
        return h.div.key(topic.id).class("flex flex-col gap-1").children(
          h.button
            .class(
              active
                ? "flex w-full items-center gap-3 rounded-xl bg-background px-3 py-2.5 text-start text-sm shadow-sm ring-1 ring-foreground/10 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                : "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            )
            .attrs({
              type: "button",
              "aria-expanded": open ? "true" : "false",
              "aria-current": active ? "true" : undefined
            })
            .on("click", BlockCatalogMessage.ToggledTopic({ topic: topic.id }))
            .children(
              h.span
                .class(
                  active
                    ? "flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
                    : "flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted"
                )
                .children(Icon(h, { name: topic.icon, size: "sm" })),
              h.span.class("min-w-0 flex-1 font-medium").children(topic.label),
              h.span.class("shrink-0 text-xs text-muted-foreground tabular-nums").children(String(blocks.length)),
              h.span.class(open ? "flex shrink-0 transition-transform" : "flex shrink-0 -rotate-90 transition-transform").children(
                Icon(h, { name: "chevron-down", size: "sm" })
              )
            ),
          open &&
            h.div
              .class("ms-4 flex flex-col gap-1 border-s ps-3")
              .attrs({ role: "group", "aria-label": `${topic.label} blocks` })
              .children(
                blocks.map((block) =>
                  h.button
                    .key(block.type)
                    .class(
                      block.type === selected?.type
                        ? "flex w-full items-center gap-2 rounded-lg bg-primary/10 px-3 py-2 text-start text-sm text-primary outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                        : "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                    )
                    .attrs({ type: "button", "aria-pressed": block.type === selected?.type ? "true" : "false" })
                    .on("click", BlockCatalogMessage.SelectedBlock({ type: block.type, reveal: true }))
                    .children(
                      h.span.class("min-w-0 flex-1").children(block.label),
                      isLocked(block, features) && lock(block)
                    )
                )
              )
        )
      }

      const sidebar = h.div.class("flex min-h-0 flex-col border-e bg-muted/20").children(
        h.div.class("p-4 pb-2").children(search),
        h.nav.class("flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-4 pt-2 pb-4").attr("aria-label", "Topics").children(
          h.div.class("flex items-center justify-between gap-2 ps-2 pb-1").children(
            h.p.class("text-xs font-medium tracking-wide text-muted-foreground uppercase").attr("aria-live", "polite").children(
              view.topics.length === 1 ? "1 topic" : `${view.topics.length} topics`
            ),
            Button(h, {
              variant: "ghost",
              size: "sm",
              disabled: view.topics.length === 0,
              onPress: BlockCatalogMessage.ToggledAllTopics()
            }).children(allOpen ? "Collapse all" : "Expand all")
          ),
          view.topics.map(topicRow),
          view.topics.length === 0 &&
            h.div.class("flex flex-col items-center px-4 py-10 text-center text-muted-foreground").children(
              h.span.class("mb-3 flex").children(Icon(h, { name: "search", size: "lg" })),
              h.p.class("text-sm font-medium text-foreground").children("No topics found"),
              h.p.class("mt-1 text-xs text-pretty").children("Change the search or pick another area.")
            )
        )
      )

      const previewCard = (block: Block<R | RD>) => {
        const { w, h: rows } = block.defaultSize
        const span = Math.min(w, 4)
        const chosen = block.type === selected?.type
        const locked = isLocked(block, features)
        const item = registry.createItem(block, `preview-${block.type}`, { x: 0, y: 0 })
        // The preview shows the block itself, even a locked one, so a user sees what the feature brings.
        const state = registry.resolve(item, new Set([...features, ...(block.feature === undefined ? [] : [block.feature])]))
        return h.div
          .key(block.type)
          .ref(Preview.at(block.type))
          .class(
            chosen
              ? "relative flex flex-col rounded-xl bg-background p-2 shadow-sm ring-1 ring-primary/40"
              : "relative flex flex-col rounded-xl p-2 ring-1 ring-transparent transition-shadow hover:ring-foreground/10"
          )
          .style({ gridColumn: `span ${span} / span ${span}` })
          .children(
            h.div
              .class("pointer-events-none w-full")
              .attrs({ "aria-hidden": "true", inert: "" })
              .style({ aspectRatio: `${w} / ${rows}` })
              .children(
                BlockFrame<typeof BlockCatalogMessage.Type, R | RD, never>(h, {
                  item,
                  state,
                  frame: { handle: (builder) => builder, editing: false, active: false },
                  menu: undefined,
                  content: block.preview
                })
              ),
            h.div.class("flex items-center gap-2 px-1 pt-2").children(
              h.span.class("min-w-0 flex-1 truncate text-sm font-medium").children(block.label),
              locked && lock(block, "relative z-10"),
              h.span.class("shrink-0 text-xs text-muted-foreground tabular-nums").children(`${w} × ${rows}`)
            ),
            // The whole card is the button. It lies over the preview, so the block inside can't be used.
            h.button
              .class("absolute inset-0 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50")
              .attrs({ type: "button", "aria-pressed": chosen ? "true" : "false", "aria-describedby": `catalog-${block.type}-description` })
              .on("click", BlockCatalogMessage.SelectedBlock({ type: block.type, reveal: false }))
              .children(
                h.span.class("sr-only").children(`Choose ${block.label}`),
                h.span.id(`catalog-${block.type}-description`).class("sr-only").children(
                  locked ? `${block.description} ${lockedHint(block)}` : block.description
                )
              )
          )
      }

      const previews = h.div.class("min-h-0 overflow-y-auto bg-muted/30").children(
        view.active === undefined
          ? h.div.class("flex min-h-full flex-col items-center justify-center p-8 text-center text-muted-foreground").children(
            h.span.class("mb-4 flex").children(Icon(h, { name: "search", size: "lg" })),
            h.p.class("text-lg font-medium text-balance text-foreground").children("No matching blocks"),
            h.p.class("mt-1 max-w-sm text-sm text-pretty").children("Change the search or the area to see blocks.")
          )
          : h.div.class("p-6 lg:p-8").children(
            h.div.class("flex items-baseline justify-between gap-4 pb-4").children(
              h.h3.class("text-lg font-medium text-balance").children(view.active.topic.label),
              h.p.class("shrink-0 text-sm text-muted-foreground").children(
                view.blocks.length === 1 ? "1 block" : `${view.blocks.length} blocks`
              )
            ),
            h.div.class("grid grid-cols-4 items-start gap-4").children(view.blocks.map(previewCard)),
            selected !== undefined &&
              h.p.class("pt-4 text-sm text-pretty text-muted-foreground").children(
                h.span.class("font-medium text-foreground").children(`${selected.label}: `),
                selected.description
              )
          )
      )

      const footer = h.div.class("flex flex-wrap items-center justify-between gap-3 border-t px-6 py-4").children(
        canRequest
          ? Button(h, { variant: "outline", onPress: BlockCatalogMessage.ClickedRequest() }).children("Request a block")
          : h.span(),
        h.div.class("flex items-center gap-3").children(
          addHint !== null && h.p.class("text-sm text-muted-foreground").attr("id", "catalog-add-hint").children(addHint),
          Button(h, {
            disabled: addHint !== null,
            element: h.button.attr("aria-describedby", addHint === null ? undefined : "catalog-add-hint"),
            onPress: BlockCatalogMessage.ClickedAdd()
          }).children(Icon(h, { name: "plus", size: "sm" }), "Add block")
        )
      )

      return DialogBehavior(h, {
        key: "block-catalog",
        props: { open: h.props.open },
        onEmit: { Opened: () => BlockCatalogMessage.RequestedOpen(), Closed: () => BlockCatalogMessage.RequestedClose() },
        view: (dialog): View.Content<typeof BlockCatalogMessage.Type, R | RD> =>
          h.div.children(
            dialog.trigger(
              Button(h, {
                variant: "outline",
                size: "sm",
                disabled: disabledReason !== null,
                element: h.button.attrs({ title: disabledReason ?? undefined })
              }).children(Icon(h, { name: "plus", size: "xs" }), "Add block")
            ),
            dialog.portal(h.div.attr("data-slot", "dialog"))?.children(
              dialog.backdrop(
                h.div.class(
                  "fixed inset-0 bg-black/50 transition-opacity duration-200 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none"
                )
              ),
              dialog.viewport(h.div.class("fixed inset-0 grid place-items-center p-4")).children(
                dialog
                  .popup(
                    h.div.class(
                      "relative grid h-[min(88vh,56rem)] w-[min(94vw,90rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden rounded-xl border bg-background text-start text-foreground shadow-lg outline-none transition-[opacity,scale] duration-200 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none"
                    )
                  )
                  .children(
                    h.div.class("grid gap-1.5 border-b px-6 pt-6 pe-16 pb-4").children(
                      dialog.title(h.h2.class("text-xl font-semibold text-balance")).children("Add a block"),
                      dialog.description(h.p.class("text-sm text-pretty text-muted-foreground")).children(
                        "Pick a topic and check how its blocks look before you add one to the dashboard."
                      ),
                      domainFilter
                    ),
                    h.div.class("grid min-h-0 md:grid-cols-[19rem_minmax(0,1fr)]").children(sidebar, previews),
                    footer,
                    dialog
                      .close(
                        h.button
                          .class(
                            "absolute end-4 top-4 flex size-9 items-center justify-center rounded-md opacity-70 outline-none hover:bg-muted hover:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50"
                          )
                          .attrs({ type: "button", "aria-label": "Close" })
                      )
                      .children(Icon(h, { name: "x", size: "sm" }))
                  )
              )
            )
          )
      })
    }
  })
}
