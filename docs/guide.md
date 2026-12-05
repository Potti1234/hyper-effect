# hyper-effect guide

The full reference: how the pieces fit together, the mechanisms that keep it correct, security, performance and known limits. Paths are relative to the repository root. For a quick start see the [README](../README.md).

The Elm architecture on the server, on Effect. A page is an Effect UI component (Model, Message, `update`, `view`, Commands, Subscriptions) whose renderer runs in a server session, one per open page. The browser runs Datastar and a small client: it posts the events the view binds and morphs in what changed. What only a browser can do (open a popover, move focus, run a map) runs there as a **Mount**. A part that needs its own state in the browser is an **island**: an Effect UI component that runs in the browser and talks to its page through two Schemas.

hyper-effect needs `effect@4.2.0` with the patch in `patches/effect+4.2.0.patch`, applied by `patch-package` when you run `npm install`. See [The Effect patch](#the-effect-patch).

```sh
npm install
npm run create -- my-app # a new app in apps/my-app (then npm install); see packages/create-hyper-effect
npm start                # Dispatch: builds CSS, serves http://localhost:3000
npm run start:cluster    # the same on every core: a router plus one worker per core
npm test                 # vitest, every workspace
npm run typecheck        # every workspace
npm run check:dispatch   # Chromium, two dispatchers, random 0–300 ms POST latency
npm run check:restart    # kills and restarts the server under an open page
npm run check:browser    # the original greeter spike (/greeter)
npm run start:admin      # the catalog admin on http://localhost:3200
npm run check:admin      # Chromium: two editors and a viewer against the admin
npm run check:cluster    # two Dispatch nodes behind a load balancer, one killed mid-session
npm run check:inputs     # IME composition, autofill and change-only fills on a morphing page (needs npm start)
npm run db:start         # a throwaway Postgres in Docker; prints DATABASE_URL
npm run check:admin-nodes  # two admin processes on one Postgres: live changes, images, conflicts, failover
npm run perf:load -- 200 1 15   # load test: pages, changes per second, seconds
```

`check:admin-nodes` and the load test still need to be rerun on Effect UI. See [the porting plan](../prototypes/effect-ui/PORT-PLAN.md).

Running it behind a proxy, on several machines, with compression and Postgres: [docs/deployment.md](deployment.md).

## Packages

| Workspace | What it is |
|---|---|
| [`packages/core`](../packages/core) (`@hyper-effect/core`) | Pages (`page`, `layer`), the session runtime, the browser client (`@hyper-effect/core/client`), navigation, the page host, security, snapshot stores, metrics. Test helpers at `@hyper-effect/core/testing`. |
| [`packages/island`](../packages/island) (`@hyper-effect/island`) | Islands: `make` (a Mount that runs a component in the browser) and `view`. |
| [`packages/jellyware`](../packages/jellyware) (`@hyper-effect/jellyware`) | Extensions that are loaded, swapped and unloaded while an app runs; see [docs/jellyware](jellyware/README.md). |
| [`packages/create-hyper-effect`](../packages/create-hyper-effect) | `npm run create -- <name>`: a new app from the template (sign-in, live page, form, tests, browser check). |
| `apps/*` | Apps generated with `create-hyper-effect`; `apps/starter` is the template as generated. `apps/linear-clone` is a Linear clone. |
| [`.claude/skills/hyper-effect`](../.claude/skills/hyper-effect/SKILL.md) | The agent skill: architecture, rules, workflow, API map, patterns with references, pitfalls. |
| [`examples/dispatch`](../examples/dispatch) | The demo below, with crease components copied in (`src/crease`), and the browser checks and load test as scripts. |
| [`examples/admin`](../examples/admin) | A catalog admin: sign-in with roles, search, filters, sorting and pagination synced to the URL, image uploads, edit conflicts, live updates. |
| [`examples/jellyware`](../examples/jellyware) | The Linear clone with extensions. |
| `tools/crease` | `copy-effect-ui.mjs` copies crease components into an app; `drift.mjs` (`check:crease`) compares the copies with creaseui. |
| `tools/perf`, `tools/cluster`, `tools/net`, `tools/postgres` | Load and profile scripts, a load balancer and the cluster checks, nginx and a bad-network proxy, a throwaway Postgres. |

All packages are TypeScript sources run with `tsx`, and share one copy of `effect`.

## The demo: Dispatch

Field incidents around Munich, worked on by several dispatchers at once. Open http://localhost:3000 in two browsers (or a normal and a private window), sign in with two names, and try:

- **Select** an incident in the list and watch the map focus it. Click a marker on the map and the list selects it.
- **Filter** with the status toggle group (a crease component, rendered on the server). **Search** as you type.
- **Report** an incident: submit empty to see Schema validation messages, type a title, click the map to place it, then press Enter.
- **Take, resolve, comment** in one window and watch the other update: list, map markers, activity feed, comment thread, and who is "on duty".
- **Restart the server** while a page is open. The page reconnects and keeps its selection and half-typed draft.
- **Sign out** with two tabs open. The other tab is sent to sign in at its next click.

| Path | Page |
|---|---|
| `/` | `src/app/dispatch/board.ts`: list, filter, search, report form, activity, map |
| `/incidents/:id` | `src/app/dispatch/incident.ts`: details, live comments, read-only map (404 for unknown ids) |
| `/login`, `/logout` | `src/app/dispatch/auth.ts`: plain routes; a signed, HttpOnly cookie carries the name |
| `/greeter` | `src/app/greeter.ts`: the first spike (public) |

Paths are relative to `examples/dispatch`. The shared state (`IncidentStore`, `Presence`) lives in `src/app/dispatch/store.ts`. In production that would be a database plus a change feed; the pages would not change.

## Where code runs

| | Runs in | Use for | In the demo |
|---|---|---|---|
| **View** | server, rendered per change | markup and the events it binds | crease button, card, badge, input, toggle group |
| **Mount** | browser, on an element the server rendered | what needs the element: positioning, focus traps, measuring, a third-party library | the kit's popovers and dialogs, crease's MapLibre map |
| **Island** | browser, a whole component | state that changes faster than a round trip: a chart under the pointer | jellyware's charts and maps |

- A component renders on the server; its Mounts run in the browser. The kit's components (`effect/ui/kit`) come with their Mounts, and crease's components build on them, so a styled dialog, menu or select keeps its update on the server and its focus handling in the browser.
- A Mount posts its results to the session (a viewport after a pan, a selection), and `Mount.map` turns them into Messages. A result mapped to `Component.noop` posts nothing.
- A Mount must be in the page's client bundle (see [The client bundle](#the-client-bundle)).
- Prefer the view. Reach for a Mount when the browser must act before the server could answer, and for an island when a part has its own state that the server doesn't need to know.

## How it fits together

```
GET /                     props(request) (Effect: URL, params, cookies, headers, visitor, store)
                          → the component renders on the server → full HTML, readable without JS;
                          a session is created and snapshotted
GET /_hyper/<p>/s/:id/stream
                          the client opens it once it has started; the whole page first, then
                          every change as a morph of the elements that changed
POST /_hyper/<p>/s/:id    batches of events, in order; the session applies them, update runs,
                          Commands fork, the stream sends what changed and acknowledges the batch
```

### What the browser posts

The browser posts events, never Messages. Each element that has handlers carries its node id (`data-eui-n`) and the events it handles (`data-eui-on`). The client sends batches `{ i, b }`: `i` numbers the batch, and `b` holds
- element events `{ n, e, p }` (node, event, payload);
- Mount results `{ m, r }`;
- document and window listener events `{ l, p }` (the ones a Subscription asked for).

On the server:
- An event whose payload does not have the shape Effect UI's browser host builds for that event is dropped (`packages/core/src/payloads.ts`).
- An event the element has no handler for is ignored. A page can only trigger what its view binds.
- The handler then turns the payload into a Message, as it would in the browser.

### What travels back

The session's host (`packages/core/src/remote-host.ts`) keeps the page as a small node tree. After each change it sends only the parts that changed:
- **Morphs:** each changed part goes under the nearest element the browser can already find, as its own morph.
- **Attribute lists:** an element whose own attributes changed gets just those.
- **Commands:** focus, `scrollIntoView`, `select` and `requestSubmit` follow the patch as a `datastar-eui-commands` event, together with the title, navigation and the acknowledgement of the last batch.

### Uploads

A file input's `change` and a drop target's `drop` work on the server:
- **Upload:** the client posts the batch as multipart, in order with the page's other events.
- **Handling:** the files reach `update` as web `File`s, as in the browser. A Command reads or stores them.
- **Limits:** `limits.maxUploadBytes` (10 MB) and `maxUploadFiles` (10) per upload. Uploads count against the event rate and go through the same owner, origin and principal checks. A batch that names a file it does not carry is refused.
- **Model:** keep a reference in the Model (an id in your storage), not the `File`: Models are snapshotted as JSON.

`examples/admin` uploads product images both ways.

### Keyboard and browser effects

```ts
// page-wide shortcuts: a Subscription on the document's keydown
const keys = HtmlSubscription.keySequences([
  { key: 'c', message: Message.PressedCreate() },
  { keys: ['g', 'm'], message: Message.PressedGoToMine() },
  { key: 'k', mod: true, whileTyping: true, message: Message.PressedPalette() },
])

// focus: a Command with a ref the view puts on the element
$.run(HtmlCommand.focus(TaskTitle, () => Message.CompletedFocus()))
```

- **Shortcuts:** the document listener runs in the browser and posts only the keys a Subscription asked for. `apps/linear-clone/src/app/shortcuts` is a full table with sequences.
- **Commands the browser performs:** `HtmlCommand.focus`, `scrollIntoView`, `select` and `requestSubmit` run after the patch they belong to.
- **Keys wait for focus:** after a key press or click, until the page settles, the client holds keys on non-editable elements and replays them on the element that has focus once the answer arrived. Otherwise a key pressed right after `j` would go to the old row. Typing into a field is never held, and a held key is let go after a second.
- **Typed values stay the browser's:** a field's value is the user's until the stream acknowledges the batch that carried the typing. Only then does the server's value apply again (to clear a field after a save, for example).
- **Before the answer:** when the browser must react before the server could answer (J/K moving a selection), write a Mount. `apps/linear-clone/src/app/view/selection.ts` moves the selection at once and tells the server.

### Navigation

- **Moving the browser:** `PushUrl`, `ReplaceUrl` and `LoadUrl` are Commands from `@hyper-effect/core`, provided by every session: `$.run(ReplaceUrl.make({ url }))`. The admin keeps its filters and page number in the URL this way.
- **Several URLs, one page:** a page can serve several paths (`path`, `paths`). With `onUrlChange`, a link or back/forward to one of them gives the page new props instead of a page load.
- **Moving between pages:** `softNavigation` names other hyper-effect pages the browser moves to without a page load: the body is swapped, the stream ends, and the new page starts its own.
- **Prefetch:** `prefetch` names URL patterns the browser prefetches when the pointer rests on a link (speculation rules). A prefetch renders the page once with `HtmlServer.renderToHtml`, with no session and no Commands; the session starts when the link is followed.

### Islands

```ts
// chart-contract.ts, shared by the page and the client entry
export const Chart = Island.make('app-chart', {
  Props: ChartProps,
  Event: ChartEvent,
  component: () => import('./chart.client').then(module => module.Chart),
})

// in the page's view: props go in, events come back as Messages
Island.view(h, Chart, { id: 'done-per-day', props, onEvent: event => Message.ClickedDay({ x: event.x }) })

// src/client.ts
start(Kit, Charts)
```

- **What it is:** `Island.make` is a Mount that runs an Effect UI component in the browser (`BrowserHost.mountEffect`). The component is an `Html.component` with `props` and `events`, loaded as its own chunk when the island first mounts.
- **Props:** a morph that changes them reaches the running component through `setProps`.
- **Events:** what the component emits is posted as the Mount's result and decoded on the server with the Event Schema. Without `onEvent` the browser sends none.
- **Morphs:** the component's DOM sits in a child the morphs leave alone.

`examples/jellyware/src/app/widgets` has a chart and a map. Jellyware's extensions have islands of their own, which run in a sandboxed frame without network: see [docs/jellyware](jellyware/README.md).

### The client bundle

Each page loads one client bundle, built with esbuild when the server starts and served under `/_hyper/client/` with content hashes. Its entry (`client: { entry }` in the options) imports the kit and the app's own Mounts and islands, then calls `start(...modules)`:

```ts
// examples/dispatch/src/client.ts
import * as Kit from 'effect/ui/kit'
import { start } from '@hyper-effect/core/client'
import * as Map from '@/crease/behaviors/map'

start(Kit, Map)
```

- **Default:** without an entry, the bundle holds the whole kit.
- **Code splitting:** a Mount that imports a large library dynamically (MapLibre) loads it only when it runs.
- **Vite conventions:** the build understands `?worker&url` and CSS imports, as the crease map uses them.
- **Built elsewhere:** `client: { path }` loads a client built and served by another process. Jellyware's extensions use this, since their processes cannot run esbuild.

### The Effect patch

`patches/effect+4.2.0.patch` changes two things in `effect@4.2.0`:

- **A registry of Mounts by name.** The server renders a Mount as data on an element (`data-eui-mount`: its name and arguments), and the browser has to find the Mount definition from that name. Effect UI 4.2 has no such lookup, so the patch makes every Mount definition register itself under its name when its module loads (`Mount.js`). It also hands a host that runs Mounts elsewhere the stream of the Mount's changed arguments, so the server can send new arguments to a Mount running in the browser (`internal/mountRun.js`).
- **A fix to the kit Menu.** A menu with `highlightItemOnHover: false` still bound `pointerenter` and `pointerleave` on its items. The handlers return nothing, so in a browser that costs nothing; through a server every hover became a post (`kit/Menu.js` and its source).

The root `postinstall` applies the patch with `patch-package`. `create-hyper-effect` copies the patch and adds a `postinstall` for standalone apps. Apps assembled directly from the packages must apply it to their installed copy of Effect.

### Framework files

| File | Role |
|---|---|
| `packages/core/src/page.ts` | `page`, `Page`: name, component, effectful `props(request)`, `onUrlChange`, `onEvent`; `PageContext`, `Navigation`, `PushUrl`, `ReplaceUrl`, `LoadUrl`; `PageNotFound`, `PageRedirect` |
| `packages/core/src/session.ts` | A session: the component mounted on the remote host, batches applied in order, snapshots and restore; `preview` for prefetches |
| `packages/core/src/remote-host.ts` | Effect UI's renderer host on the server: the node tree, events, Mounts, listeners, and what each change sends |
| `packages/core/src/payloads.ts` | What the browser may post, checked per event kind |
| `packages/core/src/server.ts` | `layer(page, options)`: page, stream and event routes; snapshots; visitor cookie and principal; limits; prefetch |
| `packages/core/src/client/index.ts`, `client/page.ts` | The browser half: Datastar plugins that run Effect UI's browser host on server-rendered elements, ordered posts, held keys, navigation |
| `packages/core/src/client-build.ts` | The client bundle, built with esbuild |
| `packages/core/src/page-host.ts` | `PageHost`: pages mounted and unmounted while the server runs |
| `packages/core/src/restore.ts` | Effect UI's internal hydration state, to start a session from a snapshot |
| `packages/core/src/security.ts` | Content-Security-Policy, sealed snapshots, client address and host behind proxies, token buckets |
| `packages/core/src/file-store.ts`, `sql-store.ts` | Snapshot stores |
| `packages/core/src/streams.ts` | `sampleLatest`: throttle high-churn shared feeds; `memoizeLast`: one Message per change of a shared feed |
| `packages/core/src/metrics.ts` | Render, patch, session, memory and event-loop metrics; CPU profiles (`metricsRoutes`, opt-in) |
| `packages/island/src/index.ts` | `make` and `view` |

## Correctness mechanisms

- **Only bound events.** The browser names a node and an event. The server checks the payload's shape and that the node has a handler for that event, and only then runs the handler. A page cannot invent Messages.
- **Ordered, exactly once.** Every batch carries its number. The session applies batches in order and answers a retried batch again without applying it twice, also after a restart (`packages/core/test/delivery.test.ts`).
- **Answered means stored.** An event is answered only once its batch is applied and in the snapshot store (`durableEvents`, on by default). Batches arriving together share one write. So when a process dies, every event its page was told about is in the snapshot, and the client retries the others on the process that takes over (`packages/core/test/failover.test.ts`).
- **No lost keystrokes.** Typing that is still on its way travels in order with the click or Enter that follows it.
- **Morph versus typing.** A field's value stays the user's while their typing is unacknowledged. A change that arrives without an `input` event (a password manager's fill) is preceded by a synthetic `input`, because the kit's fields listen to `input`.
- **Sessions survive restarts.** A snapshot holds every component's Model (Schema-encoded, sealed when a secret is set) and the position of the last batch, so a restored session neither re-applies retried batches nor loses its place. `fileStore` replaces each file whole, so a process killed mid-write never leaves a snapshot that cannot be read. An unknown session restores from its snapshot, or else from its page URL.
- **Shutdown:** a draining server takes each session's snapshot, stops its Commands, then writes it.
- **Connection.** `PageContext.connected` tells whether a browser is connected, so Subscriptions can depend on it. Presence is a Subscription on it, and leaves when the tab closes, not when the session expires.
- **Pending feedback.** When the server takes longer than 150 ms, a thin progress bar appears (`html[data-hyper-pending]`).

## Security

Every session request must come from the browser that opened the page, acting for the same user, and must be sent by Datastar:

- **Session binding:** sessions are bound to the visitor cookie and to the request's principal (`Options.principal`, such as the user in a verified session cookie). Snapshots record both. A request for another principal (signed out, switched accounts) closes the session and reloads the page.
- **Auth in props:** `props` sees the request's cookies and headers, and fails with `PageRedirect` to send the browser to a login page.
- **Request checks:** session requests require the `Datastar-Request` header and are refused when the browser marks them cross-site. Posts also pass an Origin check, which is proxy-aware with `trustProxy`.
- **Content-Security-Policy:** on by default, with a per-response nonce. `script-src` holds `'self'`, the nonce and `'unsafe-eval'` (Datastar). Add the app's own sources with `contentSecurityPolicy.directives`. The Datastar bundle is pinned with Subresource Integrity.
- **Limits** (all configurable, `Options.limits`): bodies of 64 kB and 64 events per batch, 20 events/s per session (burst 40), 5 pages/s per client address (burst 50), 16 sessions per visitor, 20,000 per page. Pages whose stream never connects are dropped after 30 s.
- **Snapshots:** they expire after `snapshotTtl` (1 day). With `snapshotSecret` they are sealed with AES-256-GCM and bound to their session id; a list of secrets allows rotation.
- **Id checks:** session ids are checked before any lookup or store access.
- **Escaping:** the server's serializer escapes all text and attributes and blocks `javascript:` URLs; user content never enters a Datastar expression.

```ts
Hyper.layer(board, {
  path: '/',
  principal: ({ cookies }) => Effect.succeed(verifiedUser(cookies)),
  contentSecurityPolicy: { directives: { 'connect-src': ['https://tiles.openfreemap.org'] } },
  snapshotSecret: Redacted.make(process.env.SNAPSHOT_SECRET),
  trustProxy: 1, // one reverse proxy in front
})
```

The attack suites run in `npm test`:
- `packages/core/test/security.test.ts`: sessions from another browser, cross-site posts, oversized bodies and batches, floods, malformed ids, markup injection, Datastar attribute collisions.
- `packages/core/test/hardening.test.ts`: principals, redirects, the policy, caching, page limits, sealed and expiring snapshots, proxies.
- `examples/dispatch/test/security.test.ts`: every Dispatch page, and what a page accepts from the browser.

## Performance

Every open page renders on every change it depends on, so cost grows with pages × changes. The measurements in [docs/performance.md](performance.md) were taken on the Foldkit version and have not been repeated on Effect UI. What is in place:
- each change sends only the parts of the page that changed (morphs per element, attribute lists);
- several cores: a router sends each session's requests to the worker named in its id (`Options.node`, `nodeOfPath`);
- `memoizeLast`: Messages built once per change of a shared feed, not once per session;
- `sampleLatest` for high-churn feeds such as presence;
- optional per-stream gzip (`compression`).

## Known limits

- **The Effect patch.** Core needs it; see [The Effect patch](#the-effect-patch).
- **Snapshots hold every Model.** The Foldkit version could snapshot a chosen part of a page's state; now a session's whole Model is written after each change.
- **Every Mount result is a post.** A Mount that reports often (a map's `moveend`) posts each time, even when the page ignores it. Map results the page doesn't need to `Component.noop`.
- **A soft navigation to a page with another client bundle** starts a second client.
- **Document shortcuts cannot cancel the browser's default.** The keydown reaches the session after the browser has acted. A key whose default must not happen goes on an element: `.on('keydown', handler, { preventDefault: true })`.
- **`Page.onEvent` runs without the page's services,** although its type allows them.
- **Uploads are buffered in memory** (bounded by the upload limit per request) and report no progress.
- **Island Schemas should be JSON-plain.** Props and events travel as JSON.
- **Multi-node.** Snapshots make sessions portable, but two processes must not serve one session at once.
  - Route per session: `Options.node` puts the process's name into session ids, and `nodeOfPath` reads it back; `examples/dispatch/src/cluster.ts` is such a router for one machine.
  - Commands in flight die with their process. Make such effects idempotent, or record the intent in the Model.
  - App state shared across processes (a database and change feed) is the app's job. The admin on Postgres is the reference (`DATABASE_URL`, LISTEN/NOTIFY).
- **`'unsafe-eval'`.** Datastar evaluates its expressions with `Function`; the policy keeps it until Datastar offers a CSP-safe mode.
- **Not tested:** Safari and mobile browsers, Caddy, HTTP/3, Redis (see [docs/deployment.md](deployment.md#not-verified-yet)).
- **Unstable foundations.** Effect UI is marked unstable in Effect 4.2, and Datastar's wire format may change.
