# Porting hyper-effect from Foldkit to Effect UI

Phase 1 (this prototype) showed the design works: Effect UI's renderer per session on a server host, Datastar morphs and SSE, kit mounts in the browser. Phase 2 ports the framework and every app, then compares the repository's checks before and after.

## Decisions

- **Effect 4.2, no Foldkit.** The whole workspace moves to `effect@4.2.0` in one step: `foldkit` and `@foldkit/ui` peer on `effect ~4.1.0`. Foldkit is not supported afterwards.
- **A page is an Effect UI root component.** `Program` (name, Model, ClientMessage, flags, init, update, view, subscriptions) becomes:

  ```ts
  Hyper.page({
    name: 'board',
    component: Board,                       // Html.component(...).make(...)
    props: request => Effect<Props, PageNotFound | PageRedirect, R>,  // was flags
    onEvent?: event => Effect<void, never, R>,  // root events
    onUrlChange?: request => Effect<Props, PageNotFound | PageRedirect, R>,  // same session, new props
  })
  ```

  Commands, Subscriptions and data are Effect UI's own: `Command.Service`, `HtmlSubscription`, queries. The component's `Component.provide` and the page layer supply services.
- **No ClientMessage list.** The browser no longer sends Messages. It sends events for element ids that exist in the session's current tree, and only handlers bound in the view can fire. Payloads are validated per event kind before dispatch.
- **Shared state.** `shared` (one render shared by many sessions) goes. A shared store reaches sessions as a stream query (`Query.StreamService`) or as root props. Each session renders its own tree; the host sends only what changed.
- **Regions go.** The remote host sends changed subtrees on its own.
- **Client commands go.** Focus, scroll and select are `Html.Host` commands, sent as `datastar-eui-commands`.
- **Islands become mounts.** A Foldkit island (the Dispatch map) becomes a `Mount.makeStream` that runs in the browser. Each app builds one client bundle: the hyper-effect client plus the kit and the app's own mounts. That bundle replaces the islands bundle.
- **Keys.** `keyBindings` becomes `HtmlSubscription.keySequences`, through the document-listener channel.
- **Local effects go.** Popups, menus and dialogs are kit components with their own mounts.
- **Snapshots.** A `MessageLog` sink keeps each instance's Model; a snapshot is `{ path: encoded Model }`. Restore mounts with `hydrateRun.hydrating(state)` (deep import, upstream ask). Encryption, TTL, durable events and the stores stay as they are.
- **Events in order.** The browser posts batches with a sequence number. Batches are applied in order, a repeat is dropped, and the ack travels on the stream. This replaces the per-event `q`. A durable event is answered once its snapshot is stored, as now.
- **The crease components** come from the crease Effect UI registry (`@crease-effect/effect-*`, crease repo `effect-ui/`), not the Foldkit copies.

## What stays in packages/core

`server.ts` routes and policy (page GET, stream, event and upload POSTs, visitor cookie, principal, limits, CSP and nonces, compression, nodes, prefetch, soft navigation, metrics, Datastar route), `security.ts`, `file-store.ts`, `sql-store.ts`, `compression.ts`, `metrics.ts`, `page-host.ts`, `layers.ts`, `streams.ts`, `deps.ts`.

## What is replaced

| Now | After |
|---|---|
| `program.ts` `Program` | `page.ts` `Page` (above) |
| `session.ts` (Foldkit loop, handler tables, regions) | session over `Renderer.mount` on the remote host |
| `binding.ts`, `builder.ts` | the remote host's `data-eui-*` attributes |
| `region.ts`, `shared.ts` | gone |
| `client-commands.ts`, `local.ts` | gone (`Html.Host` commands, kit mounts) |
| `keys.ts` | gone (`HtmlSubscription.keySequences`) |
| `foldkit-internal.ts` | gone (the host serializes) |
| inline `CLIENT_SCRIPT` | `client.ts` bundle, built per app with its mounts; navigation, soft navigation, stylesheet changes and reconnects ported from the inline script |
| `testing.ts` (`foldkit/test`) | `effect/ui/testing` Stories and Scenes, plus the HTTP helpers |
| `@hyper-effect/island` | gone, or a thin helper to build the client bundle |

## Order

