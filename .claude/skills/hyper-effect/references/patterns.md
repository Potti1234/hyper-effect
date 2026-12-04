# Patterns, with working references

Every pattern here runs in the hyper-effect repository and is covered by a browser check. Read the referenced file before writing your own, and copy its shape. Paths are relative to the repository root.

## Pages and data

| Need | Reference | Notes |
|---|---|---|
| The smallest complete page | `apps/starter/src/app/tasks/page.ts` | Model, Message, `Command.Service`s with their layer, a Subscription on a store, a shortcut, focus, `head`, `page` |
| Mounting pages | `apps/starter/src/main.ts`, `apps/linear-clone/src/main.ts` | `Hyper.layer(page, { ...options, path })` per page; `Layer.provide(commands)`, the stores and `fileStore` |
| Shared state, live for everyone | `apps/starter/src/app/tasks/store.ts`, `examples/dispatch/src/app/dispatch/store.ts` | A service with a `SubscriptionRef` and `changes` (the current value first, then each new one). Pages subscribe with `Subscription.make`; `memoizeLast` builds the Message once for all sessions |
| The same on Postgres, several processes | `examples/admin/src/app/catalog/postgres.ts` | Writes in a transaction with `pg_notify`; one `LISTEN` per process feeding the change feed |
| A list with search, filters, sorting, pagination | `examples/admin/src/app/products/list.ts`, `catalog/domain.ts` | The query lives in the Model; a `LoadPage` Command; answers to older queries are ignored (`sameQuery`); a change feed only signals, each page loads again |
| In-page state in the address bar | same, `ReplaceUrl` | `props` reads the URL back (`queryFromUrl`); update writes it (`urlForQuery`) |
| A detail page from the URL | `examples/admin/src/app/products/edit.ts` (`/products/:id`), `examples/dispatch/src/app/dispatch/incident.ts` | `request.params['id']` in `props`; `PageNotFound` for unknown ids |
| One page at several URLs, in one session | `apps/linear-clone/src/app/issues/page.ts` (`paths`, `onUrlChange`, `urlChanges`) | `paths` in the options; `onUrlChange` gives new props; a Subscription keyed on `props.url` turns them into a Message |
| Navigate after an action | `examples/admin/src/app/products/edit.ts` (`LoadUrl` after creating) | `$.run(LoadUrl.make({ url }))` |
| Prefetch on hover | `apps/linear-clone/src/main.ts` (`prefetch`) | Renders without a session; the session starts when the link is followed |
| Commands in their own module | `examples/admin/src/app/products/commands.ts`, `examples/dispatch/src/app/dispatch/commands.ts` | Each Command returns its own result; the page maps it with `Command.map`. One `layer` merges them for `main.ts` |

## Forms

| Need | Reference | Notes |
|---|---|---|
| Typed fields | starter `newTaskForm`, admin `edit.ts` (`ChangedField`) | crease `Input` with `props: { value: model.draft }` and `onUpdate: ({ value }) => Message.Changed(...)`; the draft lives in the Model as strings |
| Submit | starter, admin | `h.form.on('submit', Message.Submitted())`; the fields the user typed are posted before the submit, in the same batch |
| Validation with Schema | starter `validateTitle`, admin `catalog/domain.ts` (`validateDraft`, `fieldErrors`) | Validate in update on submit; errors keyed by field name, shown next to the field (`description`, `invalid`) |
| Clear the form after saving | starter `SucceededAdd` | Set the draft to `''` |
| Server-side errors (taken SKU, deleted row) | admin `commands.ts` (`SaveProduct`) | The Command catches the error and returns a tagged result; update shows it |
| Edit conflicts | admin `edit.ts`, `StaleRevision` in `catalog/store.ts` | Save names the revision it started from; the store refuses stale writes; the user can take the other version |
| Inline editing saved on blur, Mod+Enter to submit | linear-clone `issue/page.ts` (description, comment box, `modEnter`) | `.on('blur', ...)`; `.on('keydown', modEnter(Message.X()), { preventDefault: true })` |

## Users

| Need | Reference | Notes |
|---|---|---|
| Sign-in | `apps/starter/src/app/auth.ts` | Signed cookie; `requireUser` in `props`, `principal` in the options |
| Roles | `examples/admin/src/app/auth.ts` (`canEdit`), `products/edit.ts` | Hide controls in the view and refuse in update |
| Presence (who is here) | `examples/dispatch/src/app/dispatch/layout.ts` (`onDuty`), linear-clone `issue/page.ts` (`viewing`) | A Subscription that reads `PageContext.connected` and joins only while a browser is connected; `sampleLatest` |

