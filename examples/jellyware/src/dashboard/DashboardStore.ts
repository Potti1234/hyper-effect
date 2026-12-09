/**
 * Where dashboards and unsaved drafts live. `layerHttp` keeps dashboards on
 * the server (see `src/server`) and drafts in the browser; `layerKeyValue`
 * keeps both in Effect's `KeyValueStore`, so the same code runs on
 * `localStorage`, in memory, or in a test.
 *
 * Every failure a caller must handle is typed: see `StoreErrors`.
 */
import { Context, Duration, Effect, Layer, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { KeyValueStore } from "effect/persistence"
import { DashboardApi } from "../api/DashboardApi"
import { CachedDraft, DashboardDocument, type DashboardLayout, type DashboardSummary } from "./Layout"
import { DashboardNotFound, RevisionConflict, StoreUnavailable } from "./StoreErrors"

export { DashboardNotFound, RevisionConflict, StoreUnavailable }

/** Drafts in a `KeyValueStore`: they belong to this browser, not to the dashboard. */
const makeDrafts = (kv: KeyValueStore.KeyValueStore, prefix: string) => {
  const drafts = KeyValueStore.toSchemaStore(kv, CachedDraft)
  const draftKey = (id: string) => `${prefix}/draft/${id}`

  const draft = (id: string) =>
    drafts.get(draftKey(id)).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Dropped an unsaved dashboard draft that no longer decodes", error).pipe(
          Effect.andThen(kv.remove(draftKey(id)).pipe(Effect.ignore)),
          Effect.as(Option.none())
        )
      )
    )

  const keepDraft = (id: string, next: Option.Option<CachedDraft>) =>
    Option.match(next, {
      onNone: (): Effect.Effect<void, KeyValueStore.KeyValueStoreError | Schema.SchemaError> => kv.remove(draftKey(id)),
      onSome: (value) => drafts.set(draftKey(id), value)
    }).pipe(
      Effect.catch((error) => Effect.logWarning("Couldn't keep the dashboard draft", error))
    )

  const forget = (id: string) => kv.remove(draftKey(id)).pipe(Effect.ignore)

  return { draft, keepDraft, forget }
}

