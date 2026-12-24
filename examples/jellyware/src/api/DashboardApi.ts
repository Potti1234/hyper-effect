/**
 * The HTTP API between the browser and the server, defined once and shared:
 * the server implements it (`src/server/Http.ts`) and the browser calls it
 * through a client derived from it (`DashboardStore.layerHttp`). It imports
 * no server code, so it is safe to bundle into the browser.
 *
 * | Endpoint | Answers | Fails with |
 * | --- | --- | --- |
 * | `GET /api/dashboards` | the summaries | 503 |
 * | `GET /api/dashboards/:id` | the dashboard | 404, 503 |
 * | `POST /api/dashboards` | the new dashboard, 201 | 503 |
 * | `PUT /api/dashboards/:id` | the saved dashboard, one revision on | 404, 409, 503 |
 * | `DELETE /api/dashboards/:id` | 204, also when it is gone already | 503 |
 * | `POST /api/demo/reset` | 204, the seed dashboards again | 503 |
 */
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { DashboardDocument, DashboardLayout, DashboardSummary } from "../dashboard/Layout"
import { DashboardNotFound, RevisionConflict, StoreUnavailable } from "../dashboard/StoreErrors"

const DashboardId = { id: Schema.String }

export class DashboardsGroup extends HttpApiGroup.make("dashboards")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Array(DashboardSummary),
      error: StoreUnavailable
    }),
    HttpApiEndpoint.get("load", "/:id", {
      params: DashboardId,
      success: DashboardDocument,
      error: [DashboardNotFound, StoreUnavailable]
    }),
    HttpApiEndpoint.post("create", "/", {
      payload: Schema.Struct({ layout: DashboardLayout }),
      success: DashboardDocument.pipe(HttpApiSchema.status(201)),
      error: StoreUnavailable
    }),
    HttpApiEndpoint.put("save", "/:id", {
      params: DashboardId,
      // The revision the edit started from: a save on top of a newer one is a conflict.
      payload: Schema.Struct({ layout: DashboardLayout, expectedRevision: Schema.Int }),
      success: DashboardDocument,
      error: [DashboardNotFound, RevisionConflict, StoreUnavailable]
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: DashboardId,
      success: HttpApiSchema.NoContent,
      error: StoreUnavailable
    })
  )
  .prefix("/api/dashboards")
{}

/** For the demo only: starts over from the seed dashboards. */
export class DemoGroup extends HttpApiGroup.make("demo")
  .add(
    HttpApiEndpoint.post("reset", "/reset", {
      success: HttpApiSchema.NoContent,
      error: StoreUnavailable
    })
  )
  .prefix("/api/demo")
{}

export class DashboardApi extends HttpApi.make("dashboard-api")
  .add(DashboardsGroup)
  .add(DemoGroup)
  .annotateMerge(OpenApi.annotations({ title: "Dashboard API" }))
{}
