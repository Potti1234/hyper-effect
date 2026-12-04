import { expect, it } from '@effect/vitest'
import { Context, Deferred, Effect, Exit, Fiber, Layer, Ref, Schema } from 'effect'
import { HttpRouter, HttpServer } from 'effect/http'
import { KeyValueStore } from 'effect/persistence'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { page as makePage } from '../src/page'
import * as Hyper from '../src/server'
import { openPage, openStream, readUntil, serve } from '../src/testing'

const Count = Schema.Struct({ count: Schema.Number })
/** No Message the page uses; a page's component needs one. */
const Noop = UiSchema.TaggedEnum({ Noop: {} })

it.live(
  'closes session workers and awaits the final retained snapshot before releasing its store',
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      const stopped = yield* Deferred.make<void>()
      const writing = yield* Deferred.make<void>()
      const allowWrite = yield* Deferred.make<void>()
      const disposed = yield* Deferred.make<void>()
      const closed = yield* Ref.make(false)
      const writesAfterClose = yield* Ref.make(0)
      const base = Context.get(
        yield* Layer.build(KeyValueStore.layerMemory),
        KeyValueStore.KeyValueStore,
      )
      const store = KeyValueStore.make({
        ...base,
        set: (key, value) =>
          Effect.gen(function* () {
            if (yield* Ref.get(closed))
              yield* Ref.update(writesAfterClose, (count) => count + 1)
            yield* Deferred.succeed(writing, undefined)
            yield* Deferred.await(allowWrite)
            yield* base.set(key, value)
          }),
      })
      const storeLayer = Layer.effect(
        KeyValueStore.KeyValueStore,
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() => Ref.set(closed, true))
          return store
        }),
      )
      const Worker = Command.make('Lifecycle.worker', {}, () =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
          Effect.as(Component.noop),
        ),
      )
      const Lifecycle = Html.component({ name: 'Lifecycle', props: Count, model: Count, message: Noop }).make({
        init: ($) => $.set({ count: $.props.count }).run(Worker.make({})),
        update: { Noop: ($) => $.model },
        view: (h, model) => h.div.children(`Count: ${model.count}`),
      })
      const page = makePage({
        name: 'lifecycle',
        component: Lifecycle,
        props: () => Effect.succeed({ count: 7 }),
      })
      const app = HttpRouter.toWebHandler(
        Hyper.layer(page).pipe(
          Layer.provide([HttpServer.layerServices, storeLayer]),
        ),
        { disableLogger: true },
      )
      yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()))
      const opened = yield* Effect.promise(() => openPage(app.handler))
      expect(opened.response.status).toBe(200)
      yield* Deferred.await(started)
      const disposing = yield* Effect.promise(() => app.dispose()).pipe(
        Effect.tap(() => Deferred.succeed(disposed, undefined)),
        Effect.forkScoped,
      )
      yield* Effect.gen(function* () {
        yield* Deferred.await(writing)
        // The worker should be stopped by now: see the test below.
        expect(yield* Ref.get(closed)).toBe(false)
        expect(yield* Deferred.isDone(disposed)).toBe(false)
      }).pipe(Effect.ensuring(Deferred.succeed(allowWrite, undefined)))
      yield* Fiber.join(disposing)
      expect(yield* Ref.get(closed)).toBe(true)
      expect(yield* Ref.get(writesAfterClose)).toBe(0)
      const value = yield* base.get(`hyper/${opened.program}/${opened.sessionId}`)
      expect(value).toBeDefined()
      const Snapshot = Schema.fromJsonString(
        Schema.Struct({ state: Schema.Record(Schema.String, Count) }),
      )
      const { state } = yield* Schema.decodeUnknownEffect(Snapshot)(value)
      expect(Object.values(state).map((model) => model.count)).toEqual([7])

      // A reopened handler must restore that same retained session, rather than
      // starting from its changed props after clean shutdown.
      const reopened = serve(
        {
          ...page,
          component: Html.component({ name: 'Lifecycle', props: Count, model: Count, message: Noop }).make({
            init: ($) => ({ count: $.props.count }),
            update: { Noop: ($) => $.model },
            view: (h, model) => h.div.children(`Count: ${model.count}`),
          }),
          props: () => Effect.succeed({ count: 99 }),
        },
        {},
        Context.make(KeyValueStore.KeyValueStore, base),
      )
      yield* Effect.addFinalizer(() => Effect.promise(() => reopened.dispose()))
      const restored = yield* Effect.promise(() =>
        openStream(reopened.handler, opened),
      )
      expect(restored.status).toBe(200)
      expect(
        yield* Effect.promise(() => readUntil(restored, 'Count: 7')),
      ).toContain('Count: 7')
      yield* Effect.promise(() => reopened.dispose())
      expect(yield* Ref.get(writesAfterClose)).toBe(0)
    }).pipe(Effect.scoped, Effect.timeout('10 seconds')),
)

