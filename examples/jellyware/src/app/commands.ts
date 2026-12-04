import { Duration, Effect, Layer, Schema as S } from 'effect'
import { Command, Component } from 'effect/ui'

import { Contributions } from '@hyper-effect/jellyware'

import { IssueChange, NewIssue } from './domain'
import { Workspace } from './store'

/* The Commands both pages issue. They use the Workspace (and extensions'
   commands the Contributions), so they are Command.Services: the layer
   below implements them and `main.ts` provides it; a page only issues them
   and maps the answer to its own Message. */

/** Whether a change went through, and why not. */
export const Outcome = S.Union([S.TaggedStruct('Done', {}), S.TaggedStruct('Failed', { reason: S.String })])
export type Outcome = typeof Outcome.Type

const done: Outcome = { _tag: 'Done' }
const failed = (reason: string): Outcome => ({ _tag: 'Failed', reason })

export class UpdateIssues extends Command.Service<UpdateIssues>()('linear/UpdateIssues', {
  args: { changes: S.Array(IssueChange), actorId: S.String },
  success: Outcome,
}) {}

export const Created = S.Union([
  S.TaggedStruct('Created', { id: S.String, identifier: S.String }),
  S.TaggedStruct('Failed', { reason: S.String }),
])
export type Created = typeof Created.Type

export class CreateIssue extends Command.Service<CreateIssue>()('linear/CreateIssue', {
  args: { input: NewIssue, actorId: S.String },
  success: Created,
}) {}

export class PostComment extends Command.Service<PostComment>()('linear/PostComment', {
  args: { issueId: S.String, body: S.String, authorId: S.String },
  success: Outcome,
}) {}

/** Deleting an issue someone else deleted already is no failure. */
export class DeleteIssue extends Command.Service<DeleteIssue>()('linear/DeleteIssue', {
  args: { issueId: S.String },
}) {}

export class SetTheme extends Command.Service<SetTheme>()('linear/SetTheme', {
  args: { memberId: S.String, isDark: S.Boolean },
}) {}

/** Runs an extension's command (a card's button, a palette entry) for the
 *  member. Answers with its line for the member, or why it failed. */
export class RunExtensionCommand extends Command.Service<RunExtensionCommand>()('jellyware/RunExtensionCommand', {
  args: { command: S.String, args: S.Json, memberId: S.String },
  success: S.String,
}) {}

/** Waits until a toast or notice should go (needs only the runtime's clock). */
export const Expire = Command.make('linear/Expire', { args: { seq: S.Number } }, ({ seq }) =>
  Effect.sleep(Duration.seconds(6)).pipe(Effect.as(seq)),
)

export const layer = Layer.mergeAll(
  UpdateIssues.toLayer(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return ({ changes, actorId }) =>
        workspace.update(changes, actorId).pipe(
          Effect.as(done),
          Effect.catchTags({
            IssueNotFound: () => Effect.succeed(failed('That issue was just deleted.')),
            InvalidChange: ({ reason }) => Effect.succeed(failed(reason)),
          }),
        )
    }),
  ),
  CreateIssue.toLayer(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return ({ input, actorId }) =>
        workspace.create(input, actorId).pipe(
          Effect.map((issue): Created => ({ _tag: 'Created', id: issue.id, identifier: issue.identifier })),
          Effect.catchTag('InvalidChange', ({ reason }) => Effect.succeed<Created>({ _tag: 'Failed', reason })),
        )
    }),
  ),
  PostComment.toLayer(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return ({ issueId, body, authorId }) =>
        workspace.comment(issueId, body, authorId).pipe(
          Effect.as(done),
          Effect.catchTag('IssueNotFound', () => Effect.succeed(failed('This issue was deleted.'))),
        )
    }),
  ),
  DeleteIssue.toLayer(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return ({ issueId }) => workspace.remove(issueId).pipe(Effect.ignore, Effect.as(Component.noop))
    }),
  ),
  SetTheme.toLayer(
    Effect.gen(function* () {
      const workspace = yield* Workspace
      return ({ memberId, isDark }) => workspace.setTheme(memberId, isDark).pipe(Effect.as(Component.noop))
    }),
  ),
  RunExtensionCommand.toLayer(
    Effect.gen(function* () {
      const contributions = yield* Contributions
      return ({ command, args, memberId }) =>
        contributions.run(command, { args, memberId }).pipe(Effect.catch(message => Effect.succeed(message)))
    }),
  ),
)
