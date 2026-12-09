/**
 * One dashboard, viewed and edited.
 *
 * `makeDashboardEditor(registry)` makes the component for an app's blocks.
 * The Model holds the saved dashboard, the edit session with its history and
 * gesture, and the state of the last save. Every change to the layout goes
 * through `GridEngine` and `Draft`, which are pure, so `update` decides
 * everything and a Story can test it without a browser.
 *
 * The edge cases are states in the Model, shown in the view:
 *
 * - a stored layout that breaks the grid's rules is repaired on load, and
 *   the repairs are listed
 * - an unsaved draft from an earlier visit is restored, with a warning when
 *   the dashboard was saved since it started
 * - a save that finds a newer revision is a conflict, which the user
 *   resolves by overwriting or by reloading
 * - a layout that can't be saved (no name, too many blocks) says why
 *
 * Blocks declared as data (`BlockDescription`) come through the `blocks`
 * prop, so they can change while the editor is open. Their content comes
 * from `describedBlocks.contentOf`, a Stream per type and configuration that
 * the editor follows while a block of that kind is shown. The `content` prop
 * gives what is known when it starts, so the first render has it.
 */
import { Effect, Layer, Option, Schema, Stream } from "effect"
import { Command, Component, Subscription, UiSchema, type View } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Button } from "../crease/ui/button"
import { DropdownMenu } from "../crease/ui/dropdown-menu"
import { Icon } from "../crease/ui/icon"
import { Input } from "../crease/ui/input"
import { Select } from "../crease/ui/select"
import { Badge } from "../crease/ui/badge"
import type { Rect } from "../grid/Geometry"
import * as GridEngine from "../grid/GridEngine"
import { Grid } from "../grid/GridView"
import { GridGesture } from "../grid/TrackGrid"
import { makeBlockCatalog } from "./AddBlockDialog"
import {
  BlockDescription,
  type BlockState,
  contentKey,
  type DescribedConfig,
  type DescribedRender,
  type Registry,
  withDescribed
} from "./Block"
import { BlockFrame, blockLabel } from "./BlockFrame"
import { DashboardStore } from "./DashboardStore"
import * as Draft from "./Draft"
import {
  CachedDraft,
  canEdit,
  type DashboardDocument,
  DashboardDocument as DashboardDocumentSchema,
  type DashboardLayout,
  type DashboardLimits,
  defaultLimits,
  describeProblem,
  layoutProblems,
  sameLayout
} from "./Layout"
import { DashboardsTag } from "./Queries"

export const DashboardEditorMessage = UiSchema.TaggedEnum({
  ClickedEdit: {},
  ClickedCancel: {},
  RequestedSave: {},
  SucceededSaveDashboard: { document: DashboardDocumentSchema },
  FailedSaveDashboard: { reason: Schema.String },
  ConflictedSaveDashboard: { actual: Schema.Int },
  ClickedOverwrite: {},
  ClickedReload: {},
  LoadedLatestDashboard: { document: DashboardDocumentSchema },
  ClickedDiscardDraft: {},
  ClickedDismissRepairs: {},
  ClickedDismissRestored: {},
  RequestedUndo: {},
  RequestedRedo: {},
  UpdatedName: { name: Schema.String },
  BlurredName: {},
  PickedColumns: { columns: Schema.Int },
  OpenedAddBlock: {},
  ClosedAddBlock: {},
  PickedBlock: { type: Schema.String },
  RequestedBlockFromCatalog: {},
  TrackedGrid: { gesture: GridGesture },
  PressedHandleKey: { id: Schema.String, key: Schema.String, shift: Schema.Boolean },
  OpenedBlockMenu: { id: Schema.String },
  ClosedBlockMenu: {},
  PickedBlockMenu: { id: Schema.String, value: Schema.String },
  GotBlockContent: { key: Schema.String, content: Schema.Json }
})
export type DashboardEditorMessage = typeof DashboardEditorMessage.Type

export const DashboardEditorEvents = UiSchema.TaggedEnum({
  Saved: { document: DashboardDocumentSchema },
  /** "Request a block" in the catalog, with `canRequestBlock`: the app asks the user what they miss. */
  RequestedBlock: {}
})

