# @hyper-effect/core

Effect UI pages whose renderer runs on the server, one per open page, driven by Datastar in the browser.

```sh
npm install @hyper-effect/core effect
```

To start a new app: `npm create hyper-effect my-app`.

```ts
import * as Hyper from '@hyper-effect/core'

const board = Hyper.page({ name: 'board', component: Board, props: request => loadBoard(request) })

HttpRouter.serve(
  Layer.mergeAll(
    Hyper.layer(board, { path: '/', stylesheets: ['/styles.css'] }),
    Hyper.layer(incident, { path: '/incidents/:id' }),
  ),
)
```

A page is an Effect UI component plus what a server needs:
- a `name` for its endpoints and snapshots;
- effectful, request-aware `props`, which can fail with `PageNotFound` or `PageRedirect`;
- optionally `onUrlChange`, new props for a URL the page itself serves, and `onEvent` for the root component's events.

Each open page has a session on the server: the component renders there, and the browser posts the events its view binds. Changes reach the browser as Datastar morphs. Inside a page, `PageContext` tells the session's id, its request and whether a browser is connected, and `PushUrl`, `ReplaceUrl` and `LoadUrl` move the browser.

What has to run in the browser (the kit's popovers and focus handling, a map, a drag preview) is a Mount. The client bundle (`client: { entry }`, built with esbuild when the server starts) holds the kit and the app's own Mounts; its entry calls `start(...modules)` from `@hyper-effect/core/client`.

## Exports

| Entry | Contents |
|---|---|
| `@hyper-effect/core` | `page`, `layer`, `Options`, `Limits`, `Page`, `PageRequest`, `PageContext`, `Navigation`, `PushUrl`, `ReplaceUrl`, `LoadUrl`, `PageNotFound`, `PageRedirect`, `RequestContext`, `PageHost` and `pageHost` (pages mounted and unmounted while the server runs), `ContentSecurityPolicy`, `Secret`, `sampleLatest`, `memoizeLast`, `provided` and `Needs` (finding what a composed layer still needs), `nodeOfPath`, `fileStore`, `sqlStore`, `clientPath`, `metricsRoutes` |
| `@hyper-effect/core/client` | `start(...modules)`: the browser half, with the Mounts of the modules given |
| `@hyper-effect/core/testing` | `serve` (with the page's services as a Layer), `openPage`, `postEvent`, `postBatch`, `nodeOf`, `payloads`, `openStream`, `readUntil`, `makeStore`, `waitForSnapshot`, `token` |

Core uses `effect@~4.2.2`. The client build registers the Mounts imported by the browser entry. Session restoration uses `Renderer.hydrate`.

## Options worth knowing

| Option | Default | What it does |
|---|---|---|
| `principal` | none | Who a request acts for; sessions are bound to it |
| `contentSecurityPolicy` | on | Nonce-based policy; add sources per directive, `reportOnly`, or `false` |
| `snapshotSecret` | none | Seals snapshots (AES-256-GCM); a list rotates secrets |
| `snapshotTtl` | `1 day` | Older snapshots no longer restore a session |
| `compression` | `false` | gzip per event stream, one compressor per stream flushed after each patch |
| `durableEvents` | `true` | Answer an event only once it is in the snapshot store, so a failing process loses no answered event; `false` snapshots a quiet second later |
| `trustProxy` | `0` | Proxies whose `X-Forwarded-For` / `X-Forwarded-Host` entries count |
| `node` | none | This process's name when several serve one app: session ids become `<node>.<uuid>`, for routing (`nodeOfPath`) |
| `allowedOrigins` | `[]` | Extra origins allowed to post events |
| `prefetch` | none | URL patterns whose links the browser prefetches when the pointer rests on them, without starting a session |
| `softNavigation` | none | URL patterns of other hyper-effect pages this page moves to without a page load (its body is swapped, its stream ends, the new page starts its own); for apps whose pages share a frame |
| `client` | the whole kit | The client bundle's entry (`{ entry }`), or a client built elsewhere (`{ path }`) |
| `limits` | see `server.ts` | Body size, event rate, page rate per client, upload bytes and files, sessions per visitor and per program |

A snapshot holds every component's Model and the position of the last event batch; it is written after each change.

Snapshots go to the `KeyValueStore` the app provides:
- `fileStore(directory)` keeps them in files, for development and for processes on one machine. Its writes replace a file whole (Effect's `KeyValueStore.layerFileSystem` writes in place, and a process killed mid-write leaves a snapshot that cannot be read).
- `sqlStore({ table, ttl, purgeEvery })` keeps them in a SQL database through Effect's `SqlClient` (the app provides the driver, such as `@effect/sql-pg`), for processes on several machines. Writes are one upsert; rows expire `ttl` after their last write, are never read after, and are purged periodically, which deletes the snapshots of sessions whose process failed.

Event streams carry `X-Accel-Buffering: no`, so nginx and proxies that honour it pass patches through at once; see [docs/deployment.md](../../docs/deployment.md).

Environment: with `NODE_ENV=production` a missing or short secret is an error instead of a development default.

Tests: `test/` (vitest), against the crease-free fixture in `test/fixtures/greeter.ts`.

## Localizing a first update

Use `h.section.attr('data-hyper-region', 'results')` on a stable element surrounding frequently updated content. The server assigns a node ID on first render, so a change can target this region without resending unrelated ancestors. A counter or table can also carry the attribute directly. The value is descriptive and never becomes a selector. Mark the stable parent when a child can disappear. Unmarked elements still get promoted after their first change.
