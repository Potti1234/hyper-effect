# hyper-effect API

The source is the authority: `packages/core/src/*.ts` and `packages/island/src/index.ts`, with doc comments on every export. Effect UI's API is documented in `node_modules/effect/dist/ui/**/*.d.ts`. This page is the map.

## `@hyper-effect/core`

| Export | What it is |
|---|---|
| `page({ name, component, props, onUrlChange?, onEvent? })` | Declares a page (`Page<Props, R, Events>`). Only infers types. |
| `layer(page, options)` | Serves a page: the GET at `options.path` (plain HTML, works without JavaScript), its SSE stream, event and upload POSTs under `/_hyper/<name>/`, and the client bundle. A Layer for `HttpRouter.serve`. |
| `PageRedirect({ location, status? })`, `PageNotFound()` | Fail `props` or `onUrlChange` with these: a redirect (303 by default) or a 404. `location` is used as given: validate user input in it. |
| `PageRequest` | What `props` gets: `url`, `params` (from `/things/:id`), `visitorId`, `cookies`, `headers`. |
| `PageContext` | A service every session provides: `sessionId`, `request()`, `isConnected()`, and `connected` (a Stream of booleans). For presence and work only while someone looks. |
| `Navigation` | A service every session provides: `load(url)`, `pushUrl(url)`, `replaceUrl(url)`. |
| `PushUrl`, `ReplaceUrl`, `LoadUrl` | `Navigation` as `Command.Service`s for update: `$.run(ReplaceUrl.make({ url }))`. Each session provides them. In a Story, resolve them with `Component.noop`. |
| `memoizeLast(f)` | `f` computed once per distinct input (by reference) and shared: build a shared feed's Message once for all sessions. |
| `sampleLatest(interval)` | Stream operator: the first element at once, then at most one per interval, always the newest (presence, counters). |
| `fileStore(directory)` | Session snapshots in files, each replaced whole. Development and one machine. |
| `sqlStore({ table?, ttl?, purgeEvery? })` | Snapshots in SQL through Effect's `SqlClient` (provide `@effect/sql-pg`'s `PgClient.layer`). Several machines. |
| `secretFromEnvironment(name, developmentDefault)` | A secret from the environment; with `NODE_ENV=production` a missing or short one is an error. |
| `provided(layer)`, `Needs<L>` | Find what a composed layer still needs: the compile error moves to the wrapped part and names the service. |
| `PageHost`, `pageHost` | Pages mounted and unmounted while the server runs (extensions). `examples/jellyware` uses it. |
| `clientPath(options)` | Builds a client and gives its URL, for a server that can't run esbuild itself. |
| `metricsRoutes` | `GET /_hyper/metrics` and a CPU profile route. Opt-in, for load tests. |
| `nodeOfPath(path)` | The process named in a session path, for a router in front of several processes. |

### `Page`

| Field | Meaning |
|---|---|
| `name` | Endpoint segment and snapshot key. Unique per app. |
| `component` | An Effect UI root component, usually `Html.component({ name, props, model, message, events? }).make({ init, update, subscriptions?, head?, view })`. Its `R` (Command services, stores) comes from the server's layer. |
| `props(request)` | Effectful, request-aware props: authenticate, authorize, load. Runs on every page GET and again when a session is restored or recreated from its URL. Props are fresh each time; the Models come from the snapshot. |
| `onUrlChange?(request)` | New props for a URL this page serves (its `path` and `paths`), within the same session: links, back and forward, `LoadUrl`. Without it every URL change loads a page. `init` does not run again: read the new props in the view (`h.props`), or turn them into a Message with a Subscription keyed on them (`urlChanges` in `apps/linear-clone/src/app/issues/page.ts`). |
| `onEvent?(event, context)` | The root component's events, after the update that emitted them. It runs without the page's services. |

### `Options` of `layer`

| Option | Default | Use |
|---|---|---|
| `path` | `/` | Path pattern, `/things/:id`. |
| `paths` | none | More patterns the same page serves; with `onUrlChange` it moves between them in one session. |
| `prefetch` | none | URL patterns (`/issue/*`) whose links the browser prefetches when the pointer rests on them. A prefetch renders without a session and runs no Commands. |
| `softNavigation` | none | URL patterns of other hyper-effect pages this page moves to without a page load (its body is swapped). For pages that share a frame. |
| `client` | the whole kit | `{ entry }`: the client entry module (a file path), built with esbuild at start-up. `{ path }`: a client built and served elsewhere. |
| `stylesheets`, `scripts` | none | Linked from the page head. |
| `principal(request)` | none | Who a request acts for. A session is bound to it; a request for anyone else closes the session and reloads the page. |
| `contentSecurityPolicy` | on | Nonce-based. Add sources: `{ directives: { 'connect-src': [...] } }`. `false` sends none. |
| `snapshotSecret` | none | Seals snapshots (AES-256-GCM). A list rotates secrets. |
| `snapshotTtl` | `1 day` | How long a snapshot can restore a session. |
| `durableEvents` | `true` | Answer an event only once its snapshot is stored. `false`: snapshot a quiet second later. |
| `compression` | `false` | gzip per event stream, one compressor per stream. |
| `idleTimeout` | `2 minutes` | How long a session without an open stream is kept. |
| `node` | none | Process name in session ids, for routing between processes. |
| `trustProxy` | `0` | Proxies whose `X-Forwarded-For` / `X-Forwarded-Host` count. |
| `allowedOrigins` | `[]` | Extra origins allowed to post events. |
| `limits` | see `server.ts` | `maxBodyBytes` 64 KB, `maxBatchEvents` 64, `eventsPerSecond` 20, `eventBurst` 40, `sessionsPerVisitor` 16, `maxSessions` 20 000, `pagesPerSecond` 5, `pageBurst` 50, `maxUploadBytes` 10 MB, `maxUploadFiles` 10. |