export class SaveDashboard extends Command.Service<SaveDashboard>()("dashboard/SaveDashboard", {
  args: { id: Schema.String, layout: DashboardDocumentSchema.fields.layout, expectedRevision: Schema.Int },
  success: DashboardEditorMessage,
  invalidates: () => [DashboardsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* DashboardStore
    // A saved draft is gone: it is forgotten in the same run, so no later
    // visit restores it.
    return ({ id, layout, expectedRevision }) =>
      store.save(id, layout, expectedRevision).pipe(
        Effect.tap(() => store.keepDraft(id, Option.none())),
        Effect.match({
          onSuccess: (document) => DashboardEditorMessage.SucceededSaveDashboard({ document }),
          onFailure: (error) => {
            switch (error._tag) {
              case "RevisionConflict":
                return DashboardEditorMessage.ConflictedSaveDashboard({ actual: error.actual })
              case "DashboardNotFound":
                return DashboardEditorMessage.FailedSaveDashboard({ reason: "This dashboard was deleted." })
              case "StoreUnavailable":
                return DashboardEditorMessage.FailedSaveDashboard({ reason: error.reason })
            }
          }
        })
      )
  }))
}

/**
 * Keeps the unsaved draft so a reload or a closed tab loses nothing. Silent.
 * `switch`: only the latest draft matters, so a newer one interrupts an
 * older write.
 */
export class KeepDraft extends Command.Service<KeepDraft>()("dashboard/KeepDraft", {
  args: { id: Schema.String, draft: Schema.NullOr(CachedDraft) },
  mode: "switch"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* DashboardStore
    return ({ id, draft }) => store.keepDraft(id, Option.fromNullOr(draft))
  }))
}

/** Drops the draft, then loads the latest saved dashboard, in that order. */
export class ReloadDashboard extends Command.Service<ReloadDashboard>()("dashboard/ReloadDashboard", {
  args: { id: Schema.String },
  success: DashboardEditorMessage,
  invalidates: () => [DashboardsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* DashboardStore
    return ({ id }) =>
      store.keepDraft(id, Option.none()).pipe(
        Effect.andThen(store.load(id)),
        Effect.match({
          onSuccess: (document) => DashboardEditorMessage.LoadedLatestDashboard({ document }),
          onFailure: (error) =>
            DashboardEditorMessage.FailedSaveDashboard({
              reason: error._tag === "DashboardNotFound" ? "This dashboard was deleted." : error.reason
            })
        })
      )
  }))
}

const Session = UiSchema.TaggedEnum({
  Viewing: {},
  Editing: { editing: Draft.Editing }
})

const SaveState = UiSchema.TaggedEnum({
  Idle: {},
  Saving: {},
  Failed: { reason: Schema.String },
  /** Someone saved revision `actual` since this edit started. */
  Conflicted: { actual: Schema.Int }
})

export const DashboardEditorModel = Schema.Struct({
  committed: DashboardDocumentSchema,
  session: Session,
  save: SaveState,
  /** The revision a restored draft started from, while its notice shows. */
  restoredFrom: Schema.NullOr(Schema.Int),
  repairs: Schema.Array(GridEngine.Repair),
  addOpen: Schema.Boolean,
  menu: Schema.NullOr(Schema.String),
  announcement: Schema.String,
  /** The latest content of described blocks, by `contentKey`. */
  content: Schema.Record(Schema.String, Schema.Json)
})
export type DashboardEditorModel = typeof DashboardEditorModel.Type

export const DashboardEditorProps = Schema.Struct({
  document: DashboardDocumentSchema,
  /** The draft left from an earlier visit. */
  draft: Schema.NullOr(CachedDraft),
  features: Schema.Array(Schema.String),
  startEditing: Schema.Boolean,
  /** Blocks declared as data, drawn with `describedBlocks`. A new array when they change. */
  blocks: Schema.optionalKey(Schema.Array(BlockDescription)),
  /** The content of described blocks known when the editor starts, by `contentKey`. */
  content: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json))
})
export type DashboardEditorProps = typeof DashboardEditorProps.Type

const arrows: Readonly<Record<string, { readonly dx: number; readonly dy: number }>> = {
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 }
}

const describeRect = (label: string, { x, y, w, h }: Rect) =>
  `${label}: column ${x + 1}, row ${y + 1}, ${w} by ${h}.`

const describeRepairs = (repairs: ReadonlyArray<GridEngine.Repair>): string => {
  const count = (tag: GridEngine.Repair["_tag"]) => repairs.filter((repair) => repair._tag === tag).length
  const blocks = (n: number) => `${n} block${n === 1 ? "" : "s"}`
  return [
    count("Clamped") > 0 && `${blocks(count("Clamped"))} resized to fit`,
    count("Displaced") > 0 && `${blocks(count("Displaced"))} moved off an overlap`,
    count("Renamed") > 0 && `${blocks(count("Renamed"))} with a duplicate id kept under a new one`
  ].filter(Boolean).join(", ")
}

