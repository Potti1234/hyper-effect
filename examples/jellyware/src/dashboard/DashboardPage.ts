/**
 * The dashboards a user has: pick one, create one, delete one, and edit the
 * picked one with the app's editor.
 *
 * `makeDashboardPage` takes the app's block registry and what a new
 * dashboard starts with. The page reads through `ListDashboards` and
 * `LoadDashboard`, and requires a `DashboardStore` from the app.
 */
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Button } from "../crease/ui/button"
import { Dialog } from "../crease/ui/dialog"
import { Empty } from "../crease/ui/empty"
import { Icon } from "../crease/ui/icon"
import { Select } from "../crease/ui/select"
import { Skeleton } from "../crease/ui/skeleton"
import type { Registry } from "./Block"
import { makeDashboardEditor, type DashboardEditorOptions } from "./DashboardEditor"
import { DashboardStore } from "./DashboardStore"
import { DashboardLayout } from "./Layout"
import { DashboardsTag, ListDashboards, LoadDashboard } from "./Queries"

export const DashboardPageMessage = UiSchema.TaggedEnum({
  ListedDashboards: { ids: Schema.Array(Schema.String) },
  PickedDashboard: { id: Schema.String },
  ClickedNew: {},
  SucceededCreateDashboard: { id: Schema.String },
  FailedCreateDashboard: { reason: Schema.String },
  OpenedDelete: {},
  ClosedDelete: {},
  ConfirmedDelete: {},
  SucceededDeleteDashboard: {},
  FailedDeleteDashboard: { reason: Schema.String },
  SavedDashboard: {},
  RequestedBlock: {}
})
export type DashboardPageMessage = typeof DashboardPageMessage.Type

export const DashboardPageEvents = UiSchema.TaggedEnum({
  /** "Request a block" in the catalog, with `canRequestBlock`. */
  RequestedBlock: {}
})

export class CreateDashboard extends Command.Service<CreateDashboard>()("dashboard/CreateDashboard", {
  args: { layout: DashboardLayout },
  success: DashboardPageMessage,
  invalidates: () => [DashboardsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* DashboardStore
    return ({ layout }) =>
      store.create(layout).pipe(Effect.match({
        onSuccess: ({ id }) => DashboardPageMessage.SucceededCreateDashboard({ id }),
        onFailure: ({ reason }) => DashboardPageMessage.FailedCreateDashboard({ reason })
      }))
  }))
}

export class DeleteDashboard extends Command.Service<DeleteDashboard>()("dashboard/DeleteDashboard", {
  args: { id: Schema.String },
  success: DashboardPageMessage,
  invalidates: () => [DashboardsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* DashboardStore
    return ({ id }) =>
      store.remove(id).pipe(Effect.match({
        onSuccess: () => DashboardPageMessage.SucceededDeleteDashboard(),
        onFailure: ({ reason }) => DashboardPageMessage.FailedDeleteDashboard({ reason })
      }))
  }))
}

export interface DashboardPageOptions extends DashboardEditorOptions {
  /** The layout a new dashboard starts with. */
  readonly newDashboard: DashboardLayout
}