The app provides a `KeyValueStore` (`fileStore`, `sqlStore`, or `KeyValueStore.layerMemory`), the Command layers and the services its pages need. `PageContext`, `Navigation` and the navigation Commands come from each session.

## `@hyper-effect/core/client`

`start(...modules)`: the browser half. Pass every module whose Mounts the pages use: `effect/ui/kit` (or the kit modules you use), the app's own Mount modules, island contract modules. Evaluating a module registers its Mounts by name (the effect patch); passing it keeps the bundler from dropping it.

```ts
// src/client.ts, named in options: client: { entry: fileURLToPath(new URL('./client.ts', import.meta.url)) }
import * as Kit from 'effect/ui/kit'
import { start } from '@hyper-effect/core/client'
import * as Selection from '@/app/view/selection'

start(Kit, Selection)
```

Without `client`, the default entry is `start(Kit)`.

## `@hyper-effect/island`

An island is an Effect UI component that runs in the browser inside a server-rendered page, for what must not wait for the server (a chart following the pointer).

- `Island.make(name, { Props, Event, component: () => import('./x.client').then(m => m.X) })` defines it. It is a Mount; the component loads on first mount as its own chunk. Put it in a contract module shared by the page and the client entry.
- `Island.view(h, island, { id, props, onEvent?, class? })` renders it in a page's view. New props reach the running component through `setProps`. Its events are decoded with `Event` and become Messages through `onEvent`; without `onEvent` the browser sends none.
- The component is an `Html.component` with `props` and `events` that needs no services; it reports with `$.emit(event)`.
- Register the contract module in the client entry: `start(Kit, Charts)`.

Reference: `examples/jellyware/src/app/widgets/chart-contract.ts`, `chart.ts`, `chart.client.ts`.

## Effect UI pieces used most