## Rendering

| Need | Reference | Notes |
|---|---|---|
| Lists that change one row at a time | starter `taskRow`, admin `productRow`, dispatch `incidentRow` | Keyed rows (`.key(id)`) |
| crease components | `src/crease/ui/*` and `src/crease/behaviors/*` in each app | `Button(h, {...})`, `Input(h, {...})`, `Card(h, { children: card => [...] })`. More: `node tools/crease/copy-effect-ui.mjs <crease>/effect-ui/src <app>/src/crease <component...>` (the crease sources are in `effect-ui/src/ui` of the crease repository) |
| Stateful kit widgets (toggle group, menu, dialog) | dispatch board (`ToggleGroup`), linear-clone `issue/page.ts` (`DropdownMenu`), `issues/page.ts` (`DialogBehavior` for the shortcuts help) | `props` from the Model, `onEmit` turns their events into Messages |
| A filterable picker or command palette | `apps/linear-clone/src/app/view/picker.ts` | State in the page Model, items filtered in update, anchored with CSS, keys on its input |
| A modal form | linear-clone `issues/page.ts` (`draftDialog`) | A fixed panel and backdrop rendered from the Model |
| Icons | `apps/linear-clone/src/crease/behaviors/icon.ts`, `src/app/view/icons.ts` | SVG through `h.el(tag)` with `attrs` |

## Keyboard, focus, browser work

| Need | Reference | Notes |
|---|---|---|
| Page-wide shortcuts | starter (`HtmlSubscription.shortcuts`, `n`), `apps/linear-clone/src/app/shortcuts/contract.ts` (`keySequences`) | The table has single keys, sequences (`g` `m`), Mod+K and Escape while typing, and leaves list keys out while an overlay is open |
| Focus after an action | starter `PressedNewTask`, linear-clone `DraftTitle` | `HtmlCommand.focus(Ref, f)` with `Html.ref` |
| Answer a key before the server does | `apps/linear-clone/src/app/view/selection.ts`, `src/client.ts` | A `Mount.makeStream` that moves `data-selected` and reports the row; the page selects it too |
| Drag and drop on a board | `apps/linear-clone/src/app/issues/page.ts` (board) | `.draggable(...)`, `.dropTarget(...)`, `dragstart`, `dragenter`, `drop` |
| A map | `examples/dispatch/src/app/dispatch/map.ts`, `src/crease/ui/map.ts`, `src/client.ts` | The crease map Mount runs MapLibre; markers and selection come from the Model; what the map reports is checked (`S.is(MapMessage)`); the CSP allows the tile host |
| An island (a component in the browser) | `examples/jellyware/src/app/widgets/chart-contract.ts`, `chart.ts`, `chart.client.ts`, `src/client.ts` | `Island.make` in a shared contract module, `Island.view` in pages, the component reports with `$.emit` |

## Files

| Need | Reference | Notes |
|---|---|---|
| Upload | admin `edit.ts` (`ChoseImage`, `StoreImage`), `catalog/images.ts` | File input `change` and a `dropTarget` for `Files`; the Message carries `File`s; a Command stores them; the Model keeps a reference. Check the bytes, not the claimed type; serve with `nosniff`. Raise `limits.maxUploadBytes` / `maxUploadFiles` as needed |

## Tests

| Need | Reference |
|---|---|
| Story and HtmlScene, HTTP helpers | `apps/starter/test/tasks.test.ts` |
| Story with Commands, conflicts, uploads; HtmlScene with a file input | `examples/admin/test/edit.test.ts`, `list.test.ts` |
| Focus and navigation Commands resolved in a Story | `apps/linear-clone/test/issues.test.ts`, `issue.test.ts` |
| An island's events (`emitted`) | `examples/jellyware/test/widgets.test.ts` |
| Security over HTTP (escaping, events the page does not handle, malformed batches) | `examples/dispatch/test/security.test.ts` |
| A browser check | `apps/starter/scripts/check.mjs`, `apps/linear-clone/scripts/check.mjs` |

## Running it

| Need | Reference |
|---|---|
| Behind nginx, HTTP/2, compression, several processes, Postgres | `docs/deployment.md` |
| Load tests | `examples/dispatch/scripts/load-test.mjs`, `examples/admin/scripts/load-test.mjs`, `tools/perf/` |
