# Pitfalls

Each of these broke something in hyper-effect's port to Effect UI, or follows from how the code works. Symptom first, then the fix.

## Setup

- **"hyper-effect: the mount registry is missing; is the effect patch applied?"** in the browser console. Core needs `effect@4.2.1` with `patches/effect+4.2.1.patch` (a registry of Mounts by name). The monorepo applies it with `patch-package` in `postinstall`. An app generated outside the monorepo gets plain `effect@4.2.1` and needs the patch too, until it is upstream. On `effect@4.2.0`, mounts in the browser miss argument changes and kit menus post every hover: update to 4.2.1.
- **"Layer ... is not assignable to ... never" at `Layer.launch`,** with a page of types. A part of the composition still needs a service, often a `Command.Service` whose layer is not provided. Wrap parts with `provided(...)` from `@hyper-effect/core`: the error moves to the part that needs it and names the service.
- **A route whose handler uses a service leaves `Request<"Requires", S>`,** which no layer provides. Read the service while building the route: `Layer.unwrap(S.use(service => Effect.succeed(HttpRouter.add('POST', '/x', handler(service)))))`.

## Views

- **SVG text renders as a text node.** SVG's `<text>` is `h.svgText`; `h.text` makes a text node.
- **`aria-pressed: true` doesn't compile.** `aria-*` values are strings: `'aria-pressed': task.isDone ? 'true' : 'false'`, or `` `${open}` ``.
- **`h.el('incident-map').class(...)` doesn't compile.** `h.el(tag)` is the core builder: no `class`, untyped event payloads. Pass the class through `attrs`: `h.el('incident-map').attrs({ id, class: '...' })`. Use it for custom elements and SVG tags or attributes the vocabulary lacks.
- **An attribute set as a property is missing from the served HTML.** The server renders attributes and the controlled properties (`value`, `checked`, `selected`, `open`, popovers) only. Set `hidden`, `disabled` and `readonly` with `attr`.
- **A click on a row's button also selects the row, or doesn't.** Only the innermost element with a handler for an event gets it; nothing propagates to ancestors' handlers.
- **Tailwind classes missing.** `src/styles.css` scans `src/` for class names. Classes built at runtime (`` `text-${color}` ``) are not found: write full class names, or map values to complete strings.
- **Lists send more than the changed row.** Key rows with `.key(id)`, so an insert or a removal changes one row and not every row after it.

## Events and keys

- **A document shortcut doesn't stop the browser's own action.** `HtmlSubscription.shortcuts` and `keySequences` listen on the document in the browser and post every keydown to the session, which matches it there. By then the browser has acted, so they cannot cancel its default. A key whose default must not happen is bound on an element with `.on('keydown', handler, { preventDefault: true })`.
- **An element's `preventDefault` cancels too much or too little.** The server finds out which keys a keydown handler answers by calling it with arrows, Home, End, PageUp, PageDown, Enter, Space, Escape, Tab, Backspace, Delete and `a`, under every modifier combination. Every printable key follows the answer for `a`. A handler that answers some letters or digits and not others can't be told apart: decide those keys without `preventDefault`, or answer all printable keys alike.
- **Every bound event is a request.** Hover, `pointermove`, a map's `moveend`: each posts to the session, even when update ignores it. Bind only what update needs. On kit menus set `highlightItemOnHover: false`.
- **Double clicks post twice.** Requests are never cancelled. Guard in update: ignore a submit while `isAdding`, and make actions idempotent where it matters.
- **The field doesn't clear after saving.** Set the Model's value to `''`. A view-only reset does nothing, since the value is controlled by the Model.

## Commands and Mounts

- **`$.run` rejects a Command.** A `Command.Service` with a typed error gives an `Unmatched` Command. Handle the error in the body and return it as a result (`success: S.Union([...])`), or declare `error` and map with `Command.match`.
- **`HtmlCommand.measure` gives zeros; `waitForPaint` never answers.** A session has no browser to ask: measuring gives an empty rect, and animation frames and media queries never fire. Do that work in a Mount.
- **A Mount does nothing.** Its module is not in the client entry: the console shows `eui: no mount named <name> with args (...)`. Add it to `start(...)` and set `client: { entry }` in the page's options. The client is built when the server starts: restart after changing a Mount.
- **A Mount's result is trusted.** Mount results reach the server as plain JSON with no Schema check. Check them in `Mount.map` (`S.is(Moved)`) and again in update.
- **The map jumps back once while panning.** State that changes fast in the browser (a viewport) and also lives in the Model round-trips: a pan made while the answer is in flight is overwritten. Keep such state in the Mount and report only what the server needs.
- **`Page.onEvent` fails for lack of a service.** It runs without the page's services. Do the work in a Command, or use only `PageContext`.
- **Effects run twice, or not at all.** Events are applied once, even across retries and process failures. A Command in flight when its process dies is lost and not re-run. Make external effects idempotent (an idempotency key), or record the intent in the Model.

## State and sessions

- **The whole Model is snapshotted.** Every component's Model, kit components included, is encoded after each change and written to the store. Shared data copied into a Model (a board's incidents) is written into every session's snapshot on every change. Keep Models small; there is no way yet to leave a field out.
- **Snapshots fail to encode.** The Model must survive `Schema.toCodecJson(model)`: no `File`s, functions, class instances or Effects. A `File` may travel in a Message; store it with a Command and keep an id.
- **A restored page shows old data.** On restore, `props` runs again but each Model comes from the snapshot, and `init` doesn't run. Data copied from props in `init` is as old as the snapshot. Let the change feed emit the current value first (`SubscriptionRef.changes` does), and don't drop it.
- **A URL change keeps the old state.** With `onUrlChange`, the new props reach the component but `init` doesn't run. Read them in the view (`h.props`), or turn them into a Message with a Subscription keyed on them (linear-clone `urlChanges`).
- **`props` runs more than once:** on every page GET, on restore, and when a session is recreated from its URL. Keep it free of side effects that must happen once.
- **Two layers with the same page `name`** share endpoints and snapshots. Use `paths` for one page at several URLs.
- **Sessions end.** A page without a connection for `idleTimeout` (2 minutes) loses its session; one whose stream never connected goes after 30 seconds. Reopening runs `props` again. Keep durable state in stores.

## Tests

- **A Story step throws while a Command is pending.** Every Command must be resolved before the next message, including focus and navigation: `.resolve(HtmlCommand.Focus, { found: true })`, `.resolve(ReplaceUrl, Component.noop)`. Use `keepPending(Command)` for one meant to stay open.
- **A Story step throws about an unacknowledged event.** Acknowledge what the component emitted with `.emitted(event)` before the next step.
- **`readUntil` returns at once.** The stream's first event is the whole page. Wait for text only your change produces.
- **A browser check finds a closed menu.** The kit keeps a closed menu in the page as a hidden popover, and the kit's dialog is a `role=dialog` popup, not a native `<dialog>`. Check visibility (`[data-open]`), not presence.

## Running

- **Inline scripts or styles don't run.** The Content-Security-Policy allows only nonce'd hyper-effect scripts and the page's `scripts` and `stylesheets`. Add other origins with `contentSecurityPolicy.directives` (dispatch adds the map tiles to `connect-src`).
- **A soft navigation starts a second client.** Pages that soft-navigate to each other should use the same `client`.
- **Behind a proxy, live updates stall or posts get 403.** See `docs/deployment.md`: pass the `Host` header (or set `trustProxy` and `X-Forwarded-Host`).