| Need | API | Docs |
|---|---|---|
| Component | `Html.component({...}).make({ init, update, subscriptions, head, view })` | `html/Html.d.ts`, `Component.d.ts` |
| Messages | `UiSchema.TaggedEnum({ Tag: { field: Schema } })`, `Message.match` | `UiSchema.d.ts` |
| update helpers | `$.model`, `$.props`, `$.evolve({...})`, `$.set(model)`, `$.run(...commands)`, `$.emit(event)` | `Component.d.ts` |
| Commands | `Command.Service<Self>()(key, { args, success?, error? })`, `.toLayer(...)`, `.make(args)`, `Command.map`, `Command.match`, `Command.asNoop`, `Component.noop` | `Command.d.ts` |
| Subscriptions | `Subscription.make(name, stream)` or `Subscription.make(name, deps, deps => stream)` | `Subscription.d.ts` |
| Events | `.on('click', Message.X())`, `.on('input', ({ value }) => ...)`, `.on('submit', ({ fields }) => ...)`, `.on('keydown', f, { preventDefault: true })` | `html/Html.d.ts` |
| Refs and element Commands | `Html.ref(name, tag)`, `h.input.ref(Ref)`, `HtmlCommand.focus(Ref, f)`, `scrollIntoView`, `select`, `requestSubmit` | `html/HtmlCommand.d.ts` |
| Document keys | `HtmlSubscription.shortcuts(rows)`, `HtmlSubscription.keySequences(rows)` | `html/HtmlSubscription.d.ts`, `html/HtmlKeyboard.d.ts` |
| Drag and drop | `.draggable({ type: data })`, `.dropTarget({ accepts, dropEffect })` with `.on('drop', ...)` | `html/Html.d.ts` |
| Mounts | `Mount.make` / `Mount.makeStream(name, { args }, (node, args, changes) => ...)`, `.onMount(Mount.map(mount, f))` | `Mount.d.ts` |
| Title | `head: $ => [Head.title('...')]` | `Head.d.ts` |
| Kit components | `effect/ui/kit` (crease's behaviors re-export them) | `kit/*.d.ts` |

## Testing

### Story: update, pure

```ts
const s = yield* Story.make(Edit.ProductEdit, { user: editor, product })
s.send(Message.ClickedSave())
  .expectExact(SaveProduct.make({ id: 'P7', revision: 4, draft, image: null, by: 'ada' }))
  .resolve(SaveProduct, { _tag: 'Conflict', current: theirs })
assert.strictEqual(s.model.conflict?.revision, 5)
```

- `Story.make(component, props)` is scoped: end the test with `.pipe(Effect.scoped)` and run it with `it.effect`.
- Steps: `send`, `given(model or f)` (before any acting step), `props`, `subscription(key, message)`, `resolve(Command, result)`, `fail(Command, error)`, `expectExact(...)`, `expectHas(Command)`, `expectNone()`, `emitted(...events)`, `keepPending(Command)`. Read `s.model` and `s.current` between steps.
- **The acknowledgement rule.** A test is the full account of what the component did. A message step throws while a Command is still pending (unless `keepPending` named it). Any acting step throws while an emitted event isn't acknowledged with `emitted(...)`. At the end of the scope, anything pending or unacknowledged fails the test. Resolve every Command, focus and navigation Commands included: `.resolve(HtmlCommand.Focus, { found: true })`, `.resolve(ReplaceUrl, Component.noop)`.
- `resolve` takes what the body returns (the Command's own `success`); the issue site's `Command.map` runs in the test.
- Messages the page doesn't export can be written as plain values: `{ _tag: 'ClickedSave' }` typed as `Component.Message<typeof Page>` (`examples/admin/test/edit.test.ts`).

### HtmlScene: the view

```ts
const s = yield* HtmlScene.make(TaskPage.TaskList, props)
s.type(HtmlLocator.label('New task'), 'Water the plants')
  .click(HtmlLocator.role('button', { name: 'Add' }))
  .expectExact(TaskPage.AddTask.make({ title: 'Water the plants', by: 'ada' }))
  .resolve(TaskPage.AddTask, Component.noop)
  .expect(HtmlLocator.role('button', { name: 'Add' }))
  .toHaveAttribute('aria-busy', false)
```

- Imports: `HtmlScene`, `HtmlLocator` from `effect/ui/html/testing`; `Story`, `Locator` from `effect/ui/testing`.
- Actions: `click`, `type`, `change(locator, { files })`, `keydown(locator, key, { ctrl })`, `submit`, `drop`, `focus`, `blur`, `fireDocument`. A click sends what a browser sends and runs its defaults (a submit button submits its form).
- Assertions: `.expect(locator).toExist()`, `.toBeAbsent()`, `.toHaveAttribute(name, value?)`, `.toHaveValue(v)`. An input's value is a property: `HtmlLocator.value(s.get(locator))`.
- Same acknowledgement rule; an interaction the view ignores needs `expectIgnored()`.

### HTTP helpers: `@hyper-effect/core/testing`

```ts
const services = TaskPage.commands.pipe(Layer.provideMerge(Tasks.layer))
const server = serve(TaskPage.page, {}, undefined, services)
try {
  const page = await openPage(server.handler, '/', cookie)
  const input = nodeOf(page.html, /id="task-title"/)
  const form = nodeOf(page.html, /id="new-task"/)
  const posted = await postBatch(server.handler, page, 1, [
    { n: input, e: 'input', p: payloads.input('Water the plants') },
    { n: form, e: 'submit', p: payloads.submit() },
  ])
  assert.strictEqual(posted.status, 204)
  assert.include(await readUntil(await openStream(server.handler, page), 'Water the plants'), 'Water the plants')
} finally {
  await server.dispose()
}
```

| Helper | Use |
|---|---|
| `serve(page, options?, store?, services?)` | `{ handler, dispose }`. `services` is a Layer with the Command layers and stores the page needs. Pass `{ path: '/things/:id' }` for a page not at `/`. |
| `openPage(handler, path?, cookie?)` | A page GET: `response`, `html`, `sessionId`, `program`, `cookie` (yours plus the visitor cookie). |
| `nodeOf(html, pattern)` | The `data-eui-n` of the first element whose opening tag matches (`/id="save"/`). Elements with handlers always carry one. |
| `postBatch(handler, page, i, events)` | Posts a batch as the client does. `i` counts from 1 per page. Events: `{ n, e, p }` (element event), `{ m, r }` (Mount result), `{ l, p }` (document listener). Answers 204. |
| `payloads` | `click`, `input(value)`, `key(key, modifiers?)`, `submit(fields?)`: Effect UI's plain payloads. A payload of the wrong shape is dropped. |
| `postEvent(handler, page, body)` | Posts a raw body, for security tests. |
| `openStream(handler, page)`, `readUntil(response, text)` | The SSE stream, read until some text appears. Its first event is the whole page: wait for text only your change produces. |
| `makeStore()`, `waitForSnapshot(store, page)` | An in-memory snapshot store; wait for a session's snapshot. |
