import { Effect, Layer, Schema as S } from 'effect'
import { Command, Component } from 'effect/ui'

import { Location, Severity, Status } from './domain'
import { IncidentStore } from './store'

/* The Commands both pages issue against the store. Each page maps the
   result into its own Message (`Command.map`) or ignores it
   (`Command.asNoop`): the live state brings the change back anyway. */

/** Reports an incident; succeeds with its id. */
export class ReportIncident extends Command.Service<ReportIncident>()('dispatch/ReportIncident', {
  args: { title: S.String, severity: Severity, location: Location, by: S.String },
  success: S.String,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* IncidentStore
      return ({ by, ...input }) => store.create(input, by).pipe(Effect.map(incident => incident.id))
    }),
  )
}

export class ChangeStatus extends Command.Service<ChangeStatus>()('dispatch/ChangeStatus', {
  args: { id: S.String, status: Status, by: S.String },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* IncidentStore
      return ({ id, status, by }) =>
        store.setStatus(id, status, by).pipe(
          // Someone else may have changed it first; the live state will show it.
          Effect.catchTag('IncidentNotFound', () => Effect.void),
          Effect.as(Component.noop),
        )
    }),
  )
}

export class PostComment extends Command.Service<PostComment>()('dispatch/PostComment', {
  args: { id: S.String, text: S.String, by: S.String },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* IncidentStore
      return ({ id, text, by }) =>
        store.comment(id, text, by).pipe(
          Effect.catchTag('IncidentNotFound', () => Effect.void),
          Effect.as(Component.noop),
        )
    }),
  )
}

export const layer = Layer.mergeAll(ReportIncident.layer, ChangeStatus.layer, PostComment.layer)
