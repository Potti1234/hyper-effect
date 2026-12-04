import { Effect, Layer, Schema as S } from 'effect'
import { Command } from 'effect/ui'

import { Changes, Extensions } from '@hyper-effect/jellyware'

import { Role } from '../domain'
import { Workspace } from '../store'

/* The Commands of the workshop. They use the app's services (Changes,
   Extensions, Workspace), so they are Command.Services: `layer` implements
   them and `main.ts` provides it; the page only issues them and maps the
   answer to its own Message. Every refusal comes back as a line for the
   member, never as a failure. */

/** Whether a change went through, and why not. */
export const Outcome = S.Union([S.TaggedStruct('Done', {}), S.TaggedStruct('Failed', { message: S.String })])
export type Outcome = typeof Outcome.Type

const done: Outcome = { _tag: 'Done' }
const failed = (message: string): Outcome => ({ _tag: 'Failed', message })

/** A started run's id, or why it did not start. */
export const Started = S.Union([S.TaggedStruct('Started', { runId: S.String }), S.TaggedStruct('Refused', { message: S.String })])
export type Started = typeof Started.Type

/** Starts a run: a new conversation, or a follow-up in `thread`. */
export class StartRun extends Command.Service<StartRun>()('jellyware/Workshop.StartRun', {
  args: { prompt: S.String, author: S.String, thread: S.NullOr(S.String) },
  success: Started,
}) {}

export class UndoRun extends Command.Service<UndoRun>()('jellyware/Workshop.UndoRun', {
  args: { runId: S.String },
  success: Outcome,
}) {}

export class Approve extends Command.Service<Approve>()('jellyware/Workshop.Approve', {
  args: { runId: S.String, reviewer: S.String },
  success: Outcome,
}) {}

export class Reject extends Command.Service<Reject>()('jellyware/Workshop.Reject', {
  args: { runId: S.String, reviewer: S.String },
  success: Outcome,
}) {}

export class SetRole extends Command.Service<SetRole>()('jellyware/Workshop.SetRole', {
  args: { memberId: S.String, role: Role, actorId: S.String },
  success: Outcome,
}) {}

/* The settings Commands answer with the line the page shows. */

/** Turns an extension off or on. */
export class SetEnabled extends Command.Service<SetEnabled>()('jellyware/Workshop.SetEnabled', {
  args: { extension: S.String, enabled: S.Boolean },
  success: S.String,
}) {}

export class Configure extends Command.Service<Configure>()('jellyware/Workshop.Configure', {
  args: { extension: S.String, values: S.Record(S.String, S.String), author: S.String },
  success: S.String,
}) {}

export class ClearSecret extends Command.Service<ClearSecret>()('jellyware/Workshop.ClearSecret', {
  args: { extension: S.String, key: S.String, author: S.String },
  success: S.String,
}) {}

/** A member's own values of member settings: no new build of the
 *  extension, so no put-back either. */
export class ConfigureMine extends Command.Service<ConfigureMine>()('jellyware/Workshop.ConfigureMine', {
  args: { extension: S.String, memberId: S.String, values: S.Record(S.String, S.String) },
  success: S.String,
}) {}

export class ResetMine extends Command.Service<ResetMine>()('jellyware/Workshop.ResetMine', {
  args: { extension: S.String, memberId: S.String },
  success: S.String,
}) {}

export class UndoSettings extends Command.Service<UndoSettings>()('jellyware/Workshop.UndoSettings', {
  args: { changeId: S.String },
  success: S.String,
}) {}

/** A line for the member, whether the effect succeeded or failed with one. */
const line = <E>(effect: Effect.Effect<string, E>, onError: (error: E) => string = error => String(error)) =>
  effect.pipe(Effect.catch(error => Effect.succeed(onError(error))))

export const layer = Layer.mergeAll(
  StartRun.toLayer(
    Effect.gen(function* () {
      const changes = yield* Changes
      return ({ prompt, author, thread }) =>
        changes.start(prompt, author, thread ?? undefined).pipe(
          Effect.map((runId): Started => ({ _tag: 'Started', runId })),
          Effect.catchTag('StartRefused', error => Effect.succeed<Started>({ _tag: 'Refused', message: error.message })),
        )
    }),
  ),
  UndoRun.toLayer(
    Effect.gen(function* () {
      const changes = yield* Changes
      return ({ runId }) =>
        changes.undo(runId).pipe(
          Effect.as(done),
          Effect.catchTag('UndoRefused', error => Effect.succeed(failed(error.message))),
        )
    }),
  ),
  Approve.toLayer(
    Effect.gen(function* () {
      const changes = yield* Changes
      return ({ runId, reviewer }) =>
        changes.approve(runId, reviewer).pipe(
          Effect.as(done),
          Effect.catchTag('ReviewRefused', error => Effect.succeed(failed(error.message))),
        )
    }),
  ),
  Reject.toLayer(
    Effect.gen(function* () {
      const changes = yield* Changes
      return ({ runId, reviewer }) =>
        changes.reject(runId, reviewer).pipe(
          Effect.as(done),
          Effect.catchTag('ReviewRefused', error => Effect.succeed(failed(error.message))),
        )
    }),
  ),
  SetRole.toLayer(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return ({ memberId, role, actorId }) =>
        workspace.setRole(memberId, role, actorId).pipe(
          Effect.as(done),
          Effect.catchTag('InvalidChange', error => Effect.succeed(failed(error.reason))),
        )
    }),
  ),
  SetEnabled.toLayer(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      return ({ extension, enabled }) =>
        line(extensions.setEnabled(extension, enabled).pipe(Effect.as(enabled ? 'Turned on.' : 'Turned off. Its files, settings and data are kept.')))
    }),
  ),
  Configure.toLayer(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      return ({ extension, values, author }) =>
        line(
          extensions
            .configure(extension, values, author)
            .pipe(
              Effect.map(change =>
                change.state === 'applied'
                  ? 'Saved. The extension runs with the new settings.'
                  : `The extension did not run with these settings, so they were put back: ${change.error ?? ''}`,
              ),
            ),
        )
    }),
  ),
  ClearSecret.toLayer(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      return ({ extension, key, author }) =>
        line(
          extensions
            .clearSecrets(extension, [key], author)
            .pipe(Effect.map(change => (change.state === 'applied' ? 'Removed. The extension runs without it.' : `Put back: ${change.error ?? ''}`))),
        )
    }),
  ),
  ConfigureMine.toLayer(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      return ({ extension, memberId, values }) =>
        line(extensions.configureMember(extension, memberId, values).pipe(Effect.as('Saved your settings.')))
    }),
  ),
  ResetMine.toLayer(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      return ({ extension, memberId }) => extensions.resetMember(extension, memberId).pipe(Effect.as('Back on the defaults.'))
    }),
  ),
  UndoSettings.toLayer(
    Effect.gen(function* () {
      const extensions = yield* Extensions
      return ({ changeId }) => line(extensions.undoSettings(changeId).pipe(Effect.as('Undone. The extension runs with the earlier settings.')))
    }),
  ),
)