export const makeDashboardPage = <R>(registry: Registry<R>, options: DashboardPageOptions) => {
  const DashboardEditor = makeDashboardEditor(registry, options)

  return Html.component({
    name: "DashboardPage",
    props: Schema.Struct({ features: Schema.Array(Schema.String) }),
    model: Schema.Struct({
      selected: Schema.NullOr(Schema.String),
      /** Open the next dashboard that mounts in edit mode: a new one. */
      editNext: Schema.NullOr(Schema.String),
      deleteOpen: Schema.Boolean,
      notice: Schema.String
    }),
    message: DashboardPageMessage,
    events: DashboardPageEvents,
    queries: {
      list: {
        query: ListDashboards,
        args: () => ({}),
        onChange: (result) =>
          AsyncResult.isSuccess(result)
            ? DashboardPageMessage.ListedDashboards({ ids: result.value.map(({ id }) => id) })
            : undefined
      },
      current: {
        query: LoadDashboard,
        args: ({ model }) => model.selected === null ? undefined : { id: model.selected },
        // Another dashboard's data would show under this one's name.
        dropPrevious: true
      }
    }
  }).make({
    init: () => ({ selected: null, editNext: null, deleteOpen: false, notice: "" }),
    update: {
      ListedDashboards: ($, { ids }) =>
        $.model.selected !== null && ids.includes($.model.selected)
          ? $.model
          : $.evolve({ selected: ids[0] ?? null }),
      PickedDashboard: ($, { id }) => $.evolve({ selected: id, notice: "" }),
      ClickedNew: ($) => $.evolve({ notice: "" }).run(CreateDashboard.make({ layout: options.newDashboard })),
      SucceededCreateDashboard: ($, { id }) => $.evolve({ selected: id, editNext: id }),
      FailedCreateDashboard: ($, { reason }) => $.evolve({ notice: `Couldn't create a dashboard: ${reason}` }),
      OpenedDelete: ($) => $.evolve({ deleteOpen: true }),
      ClosedDelete: ($) => $.evolve({ deleteOpen: false }),
      ConfirmedDelete: ($) =>
        $.model.selected === null
          ? $.model
          : $.evolve({ deleteOpen: false }).run(DeleteDashboard.make({ id: $.model.selected })),
      // The list refetches; `ListedDashboards` then picks the first that is left.
      SucceededDeleteDashboard: ($) => $.evolve({ selected: null, notice: "Dashboard deleted." }),
      FailedDeleteDashboard: ($, { reason }) => $.evolve({ notice: `Couldn't delete the dashboard: ${reason}` }),
      SavedDashboard: ($) => $.evolve({ editNext: null }),
      RequestedBlock: ($) => $.emit(DashboardPageEvents.RequestedBlock())
    },
    view: (h, model) => {
      const list = h.queries.list
      const summaries = AsyncResult.isSuccess(list) ? list.value : []
      const selected = summaries.find((summary) => summary.id === model.selected)

      const header = h.div.class("flex flex-wrap items-center gap-2 border-b pb-3").children(
        Icon(h, { name: "layout-dashboard", size: "sm" }),
        summaries.length > 0 &&
          Select(h, {
            key: "dashboards",
            ariaLabel: "Dashboard",
            size: "sm",
            className: "min-w-48",
            props: {
              value: model.selected,
              items: summaries.map((summary) => ({
                value: summary.id,
                label: summary.access === "viewer" ? `${summary.name} (shared)` : summary.name
              }))
            },
            onEmit: (event) =>
              event._tag === "Picked" && typeof event.value === "string"
                ? DashboardPageMessage.PickedDashboard({ id: event.value })
                : undefined
          }),
        Button(h, {
          variant: "outline",
          size: "sm",
          isLoading: h.isRunning(CreateDashboard),
          onPress: DashboardPageMessage.ClickedNew()
        }).children(Icon(h, { name: "plus", size: "xs" }), "New dashboard"),
        selected?.access === "owner" &&
          Dialog(h, {
            key: "delete",
            title: `Delete “${selected.name}”?`,
            description: "The dashboard and any unsaved changes to it are deleted for everyone it is shared with.",
            trigger: Button(h, {
              variant: "ghost",
              size: "sm",
              isLoading: h.isRunning(DeleteDashboard),
              element: h.button.attr("aria-label", "Delete dashboard")
            }).children(Icon(h, { name: "trash-2", size: "xs" })),
            props: { open: model.deleteOpen },
            onEmit: { Opened: () => DashboardPageMessage.OpenedDelete(), Closed: () => DashboardPageMessage.ClosedDelete() },
            content: h.div.class("flex justify-end gap-2").children(
              Button(h, { variant: "outline", onPress: DashboardPageMessage.ClosedDelete() }).children("Keep it"),
              Button(h, { variant: "destructive", onPress: DashboardPageMessage.ConfirmedDelete() }).children("Delete")
            )
          }),
        model.notice !== "" &&
          h.p.class("ms-auto text-sm text-muted-foreground").attr("role", "status").children(model.notice)
      )

      const loading = h.div.class("grid gap-3").children(
        Skeleton(h, { className: "h-8 w-64" }),
        h.div.class("grid grid-cols-4 gap-2").children(
          [0, 1, 2, 3].map((i) => Skeleton(h, { className: "aspect-square" }).key(String(i)))
        )
      )

      const body = AsyncResult.match(list, {
        onInitial: () => loading,
        onFailure: () =>
          Empty(h, {
            title: "Dashboards are unavailable",
            description: "The dashboard storage couldn't be read. Reload the page to try again."
          }),
        onSuccess: ({ value }) =>
          value.length === 0
            ? Empty(h, {
              media: Icon(h, { name: "layout-dashboard" }),
              mediaVariant: "icon",
              title: "No dashboards yet",
              description: "Create a dashboard and add the blocks you need.",
              footer: Button(h, { onPress: DashboardPageMessage.ClickedNew() }).children("New dashboard")
            })
            : AsyncResult.match(h.queries.current, {
              onInitial: () => loading,
              onFailure: ({ cause }) =>
                Empty(h, {
                  title: "This dashboard can't be opened",
                  description: String(cause).includes("DashboardNotFound")
                    ? "It was deleted. Pick another one."
                    : "The storage failed. Reload the page to try again."
                }),
              onSuccess: ({ value: loaded }) =>
                DashboardEditor(h, {
                  // A different dashboard is a different edit session.
                  key: loaded.document.id,
                  props: {
                    document: loaded.document,
                    draft: loaded.draft,
                    features: h.props.features,
                    startEditing: model.editNext === loaded.document.id
                  },
                  onEmit: {
                    Saved: () => DashboardPageMessage.SavedDashboard(),
                    RequestedBlock: () => DashboardPageMessage.RequestedBlock()
                  },
                  fallback: () =>
                    Empty(h, {
                      title: "This dashboard failed",
                      description: "Something went wrong while showing it. Pick another dashboard or reload."
                    })
                })
            })
      })

      return h.div.class("flex flex-col gap-4").children(header, body)
    }
  }).pipe(
    Component.provide(
      Layer.mergeAll(ListDashboards.layer, LoadDashboard.layer, CreateDashboard.layer, DeleteDashboard.layer)
    )
  )
}