/** Blocks declared as data: how they are drawn, and where their content comes from. */
export interface DescribedBlocks<RD, RC> {
  readonly render: DescribedRender<RD>
  /**
   * The content of a block of `type` with `config`, now and whenever it
   * changes. Followed while such a block is shown; blocks of one type and
   * configuration share it.
   */
  readonly contentOf: (block: { readonly type: string; readonly config: DescribedConfig }) => Stream.Stream<Schema.Json, never, RC>
}

export interface DashboardEditorOptions<RD = never, RC = never> {
  readonly limits?: DashboardLimits
  /** Choices for the number of columns. */
  readonly columnChoices?: ReadonlyArray<number>
  /** Offers "Request a block" in the catalog, which emits `RequestedBlock`. */
  readonly canRequestBlock?: boolean
  /** Draws the blocks of the `blocks` prop. Without it, they show as unknown blocks. */
  readonly describedBlocks?: DescribedBlocks<RD, RC>
}

export const makeDashboardEditor = <R, RD = never, RC = never>(
  base: Registry<R>,
  options: DashboardEditorOptions<RD, RC> = {}
) => {
  const limits = options.limits ?? defaultLimits
  const columnChoices = options.columnChoices ??
    Array.from({ length: limits.maxColumns - limits.minColumns + 1 }, (_, i) => limits.minColumns + i)
  const described = options.describedBlocks
  const BlockCatalog = makeBlockCatalog(base, described?.render)
  const registryFor = (blocks: ReadonlyArray<BlockDescription> | undefined): Registry<R | RD> =>
    described === undefined || blocks === undefined ? base : withDescribed(base, blocks, described.render)
  const gridOptions = (columns: number, registry: Registry<R | RD>) => ({ columns, limitsOf: registry.limitsOf })

  /** A stored layout made valid for the grid, and what had to change. */
  const normalized = (layout: DashboardLayout, registry: Registry<R | RD>) => {
    const { items, repairs } = GridEngine.normalize(layout.items, gridOptions(layout.columns, registry))
    return { layout: items === layout.items ? layout : { ...layout, items }, repairs }
  }

  /** The content key of a ready described block. */
  const keyOf = (state: BlockState<R | RD>): string | undefined =>
    state._tag === "Ready" && state.block.described ? contentKey(state.block.type, state.config) : undefined

  const contentOf = (model: DashboardEditorModel, state: BlockState<R | RD>) => {
    const key = keyOf(state)
    return key === undefined ? undefined : model.content[key]
  }

  /**
   * One Subscription per type and configuration of the described blocks
   * shown, locked ones included: content is the app's to withhold.
   */
  const contentSubscriptions = (layout: DashboardLayout, registry: Registry<R | RD>) => {
    if (described === undefined) return []
    const wanted = new Map<string, { readonly type: string; readonly config: DescribedConfig }>()
    for (const item of layout.items) {
      const block = registry.find(item.type)
      if (block === undefined || !block.described) continue
      const result = block.decode(item)
      if (result._tag !== "Decoded") continue
      const config = result.config as DescribedConfig
      wanted.set(contentKey(item.type, config), { type: item.type, config })
    }
    return [...wanted].map(([key, block]) =>
      Subscription.make("dashboard-block-content", key, () =>
        described.contentOf(block).pipe(Stream.map((content) => DashboardEditorMessage.GotBlockContent({ key, content }))))
    )
  }

  const editingOf = (model: DashboardEditorModel): Draft.Editing | null =>
    model.session._tag === "Editing" ? model.session.editing : null

  /** The gesture as the grid draws it: the item stays at its origin rectangle. */
  const gestureFrame = (editing: Draft.Editing | null) => {
    const gesture = editing?.gesture
    const origin = gesture?.origin.find((item) => item.id === gesture.id)
    return gesture == null || origin === undefined
      ? null
      : { id: gesture.id, mode: gesture.mode, origin: { x: origin.x, y: origin.y, w: origin.w, h: origin.h } }
  }

  const shownLayout = (model: DashboardEditorModel): DashboardLayout =>
    editingOf(model)?.draft ?? model.committed.layout

  const nextId = (layout: DashboardLayout, type: string): string => {
    const used = new Set(layout.items.map((item) => item.id))
    let n = 1
    while (used.has(`${type}-${n}`)) n++
    return `${type}-${n}`
  }

  return Html.component({
    name: "DashboardEditor",
    props: DashboardEditorProps,
    model: DashboardEditorModel,
    message: DashboardEditorMessage,
    events: DashboardEditorEvents
  }).make({
    init: ({ props }) => {
      const registry = registryFor(props.blocks)
      const committed = normalized(props.document.layout, registry)
      const document = { ...props.document, layout: committed.layout }
      const editable = canEdit(document.access)
      // A draft equal to the saved layout is no draft: a write that raced a save.
      const draft = editable && props.draft !== null && !sameLayout(props.draft.layout, props.document.layout)
        ? normalized(props.draft.layout, registry).layout
        : null
      return {
        committed: document,
        session: draft !== null
          ? Session.Editing({ editing: Draft.start(draft) })
          : editable && props.startEditing
          ? Session.Editing({ editing: Draft.start(document.layout) })
          : Session.Viewing(),
        save: SaveState.Idle(),
        restoredFrom: draft !== null ? props.draft!.baseRevision : null,
        repairs: committed.repairs,
        addOpen: false,
        menu: null,
        announcement: "",
        content: props.content ?? {}
      }
    },
    update: ($, message) => {
      const model = $.model
      const editing = editingOf(model)
      const features = new Set($.props.features)
      const registry = registryFor($.props.blocks)

      /** The Model with `next` as the edit session, keeping the draft when it changed. */
      const edit = (next: Draft.Editing, patch: Partial<DashboardEditorModel> = {}) => {
        // Most pointer moves land in the same cell: nothing to draw again.
        if (next === editing && Object.keys(patch).length === 0) return $.model
        const updated = $.set({ ...model, ...patch, session: Session.Editing({ editing: next }) })
        // Previews change the draft without keeping it, so an ending gesture keeps it.
        const changed = editing === null || next.draft !== editing.draft || editing.gesture !== null
        return changed && next.gesture === null
          ? updated.run(KeepDraft.make({
            id: model.committed.id,
            draft: sameLayout(next.draft, model.committed.layout)
              ? null
              : { layout: next.draft, baseRevision: model.restoredFrom ?? model.committed.revision }
          }))
          : updated
      }

      const save = (expectedRevision: number) =>
        editing === null || model.save._tag === "Saving" ||
          layoutProblems(editing.draft, limits).length > 0 || editing.gesture !== null
          ? $.model
          : $.set({ ...model, save: SaveState.Saving() }).run(
            SaveDashboard.make({ id: model.committed.id, layout: editing.draft, expectedRevision })
          )

      return DashboardEditorMessage.match(message, {
        ClickedEdit: () =>
          editing !== null || !canEdit(model.committed.access)
            ? $.model
            : $.set({ ...model, session: Session.Editing({ editing: Draft.start(model.committed.layout) }) }),
        ClickedCancel: () =>
          editing === null ? $.model : $.set({
            ...model,
            session: Session.Viewing(),
            save: SaveState.Idle(),
            restoredFrom: null,
            addOpen: false,
            menu: null,
            announcement: "Changes discarded."
          }).run(KeepDraft.make({ id: model.committed.id, draft: null })),
        RequestedSave: () => save(model.committed.revision),
        ClickedOverwrite: () => model.save._tag === "Conflicted" ? save(model.save.actual) : $.model,
        SucceededSaveDashboard: ({ document }) =>
          $.set({
            ...model,
            committed: document,
            session: Session.Viewing(),
            save: SaveState.Idle(),
            restoredFrom: null,
            menu: null,
            announcement: "Dashboard saved."
          })
            .run(KeepDraft.make({ id: document.id, draft: null }))
            .emit(DashboardEditorEvents.Saved({ document })),
        FailedSaveDashboard: ({ reason }) => $.set({ ...model, save: SaveState.Failed({ reason }) }),
        ConflictedSaveDashboard: ({ actual }) => $.set({ ...model, save: SaveState.Conflicted({ actual }) }),
        ClickedReload: () =>
          $.set({ ...model, save: SaveState.Saving() }).run(ReloadDashboard.make({ id: model.committed.id })),
        LoadedLatestDashboard: ({ document }) => {
          const latest = normalized(document.layout, registry)
          return $.set({
            ...model,
            committed: { ...document, layout: latest.layout },
            session: Session.Viewing(),
            save: SaveState.Idle(),
            restoredFrom: null,
            repairs: latest.repairs,
            menu: null,
            announcement: `Loaded revision ${document.revision}.`
          })
        },
        ClickedDiscardDraft: () =>
          $.set({ ...model, session: Session.Viewing(), restoredFrom: null, announcement: "Draft discarded." })
            .run(KeepDraft.make({ id: model.committed.id, draft: null })),
        ClickedDismissRepairs: () => $.set({ ...model, repairs: [] }),
        ClickedDismissRestored: () => $.set({ ...model, restoredFrom: null }),
        RequestedUndo: () =>
          editing === null || !Draft.canUndo(editing)
            ? $.model
            : edit(Draft.undo(editing), { announcement: "Undone." }),
        RequestedRedo: () =>
          editing === null || !Draft.canRedo(editing)
            ? $.model
            : edit(Draft.redo(editing), { announcement: "Redone." }),
        UpdatedName: ({ name }) => editing === null ? $.model : edit(Draft.step(editing, { ...editing.draft, name }, "name")),
        BlurredName: () => editing === null ? $.model : $.set({ ...model, session: Session.Editing({ editing: Draft.settle(editing) }) }),
        PickedColumns: ({ columns }) => {
          if (editing === null || columns === editing.draft.columns) return $.model
          const changed = GridEngine.changeColumns(editing.draft.items, editing.draft.columns, editing.columnCache, gridOptions(columns, registry))
          return edit(Draft.step(editing, { ...editing.draft, columns, items: changed.items }, null, changed.cache), {
            announcement: `${columns} columns.`
          })
        },
        OpenedAddBlock: () => $.set({ ...model, addOpen: true }),
        ClosedAddBlock: () => $.set({ ...model, addOpen: false }),
        RequestedBlockFromCatalog: () => $.set({ ...model, addOpen: false }).emit(DashboardEditorEvents.RequestedBlock()),
        PickedBlock: ({ type }) => {
          const block = registry.find(type)
          if (editing === null || block === undefined) return $.set({ ...model, addOpen: false })
          if (block.feature !== undefined && !features.has(block.feature)) return $.model
          const layout = editing.draft
          if (layout.items.length >= limits.maxItems) {
            return $.set({ ...model, addOpen: false, announcement: `A dashboard holds at most ${limits.maxItems} blocks.` })
          }
          const cell = GridEngine.findFreeCell(layout.items, layout.columns, block.defaultSize)
          const created = registry.createItem(block, nextId(layout, block.type), cell)
          const [placed] = GridEngine.normalize([created], gridOptions(layout.columns, registry)).items
          return edit(Draft.step(editing, { ...layout, items: [...layout.items, placed ?? created] }), {
            addOpen: false,
            announcement: `Added ${block.label}.`
          })
        },
        TrackedGrid: ({ gesture }) => {
          if (editing === null) return $.model
          const active = editing.gesture
          if (gesture._tag !== "Started" && active?.id !== gesture.id) return $.model
          const options = gridOptions(editing.draft.columns, registry)
          const label = (id: string) => {
            const item = editing.draft.items.find((candidate) => candidate.id === id)
            return item === undefined ? id : blockLabel(registry.resolve(item, features))
          }
          return GridGesture.match(gesture, {
            Started: ({ id, mode }) => edit(Draft.beginGesture(editing, id, mode), { menu: null }),
            Moved: ({ id, x, y }) =>
              edit(Draft.previewGesture(editing, (origin, current) => GridEngine.drag(current, origin, id, { x, y }, options))),
            Resized: ({ id, w, h }) =>
              edit(Draft.previewGesture(editing, (origin, current) => GridEngine.resizeTo(current, origin, id, { w, h }, options))),
            Dropped: ({ id }) => {
              const dropped = Draft.dropGesture(editing)
              const item = dropped.draft.items.find((candidate) => candidate.id === id)
              return edit(dropped, { announcement: item === undefined ? "" : describeRect(label(id), item) })
            },
            Cancelled: ({ id }) => edit(Draft.cancelGesture(editing), { announcement: `${label(id)}: change cancelled.` })
          })
        },
        PressedHandleKey: ({ id, key, shift }) => {
          const arrow = arrows[key]
          const item = editing?.draft.items.find((candidate) => candidate.id === id)
          if (editing === null || arrow === undefined || item === undefined || editing.gesture !== null) return $.model
          const options = gridOptions(editing.draft.columns, registry)
          const items = shift
            ? GridEngine.resize(editing.draft.items, id, { w: item.w + arrow.dx, h: item.h + arrow.dy }, options)
            : GridEngine.move(editing.draft.items, id, { x: item.x + arrow.dx, y: item.y + arrow.dy }, options)
          const moved = items.find((candidate) => candidate.id === id) ?? item
          const label = blockLabel(registry.resolve(item, features))
          return items === editing.draft.items
            ? $.set({ ...model, announcement: `${label} can't go further.` })
            : edit(Draft.step(editing, { ...editing.draft, items }, `keys:${id}`), {
              announcement: describeRect(label, moved)
            })
        },
        OpenedBlockMenu: ({ id }) => $.set({ ...model, menu: id }),
        ClosedBlockMenu: () => $.set({ ...model, menu: null }),
        PickedBlockMenu: ({ id, value }) => {
          const item = editing?.draft.items.find((candidate) => candidate.id === id)
          if (editing === null || item === undefined) return $.set({ ...model, menu: null })
          const state = registry.resolve(item, features)
          const closed = { menu: null }
          if (value === "remove") {
            return edit(
              Draft.step(editing, { ...editing.draft, items: editing.draft.items.filter((other) => other.id !== id) }),
              { ...closed, announcement: `Removed ${blockLabel(state)}.` }
            )
          }
          if (value === "reset" && state._tag !== "UnknownType") {
            return edit(
              Draft.step(editing, {
                ...editing.draft,
                items: editing.draft.items.map((other) =>
                  other.id === id ? { ...other, config: state.block.defaultConfig, configVersion: state.block.version } : other
                )
              }),
              closed
            )
          }
          const [, option, choice] = value.split(":")
          if (state._tag !== "Ready" || option === undefined || choice === undefined) return $.set({ ...model, ...closed })
          const config = state.block.withOption(state.config, option, choice)
          return edit(
            Draft.step(editing, {
              ...editing.draft,
              items: editing.draft.items.map((other) =>
                other.id === id ? { ...other, config, configVersion: state.block.version } : other
              )
            }),
            closed
          )
        },
        GotBlockContent: ({ content, key }) => $.set({ ...model, content: { ...model.content, [key]: content } })
      })
    },
    subscriptions: ({ model, props }) => {
      const editing = editingOf(model)
      return [
        ...contentSubscriptions(shownLayout(model), registryFor(props.blocks)),
        editing !== null && editing.gesture === null &&
        HtmlSubscription.shortcuts([
          { key: "z", mod: true, message: DashboardEditorMessage.RequestedUndo() },
          { key: "z", mod: true, shift: true, message: DashboardEditorMessage.RequestedRedo() },
          { key: "y", mod: true, message: DashboardEditorMessage.RequestedRedo() },
          { key: "s", mod: true, whileTyping: true, message: DashboardEditorMessage.RequestedSave() }
        ])
      ]
    },
    view: (h, model) => {
      const editing = editingOf(model)
      const layout = shownLayout(model)
      const features = new Set(h.props.features)
      const registry = registryFor(h.props.blocks)
      const problems = editing === null ? [] : layoutProblems(editing.draft, limits)
      const dirty = editing !== null && !sameLayout(editing.draft, model.committed.layout)
      const saving = model.save._tag === "Saving"

      const blockMenu = (item: DashboardLayout["items"][number]) => {
        const state = registry.resolve(item, features)
        const label = blockLabel(state)
        const optionItems = state._tag === "Ready"
          ? state.block.options.flatMap((option) =>
            option.choices.map((choice) => ({ value: `option:${option.id}:${choice.value}`, label: choice.label }))
          )
          : []
        const repairItems = state._tag === "InvalidConfig" || state._tag === "Outdated"
          ? [{ value: "reset", label: "Reset settings" }]
          : []
        return DropdownMenu(h, {
          key: `menu-${item.id}`,
          label: `${label} settings`,
          trigger: Button(h, {
            variant: "ghost",
            size: "icon-xs",
            element: h.button.attrs({ "aria-label": `Settings for ${label}`, title: "Settings" })
          }).children(Icon(h, { name: "ellipsis", size: "xs" })),
          props: {
            items: [...optionItems, ...repairItems, { value: "remove", label: "Remove block" }],
            open: model.menu === item.id,
            align: "end"
          },
          decorateItem: (menuItem) => {
            // The menu holds radio items, so CreaseUI insets the plain ones too and the labels line up.
            if (menuItem.value === "remove") return { tone: "destructive", separatorBefore: true, group: "Block" }
            if (menuItem.value === "reset") return { group: "Block" }
            const [, optionId = ""] = menuItem.value.split(":")
            const option = state._tag === "Ready" ? state.block.options.find((candidate) => candidate.id === optionId) : undefined
            const selected = state._tag === "Ready" ? state.block.optionValue(state.config, optionId) : undefined
            return {
              kind: "radio",
              group: option?.label ?? "Settings",
              selectedValue: selected === undefined ? null : `option:${optionId}:${selected}`,
              closeOnClick: true
            }
          },
          groupLabel: (group) => group,
          onEmit: (event) =>
            event._tag === "RequestedOpen"
              ? DashboardEditorMessage.OpenedBlockMenu({ id: item.id })
              : event._tag === "RequestedClose"
              ? DashboardEditorMessage.ClosedBlockMenu()
              : event._tag === "Picked"
              ? DashboardEditorMessage.PickedBlockMenu({ id: item.id, value: event.value })
              : undefined
        })
      }

      const toolbar = h.div.class("flex flex-wrap items-center gap-2").children(
        editing === null
          ? h.h1.class("min-w-0 flex-1 truncate text-lg font-semibold").children(layout.name || "Untitled dashboard")
          : h.div.class("min-w-48 flex-1").children(
            Input(h, {
              id: `dashboard-name-${model.committed.id}`,
              element: h.input.attrs({ "aria-label": "Dashboard name", maxlength: String(limits.maxNameLength + 20) })
                .on("blur", DashboardEditorMessage.BlurredName()),
              invalid: problems.some((problem) => problem._tag === "EmptyName" || problem._tag === "NameTooLong"),
              props: { value: layout.name },
              onUpdate: ({ value }) => DashboardEditorMessage.UpdatedName({ name: value })
            })
          ),
        model.committed.access === "viewer" && Badge(h, { variant: "secondary", children: ["Read only"] }),
        dirty && Badge(h, { variant: "outline", children: ["Unsaved changes"] }),
        editing === null
          ? Button(h, {
            variant: "outline",
            size: "sm",
            disabled: !canEdit(model.committed.access),
            onPress: DashboardEditorMessage.ClickedEdit()
          }).children(Icon(h, { name: "pencil", size: "xs" }), "Edit")
          : h.div.class("flex flex-wrap items-center gap-1.5").children(
            Button(h, {
              variant: "ghost",
              size: "icon-sm",
              disabled: !Draft.canUndo(editing),
              element: h.button.attrs({ "aria-label": "Undo", title: "Undo (Ctrl+Z)" }),
              onPress: DashboardEditorMessage.RequestedUndo()
            }).children(Icon(h, { name: "undo", size: "sm" })),
            Button(h, {
              variant: "ghost",
              size: "icon-sm",
              disabled: !Draft.canRedo(editing),
              element: h.button.attrs({ "aria-label": "Redo", title: "Redo (Ctrl+Shift+Z)" }),
              onPress: DashboardEditorMessage.RequestedRedo()
            }).children(Icon(h, { name: "redo", size: "sm" })),
            Select(h, {
              key: "columns",
              ariaLabel: "Columns",
              size: "sm",
              props: {
                value: String(editing.draft.columns),
                items: columnChoices.map((columns) => ({ value: String(columns), label: `${columns} columns` }))
              },
              onEmit: (event) =>
                event._tag === "Picked" && typeof event.value === "string"
                  ? DashboardEditorMessage.PickedColumns({ columns: Number(event.value) })
                  : undefined
            }),
            BlockCatalog(h, {
              key: "block-catalog",
              props: {
                open: model.addOpen,
                features: h.props.features,
                disabledReason: editing.draft.items.length >= limits.maxItems
                  ? `A dashboard holds at most ${limits.maxItems} blocks. Remove one to add another.`
                  : null,
                canRequest: options.canRequestBlock ?? false,
                ...(h.props.blocks === undefined ? {} : { blocks: h.props.blocks })
              },
              onEmit: {
                Opened: () => DashboardEditorMessage.OpenedAddBlock(),
                Closed: () => DashboardEditorMessage.ClosedAddBlock(),
                Added: ({ type }) => DashboardEditorMessage.PickedBlock({ type }),
                RequestedBlock: () => DashboardEditorMessage.RequestedBlockFromCatalog()
              }
            }),
            Button(h, { variant: "ghost", size: "sm", disabled: saving, onPress: DashboardEditorMessage.ClickedCancel() })
              .children("Cancel"),
            Button(h, {
              size: "sm",
              isLoading: saving,
              disabled: problems.length > 0 || editing.gesture !== null,
              element: h.button.attrs({ title: problems.map(describeProblem).join(" ") || "Save (Ctrl+S)" }),
              onPress: DashboardEditorMessage.RequestedSave()
            }).children(Icon(h, { name: "save", size: "xs" }), saving ? "Saving…" : "Save")
          )
      )

      const banner = <C extends View.Children<DashboardEditorMessage>>(
        tone: "info" | "warning" | "error",
        key: string,
        text: string,
        actions: C
      ) =>
        h.div
          .key(key)
          .class(
            "flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm",
            tone === "error" && "border-destructive/40 bg-destructive/5 text-destructive",
            tone === "warning" && "border-amber-500/40 bg-amber-500/10",
            tone === "info" && "bg-muted/50"
          )
          .attr("role", tone === "error" ? "alert" : "status")
          .children(h.p.class("min-w-0 flex-1").children(text), actions)

      const banners = [
        model.restoredFrom !== null && editing !== null &&
        (model.restoredFrom === model.committed.revision
          ? banner("info", "restored", "Your unsaved changes from last time are back.", [
            Button(h, { variant: "ghost", size: "xs", onPress: DashboardEditorMessage.ClickedDismissRestored() }).children("OK"),
            Button(h, { variant: "outline", size: "xs", onPress: DashboardEditorMessage.ClickedDiscardDraft() }).children("Discard them")
          ])
          : banner(
            "warning",
            "restored",
            `Your unsaved changes started from revision ${model.restoredFrom}, but revision ${model.committed.revision} was saved since. Saving replaces it.`,
            [
              Button(h, { variant: "outline", size: "xs", onPress: DashboardEditorMessage.ClickedDiscardDraft() }).children(
                "Discard my changes"
              )
            ]
          )),
        model.repairs.length > 0 &&
        banner(
          "info",
          "repairs",
          `The stored layout broke the grid's rules: ${describeRepairs(model.repairs)}. Save to keep the repaired layout.`,
          [Button(h, { variant: "ghost", size: "xs", onPress: DashboardEditorMessage.ClickedDismissRepairs() }).children("OK")]
        ),
        model.save._tag === "Failed" &&
        banner("error", "save", `Couldn't save: ${model.save.reason}`, [
          Button(h, { variant: "outline", size: "xs", onPress: DashboardEditorMessage.RequestedSave() }).children("Try again")
        ]),
        model.save._tag === "Conflicted" &&
        banner(
          "warning",
          "save",
          `Someone saved this dashboard (revision ${model.save.actual}) while you were editing.`,
          [
            Button(h, { variant: "outline", size: "xs", onPress: DashboardEditorMessage.ClickedReload() }).children(
              "Discard mine, load theirs"
            ),
            Button(h, { variant: "destructive", size: "xs", onPress: DashboardEditorMessage.ClickedOverwrite() }).children(
              "Overwrite with mine"
            )
          ]
        ),
        problems.length > 0 && banner("error", "problems", problems.map(describeProblem).join(" "), [])
      ]

      return h.div.class("flex flex-col gap-3").children(
        toolbar,
        banners,
        Grid(h, {
          label: `${layout.name || "Dashboard"} blocks`,
          columns: layout.columns,
          items: layout.items,
          limitsOf: registry.limitsOf,
          editing: editing !== null,
          gesture: gestureFrame(editing),
          target: editing?.gesture?.target ?? null,
          minRows: 2,
          renderItem: (item, frame) =>
            BlockFrame(h, {
              item,
              state: registry.resolve(item, features),
              content: contentOf(model, registry.resolve(item, features)),
              frame,
              menu: frame.editing ? blockMenu(item) : undefined
            }),
          onGesture: (gesture) => DashboardEditorMessage.TrackedGrid({ gesture }),
          onHandleKey: (item, { key, shift }) =>
            arrows[key] === undefined ? undefined : DashboardEditorMessage.PressedHandleKey({ id: item.id, key, shift }),
          empty: h.p.class("text-sm text-muted-foreground").children(
            editing === null
              ? "This dashboard has no blocks yet. Choose Edit to add some."
              : "No blocks yet. Choose Add block to place the first one."
          )
        }),
        h.p.class("sr-only").attrs({ role: "status", "aria-live": "polite" }).children(model.announcement)
      )
    }
  }).pipe(Component.provide(Layer.mergeAll(SaveDashboard.layer, KeepDraft.layer, ReloadDashboard.layer)))
}

export type DashboardEditorDocument = DashboardDocument