export class DashboardStore extends Context.Service<DashboardStore, {
  readonly list: Effect.Effect<ReadonlyArray<DashboardSummary>, StoreUnavailable>
  readonly load: (id: string) => Effect.Effect<DashboardDocument, DashboardNotFound | StoreUnavailable>
  readonly save: (
    id: string,
    layout: DashboardLayout,
    expectedRevision: number
  ) => Effect.Effect<DashboardDocument, DashboardNotFound | RevisionConflict | StoreUnavailable>
  readonly create: (layout: DashboardLayout) => Effect.Effect<DashboardDocument, StoreUnavailable>
  readonly remove: (id: string) => Effect.Effect<void, StoreUnavailable>
  /** The unsaved draft of a dashboard. One that no longer decodes is dropped and logged. */
  readonly draft: (id: string) => Effect.Effect<Option.Option<CachedDraft>>
  /** Keeps a draft, or forgets it with `None`. Failing to keep one never fails the edit. */
  readonly keepDraft: (id: string, draft: Option.Option<CachedDraft>) => Effect.Effect<void>
}>()("dashboard/DashboardStore") {
  /**
   * A store over the `KeyValueStore` in context. `seed` fills an empty
   * store. `latency` delays writes, to see a slow backend's states.
   */
  static readonly layerKeyValue = (options: {
    readonly prefix: string
    readonly seed: ReadonlyArray<DashboardDocument>
    readonly latency?: Duration.Input
  }) =>
    Layer.effect(
      DashboardStore,
      Effect.gen(function*() {
        const kv = yield* KeyValueStore.KeyValueStore
        const documents = KeyValueStore.toSchemaStore(kv, DashboardDocument)
        const index = KeyValueStore.toSchemaStore(kv, Schema.Array(Schema.String))
        const { draft, keepDraft, forget } = makeDrafts(kv, options.prefix)
        const docKey = (id: string) => `${options.prefix}/dashboard/${id}`
        const indexKey = `${options.prefix}/index`
        const latency = Effect.sleep(options.latency ?? Duration.zero)
        const unavailable = (error: { readonly message: string }) => new StoreUnavailable({ reason: error.message })

        const readIndex = index.get(indexKey).pipe(Effect.mapError(unavailable))
        const writeIndex = (ids: ReadonlyArray<string>) => index.set(indexKey, ids).pipe(Effect.mapError(unavailable))

        if (Option.isNone(yield* readIndex.pipe(Effect.orElseSucceed(() => Option.none())))) {
          yield* Effect.forEach(options.seed, (document) => documents.set(docKey(document.id), document), {
            discard: true
          }).pipe(Effect.ignore)
          yield* writeIndex(options.seed.map((document) => document.id)).pipe(Effect.ignore)
        }

        const load = Effect.fn("DashboardStore.load")(function*(id: string) {
          const found = yield* documents.get(docKey(id)).pipe(Effect.mapError(unavailable))
          if (Option.isNone(found)) return yield* new DashboardNotFound({ id })
          return found.value
        })

        const list = Effect.gen(function*() {
          const ids = Option.getOrElse(yield* readIndex, () => [])
          const found = yield* Effect.forEach(ids, (id) => load(id).pipe(Effect.option))
          return found.flatMap((document) =>
            Option.isSome(document)
              ? [{ id: document.value.id, name: document.value.layout.name, access: document.value.access }]
              : []
          )
        }).pipe(Effect.withSpan("DashboardStore.list"))

        const save = Effect.fn("DashboardStore.save")(function*(
          id: string,
          layout: DashboardLayout,
          expectedRevision: number
        ) {
          yield* latency
          const current = yield* load(id)
          if (current.revision !== expectedRevision) {
            return yield* new RevisionConflict({ id, expected: expectedRevision, actual: current.revision })
          }
          const saved = { ...current, layout, revision: current.revision + 1 }
          yield* documents.set(docKey(id), saved).pipe(Effect.mapError(unavailable))
          return saved
        })

        const create = Effect.fn("DashboardStore.create")(function*(layout: DashboardLayout) {
          yield* latency
          const document: DashboardDocument = { id: crypto.randomUUID(), revision: 1, access: "owner", layout }
          yield* documents.set(docKey(document.id), document).pipe(Effect.mapError(unavailable))
          const ids = Option.getOrElse(yield* readIndex, () => [])
          yield* writeIndex([...ids, document.id])
          return document
        })

        const remove = Effect.fn("DashboardStore.remove")(function*(id: string) {
          yield* latency
          const ids = Option.getOrElse(yield* readIndex, () => [])
          yield* writeIndex(ids.filter((candidate) => candidate !== id))
          yield* kv.remove(docKey(id)).pipe(Effect.mapError(unavailable))
          yield* forget(id)
        })

        return DashboardStore.of({ list, load, save, create, remove, draft, keepDraft })
      })
    )

  /**
   * Dashboards on the server, through `DashboardApi` and the `HttpClient` in
   * context; drafts in the `KeyValueStore` in context. A failed request or an answer that doesn't
   * decode is `StoreUnavailable`; the server's own failures arrive as they are.
   */
  static readonly layerHttpWith = (options: {
    /** The server's origin. The page's own when left out. */
    readonly baseUrl?: string
    /** Where drafts are kept in the `KeyValueStore`. */
    readonly draftPrefix: string
  }) =>
    Layer.effect(
      DashboardStore,
      Effect.gen(function*() {
        const client = yield* HttpApiClient.make(DashboardApi, {
          baseUrl: options.baseUrl ?? globalThis.location?.origin
        })
        const kv = yield* KeyValueStore.KeyValueStore
        const { draft, keepDraft, forget } = makeDrafts(kv, options.draftPrefix)

        // A request that failed on the way, or an answer that doesn't decode.
        const unreachable = (operation: string) => (error: { readonly _tag: "HttpClientError" | "SchemaError" }) =>
          Effect.logWarning(`Couldn't ${operation}`, error).pipe(
            Effect.andThen(Effect.fail(
              new StoreUnavailable({
                reason: error._tag === "HttpClientError"
                  ? "The server couldn't be reached."
                  : "The server sent an answer this app doesn't understand."
              })
            ))
          )
        const transport = ["HttpClientError", "SchemaError"] as const

        return DashboardStore.of({
          list: client.dashboards.list().pipe(Effect.catchTag(transport, unreachable("list the dashboards"))),
          load: (id) =>
            client.dashboards.load({ params: { id } }).pipe(Effect.catchTag(transport, unreachable("load the dashboard"))),
          create: (layout) =>
            client.dashboards.create({ payload: { layout } }).pipe(
              Effect.catchTag(transport, unreachable("create the dashboard"))
            ),
          save: (id, layout, expectedRevision) =>
            client.dashboards.save({ params: { id }, payload: { layout, expectedRevision } }).pipe(
              Effect.catchTag(transport, unreachable("save the dashboard"))
            ),
          remove: (id) =>
            client.dashboards.remove({ params: { id } }).pipe(
              Effect.catchTag(transport, unreachable("remove the dashboard")),
              Effect.andThen(forget(id))
            ),
          draft,
          keepDraft
        })
      })
    )

  /** Dashboards on the server through `fetch`, drafts in the browser's `localStorage`. */
  static readonly layerHttp = (options: Parameters<typeof DashboardStore.layerHttpWith>[0]) =>
    DashboardStore.layerHttpWith(options).pipe(
      Layer.provide([FetchHttpClient.layer, KeyValueStore.layerStorage(() => localStorage)])
    )

  /** The store on the browser's `localStorage`: shared between tabs, kept across visits. */
  static readonly layerLocalStorage = (options: Parameters<typeof DashboardStore.layerKeyValue>[0]) =>
    DashboardStore.layerKeyValue(options).pipe(Layer.provide(KeyValueStore.layerStorage(() => localStorage)))

  /** A store that lives as long as its Layer: for tests and stories. */
  static readonly layerMemory = (options: Parameters<typeof DashboardStore.layerKeyValue>[0]) =>
    DashboardStore.layerKeyValue(options).pipe(Layer.provide(KeyValueStore.layerMemory))
}
