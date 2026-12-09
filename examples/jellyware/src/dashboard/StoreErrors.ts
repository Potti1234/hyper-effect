/**
 * The failures a dashboard store reports, shared by the browser store, the
 * HTTP API and the server, each with the HTTP status the API answers with.
 *
 * - `DashboardNotFound`: the id doesn't exist (any more)
 * - `RevisionConflict`: someone saved since this edit started
 * - `StoreUnavailable`: the storage or the server failed, or holds data that
 *   doesn't decode
 */
import { Schema } from "effect"

export class DashboardNotFound extends Schema.TaggedError<DashboardNotFound>()("DashboardNotFound", {
  id: Schema.String
}, { httpApiStatus: 404 }) {}

export class RevisionConflict extends Schema.TaggedError<RevisionConflict>()("RevisionConflict", {
  id: Schema.String,
  expected: Schema.Int,
  actual: Schema.Int
}, { httpApiStatus: 409 }) {}

export class StoreUnavailable extends Schema.TaggedError<StoreUnavailable>()("StoreUnavailable", {
  reason: Schema.String
}, { httpApiStatus: 503 }) {}