it.live('rejects a page whose props finish after its server layer has closed', () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const releaseProps = yield* Deferred.make<void>()
    const workerActive = yield* Ref.make(false)
    const base = Context.get(
      yield* Layer.build(KeyValueStore.layerMemory),
      KeyValueStore.KeyValueStore,
    )
    const Worker = Command.make('LateLifecycle.worker', {}, () =>
      Ref.set(workerActive, true).pipe(
        Effect.andThen(Effect.never),
        Effect.ensuring(Ref.set(workerActive, false)),
        Effect.as(Component.noop),
      ),
    )
    const LateLifecycle = Html.component({ name: 'LateLifecycle', props: Count, model: Count, message: Noop }).make({
      init: ($) => $.set({ count: $.props.count }).run(Worker.make({})),
      update: { Noop: ($) => $.model },
      view: (h, model) => h.div.children(`Count: ${model.count}`),
    })
    const page = makePage({
      name: 'late-lifecycle',
      component: LateLifecycle,
      props: () =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(releaseProps)),
          Effect.as({ count: 7 }),
        ),
    })
    const app = serve(page, {}, Context.make(KeyValueStore.KeyValueStore, base))
    yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()))
    const pending = yield* Effect.promise(() => app.handler(new Request('http://localhost/'))).pipe(Effect.forkScoped)
    yield* Deferred.await(entered)
    yield* Effect.promise(() => app.dispose())
    yield* Deferred.succeed(releaseProps, undefined)
    const result = yield* Effect.exit(Fiber.join(pending))
    if (Exit.isSuccess(result)) expect(result.value.status).not.toBe(200)
    expect(yield* Ref.get(workerActive)).toBe(false)
    expect(yield* base.size).toBe(0)
  }).pipe(Effect.scoped, Effect.timeout('10 seconds')),
)

/* Commands are stopped before the final snapshot is written. */
it.live('stops session workers before the final snapshot is written', () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>()
    const stopped = yield* Deferred.make<void>()
    const writing = yield* Deferred.make<boolean>()
    const base = Context.get(yield* Layer.build(KeyValueStore.layerMemory), KeyValueStore.KeyValueStore)
    const store = KeyValueStore.make({
      ...base,
      set: (key, value) =>
        Deferred.isDone(stopped).pipe(
          Effect.flatMap((isDone) => Deferred.succeed(writing, isDone)),
          Effect.andThen(base.set(key, value)),
        ),
    })
    const Worker = Command.make('StoppedFirst.worker', {}, () =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
        Effect.as(Component.noop),
      ),
    )
    const StoppedFirst = Html.component({ name: 'StoppedFirst', model: Count, message: Noop }).make({
      init: ($) => $.set({ count: 1 }).run(Worker.make({})),
      update: { Noop: ($) => $.model },
      view: (h, model) => h.div.children(`Count: ${model.count}`),
    })
    const app = serve(
      makePage({ name: 'stopped-first', component: StoppedFirst, props: () => Effect.succeed({}) }),
      {},
      Context.make(KeyValueStore.KeyValueStore, store),
    )
    yield* Effect.promise(() => openPage(app.handler))
    yield* Deferred.await(started)
    yield* Effect.promise(() => app.dispose())
    expect(yield* Deferred.await(writing)).toBe(true)
  }).pipe(Effect.scoped, Effect.timeout('10 seconds')),
)