1. Baseline: run every check on the Foldkit version and keep the output (see below).
2. Core: the session and the client on the prototype's host. Then `server.ts` adapted to the new session.
3. Dispatch, since it has the most checks (dispatch, browser, inputs, restart). Compare.
4. Greeter, admin, starter, linear-clone, the jellyware package and example, create-hyper-effect: one at a time or in parallel once the core API holds.
5. Docs and the hyper-effect skill.

## Baseline (Foldkit, a06edae)

See `baseline/README.md`.

## Progress (2026-12-04, worktree `hyper-effect-port`, branch `effect-ui-port`, uncommitted)

Done:
- Workspace on `effect@4.2.0`, Foldkit removed, patch applied through `patch-package` at the root; `npm install` passes.
- `packages/core/src`: `remote-host.ts` (adds the title through the host's `head`, page commands and several flush listeners), `session.ts` (new), `page.ts` (`Page`, `PageContext`, `Navigation`), `payloads.ts` (checks each posted event's payload against its event kind), `client/index.ts` and `client/page.ts` (the prototype's client plus navigation, soft navigation, stylesheets and the pending bar from the old inline script), `client/default.ts`, `client-build.ts` (esbuild at start-up, served at `/_hyper/client-<hash>.js`, deduplicated per router), `server.ts` adapted (snapshots: url, state and position; batches as JSON or multipart with files; `/nav` sets props), `testing.ts` (`postBatch`, `nodeOf`, `payloads`), `index.ts`, `page-host.ts`.
- Removed: binding, builder, region, shared, client-commands, local, keys, foldkit-internal, intake, program, file-reader, deps.
- `tsc` passes for `packages/core/src`. Core's tests (`packages/core/test`) are not ported yet.

- `client-build.ts` splits code: every file of a client is served under `/_hyper/client/<name>-<hash>` by one shared route. It understands Vite's `?worker&url` and CSS imports, which the crease map uses. MapLibre loads only when a map mounts.
- The client opens the page's stream itself (`data-hyper-stream`): after `start()` has registered its plugins and after the page's `load` event, as Datastar did with the server's `data-init`. Before that, Datastar opened it at once, and on a cold server a click right after the stream opened was lost.
- The stream retries on HTTP errors too (`retry: 'error'`). Effect's Node server answers 503 while it listens but has no handler yet, and with esbuild at start-up that lasts a second or two. A page that reconnected in that window stopped for good.
- A `change` that brings a value no `input` reported (a fill by a password manager or older autofill) is preceded by a synthetic `input`, because kit fields listen to `input` only.
- `Hyper.layer`'s requirements exclude `PageContext` and `Navigation` (`PageServices<R>`): every session provides them itself.
- `tools/crease/copy-effect-ui.mjs` copies crease Effect UI components and the files they import into an app.
- Dispatch is ported. Pages: `board.ts`, `incident.ts`, `greeter.ts`, `layout.ts`. `map.ts` wraps the crease map in an `incident-map` element. `commands.ts` holds the store Commands as `Command.Service`s. `client.ts` is the client entry, the kit plus the crease map's mount. Islands, Vite, the Foldkit `ui/` and `lib/` copies and `@hyper-effect/island` are gone.
- `PushUrl`, `ReplaceUrl` and `LoadUrl` are `Command.Service`s in core, which each session provides through its `Navigation`: `$.run(ReplaceUrl.make({ url }))`.
- Admin is ported: `list.ts`, `edit.ts` and `layout.ts`, with `products/commands.ts` (`LoadPage`, `LoadCurrent`, `StoreImage`, `SaveProduct`, `DeleteProduct`) and crease Effect UI components. Uploads go through the file input's `change` and a `dropTarget`.
- Checks against the baseline (all on fresh servers, final client):
  - `check:admin`: 24/24, unchanged check.
  - `check:dispatch`: 24/24, three runs in a row.
  - `check:inputs`: 6/6.
  - `check:restart`: 4/4.
  - `check:browser`: the same lines, with 36 posts instead of 12 (see below).

- The starter is ported: one `TaskList` component with `Command.Service`s and crease Card, Input and Button. `check`: 11/11 (baseline 11/11). Its unit tests are ported: 4/4.
- Linear-clone is ported: `issues/page.ts` (`IssueList`, with `onUrlChange`), `issue/page.ts` (`IssuePage`), `commands.ts`, the shortcut table on `HtmlSubscription.keySequences`, and J/K as a Mount (`view/selection.ts`) that moves the selection in the browser and tells the server. Drag and drop uses `.draggable` and `.dropTarget`. `check`: 53/53 (baseline 53/53), two runs in a row.
- Fixes to core's client found by linear-clone:
  - All attribute patches of one morph make one commit (a microtask), so the host opens the popovers and dialogs of a change in document order.
  - Styles merge: on an element whose `style` is preserved (it has a mount), the server's declarations are applied and the ones it dropped are removed, and the browser's own declarations stay. Before, the Menu positioner kept `pointer-events: none` after it opened, and the menu could not be clicked.
  - Mount fibers resume on microtasks instead of macrotasks. The J/K Mount then posts the new selection before the browser handles the next key, so `j` then `s` reaches the server in that order.
- Fix to Effect UI's kit (in the patch): a Menu with `highlightItemOnHover: false` binds no `pointerenter` and `pointerleave` on its items. The handlers returned nothing, but a remote host posted each event.
- After these changes all checks were run again on fresh servers: dispatch 24/24, inputs 6/6, admin 24/24, restart 4/4 (once 3/4 while the other servers were busy: its last step waits 5 s; 3/3 alone), browser unchanged.

- Tests ported (counts: Foldkit, then Effect UI):
  - Core: 95 pass, 3 skipped (the SQL store without a database). Removed with their modules: builder, deps, intake, keys, local, region, shared-region, snapshot-deps, failover-protocol, protocol-simulation.
  - Dispatch: crease 2 → 3, render 1 → 2, security 2 → 5. Admin: list 6, edit 8. Linear-clone: 25 → 27. Starter: 4/4.
  - Jellyware package: 40 → 44. Jellyware example: 84 → 97 (issues and issue 31 → 34, workshop 17 → 19, widgets 9 → 9, extensions 13 → 18 (triage has tests now), import rules 14 → 17).
- Core bugs the ported tests found, fixed:
  - A multipart batch naming a file it doesn't carry is refused with 400 (it failed the request before).
  - A prefetch renders with `HtmlServer.renderToHtml` (`Session.preview`): no session, no Commands, no Subscriptions. Its markup has no node ids; the stream sends the whole page when the followed page opens it. Before, a prefetch mounted the component and ran its `init` Commands for a link that may never be followed.
  - `drain` takes the snapshot, closes the session (its Commands stop), then writes. Before, a Command could finish while the write was in progress.
  - `page()` infers the component's Message type, so a component with `message: Schema.Never` makes a page (`test/static-page.test.ts`).
- `@hyper-effect/island` is an Effect UI component in the browser: `Island.make(name, { Props, Event, component: () => import(...) })` is a `Mount` that runs the component with `BrowserHost.mountEffect`, passes new props with `setProps` and posts its events. `Island.view(h, island, { id, props, onEvent? })` renders it. Vite and the islands bundle are gone; the app's client entry registers the islands.
- Jellyware package: extension islands are Effect UI components in the sandboxed frame (`runIsland(spec, Component)`, `islandView`), and the page gets one generic `IslandFrame` Mount (`@hyper-effect/jellyware/island-host`). `imports.ts` has `EFFECT_UI_IMPORTS`. The frame loads `src` only under `/_jellyware/islands/`.
- Core for jellyware's isolated extensions:
  - `client: { path }` loads a client built and served elsewhere, and `clientPath(options)` builds one and gives its URL. An extension's process can't run esbuild, so it asks the server (`pages.client`). The server decides which client (`isolation.pageClient`, the app's own in the example); the process has no say, so it can't have the server bundle and serve a file of its choosing.
  - The `hydrateRun` import is in its own module, `restore.ts`, which the extension bundle replaces with a static import.
- Jellyware example: the issue pages (with sidebar entries, badges, palette entries and issue cards from extensions as Subscriptions), the workshop (`workshop/commands.ts`, one `Html.component`), the chart and map widgets, the shell and `main.ts` are ported. `check.mjs` (the same script as linear-clone's): 53/53 (baseline 53/53).
- Jellyware's eight extensions are ported (pages are `page(...)` from `@hyper-effect/core`, their Commands `Command.Service`s provided at mount; the calendar island is an Effect UI component in the frame). The import rules allow Effect UI instead of Foldkit, and the agent's guide text describes Effect UI. `check-extensions.mjs` with `JELLYWARE_AGENT=script` set for the server and the check: 110/110. The baseline's 88/88 skipped the 22 checks of changes by prompt, because the check itself also needs the variable; on Foldkit they would have failed too (next item).
- Fix in the jellyware package, found by that section: the staged typecheck looked for type packages in the app's own `node_modules` only, and a workspace hoists them to the root ("Cannot find type definition file for 'node'"). It now looks in every `node_modules` up to the root.
- `islandView` renders a `jellyware-island` element again (the check finds islands by it).
- create-hyper-effect: the template is the ported starter with `{{name}}` and `{{title}}` (Foldkit `ui/` and `lib/` copies gone, crease Effect UI components in `src/crease`). An app generated in the monorepo typechecks, passes its 4 tests and its check (11/11).

Changes to the checks, and why:
- Linear-clone `check.mjs`:
  - It waits for `[data-eui-listen*="keydown"]` (the document shortcuts are live) instead of Foldkit's `#hyper-keys`.
  - The shortcuts dialog is the kit's `role=dialog` popup, not a native `<dialog>`: open means `#shortcuts-help[data-open]`, closed means it is gone.
  - The kit keeps a closed menu in the page as a hidden popover. Closed means no visible `[role=menu]`.
  - Before counting posts while hovering the menu, it waits 400 ms: the kit menu reports its own opening (first frame, end of the transition, the release delay).
- Jellyware's `check.mjs` is linear-clone's, as before the port.
- `check-extensions.mjs`: the line it rewrites to add a Tailwind class is in Effect UI's view syntax now (`h.h1.class(...)`).
- `input-check.mjs`: the background churn posted forged Foldkit messages, which the new protocol can't express. It now clicks Take it, Resolve and Reopen on the second dispatcher's page.
- `dispatch-check.mjs`: before signing out, it waits for the second tab's map to load. The map now reports `MapLoaded` to the server. That post arrived after the sign-out and sent the tab to sign in before the check's own click, which is right, but the check then found no row to click.

Open:
- Every Model change of a board session is snapshotted, incidents included. The Foldkit version snapshotted only the dispatcher's own state (`snapshotDeps`). Idea: live props, a stream of props from the page, kept out of the snapshot.
- The map's viewport is in the server's Model (`MovedMap` on each `moveend`). If the user pans again while the answer is in flight, the map can jump back once. The Foldkit island kept the viewport in the browser.
- Every map report (`MapLoaded`, each `moveend`) is a POST, even those the page ignores.
- The default client bundle (the whole kit) is about 340 KB gzipped.
- A soft navigation to a page with another client bundle would start a second client.
- Dispatch's `cluster.ts` typechecks but has not been run.
- An app generated outside the monorepo gets plain `effect@4.2.0`, without the patch core needs (the mount registry, the kit Menu fix). Until the patch is upstream, a release would have to ship it (patch-package and a `postinstall` in the template).
- Dispatch imports `parse5` without declaring it. Admin's `auth.ts` comment still names Foldkit's `ClientMessage`.
- An island bundle of a jellyware extension is about 165 KB gzipped (Foldkit: about 100 KB).
- The workshop snapshots its whole Model, the open settings form included (Foldkit's `snapshotDeps` saved `editing` too).
- Effect UI's own Router (routes, `Router.patchSearch`, a `History`) could replace `onUrlChange` and the navigation Commands: a `History` per session backed by page commands and `/nav`.
- `Page.onEvent` runs without the page's services.

Done after the apps:
- Docs: the root README, docs/guide.md, docs/jellyware, docs/releasing.md and the hyper-effect skill.
- Lint: no errors. Typecheck clean; root `vitest run` 291 passed, 3 skipped.
- `check:crease` (tools/crease/drift.mjs) compares `src/crease/**` with creaseui's `effect-ui/src` (106 copies, 106 identical). The Latest Foldkit workflow and its script are removed.

Not run again on Effect UI: `check:cluster`, `check:admin-nodes`, the SQL store tests, the load test. `check:pack` fails on Windows without admin (symlink EPERM); CI runs it on Linux. `check:compat` still renders crease's Foldkit demos and is obsolete.
