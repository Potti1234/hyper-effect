import { Context, Effect, Layer, Option } from 'effect'
import { KeyValueStore } from 'effect/persistence'

import { PageContext } from '@hyper-effect/core'

import { DashboardStore } from '@/dashboard/DashboardStore'
import type { CachedDraft, DashboardDocument } from '@/dashboard/Layout'

import { requireUser } from '../auth'

/* Where dashboards live: the dashboard library's store over a key-value
   store on disk, shared by the workspace. Unsaved drafts belong to a
   member: the editor's Commands run in a page session, which says who is
   signed in, and the page's props ask `MemberDrafts` with the request's
   member. A Command outside a session (a test) keeps no draft. */

const draftKey = (user: string, id: string) => `${encodeURIComponent(user)}~${id}`

/** The signed-in member of the session the current effect runs in. */
const sessionUser: Effect.Effect<Option.Option<string>> = Effect.flatMap(Effect.serviceOption(PageContext), page =>
  Option.isNone(page) ? Effect.succeedNone : Effect.option(requireUser(page.value.request())),
)

/** A member's unsaved draft of a dashboard, for a page's props. */
export class MemberDrafts extends Context.Service<
  MemberDrafts,
  { readonly of: (user: string, id: string) => Effect.Effect<Option.Option<CachedDraft>> }
>()('jellyware/MemberDrafts') {}

export const SEED: ReadonlyArray<DashboardDocument> = [
  {
    id: 'team',
    revision: 1,
    access: 'owner',
    layout: {
      name: 'Team overview',
      columns: 4,
      items: [
        { id: 'mine', type: 'app.my-open-issues', x: 0, y: 0, w: 1, h: 1, configVersion: 1, config: {} },
        { id: 'unassigned', type: 'pulse.unassigned', x: 1, y: 0, w: 1, h: 1, configVersion: 1, config: { team: 'all' } },
        { id: 'status', type: 'app.issues-by-status', x: 2, y: 0, w: 2, h: 2, configVersion: 1, config: { team: 'all' } },
        { id: 'recent', type: 'app.recently-updated', x: 0, y: 1, w: 2, h: 2, configVersion: 1, config: { team: 'all' } },
        { id: 'created', type: 'pulse.created-per-week', x: 0, y: 3, w: 4, h: 2, configVersion: 1, config: { weeks: '8' } },
      ],
    },
  },
]

/** The store and the drafts over a key-value store; `seed` fills an empty one. */
export const layerOn = <E, R>(
  keyValueStore: Layer.Layer<KeyValueStore.KeyValueStore, E, R>,
  seed: ReadonlyArray<DashboardDocument> = SEED,
) => {
  const Base = DashboardStore.layerKeyValue({ prefix: 'jellyware', seed }).pipe(Layer.provide(keyValueStore))
  const Scoped = Layer.effect(
    DashboardStore,
    Effect.gen(function* () {
      const base = yield* DashboardStore
      const forMember = <A>(run: (user: string) => Effect.Effect<A>, otherwise: A) =>
        Effect.flatMap(sessionUser, user => (Option.isNone(user) ? Effect.succeed(otherwise) : run(user.value)))
      return {
        ...base,
        draft: id => forMember(user => base.draft(draftKey(user, id)), Option.none()),
        keepDraft: (id, draft) => forMember(user => base.keepDraft(draftKey(user, id), draft), undefined),
      }
    }),
  )
  const Drafts = Layer.effect(
    MemberDrafts,
    Effect.map(DashboardStore, base => ({ of: (user: string, id: string) => base.draft(draftKey(user, id)) })),
  )
  return Layer.merge(Scoped, Drafts).pipe(Layer.provide(Base))
}

/** The store and the drafts, kept in `directory`. */
export const layer = (directory: string) => layerOn(KeyValueStore.layerFileSystem(directory))
