import { Effect, Option, Schema } from "effect"
import { Query } from "effect/ui"
import { DashboardNotFound, DashboardStore, StoreUnavailable } from "./DashboardStore"
import { CachedDraft, DashboardDocument, DashboardSummary } from "./Layout"

/** Every query of dashboards. A Command that changes one invalidates it. */
export const DashboardsTag = Query.Tag("dashboards")

export class ListDashboards extends Query.Service<ListDashboards>()("dashboard/ListDashboards", {
  args: {},
  success: Schema.Array(DashboardSummary),
  error: StoreUnavailable,
  staleTime: "5 seconds",
  tags: [DashboardsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* DashboardStore
    return () => store.list
  }))
}

/** A dashboard as saved, and the unsaved draft left on it, if any. */
export const LoadedDashboard = Schema.Struct({
  document: DashboardDocument,
  draft: Schema.NullOr(CachedDraft)
})
export type LoadedDashboard = typeof LoadedDashboard.Type

export class LoadDashboard extends Query.Service<LoadDashboard>()("dashboard/LoadDashboard", {
  args: { id: Schema.String },
  success: LoadedDashboard,
  error: Schema.Union([DashboardNotFound, StoreUnavailable]),
  staleTime: "5 seconds",
  tags: [DashboardsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const store = yield* DashboardStore
    return ({ id }) =>
      Effect.all({ document: store.load(id), draft: Effect.map(store.draft(id), Option.getOrNull) })
  }))
}
