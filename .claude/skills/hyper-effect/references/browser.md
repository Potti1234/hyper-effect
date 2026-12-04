# Browser-only behaviour, and how to get it

A page's update and view run on the server. The browser applies morphs, posts the events the view binds and runs Mounts. Most of what an app needs works that way unchanged. This table lists what needs a specific tool, with the way that works. Check it before writing a Mount or an island.

| Behaviour | How | Reference |
|---|---|---|
| **Keyboard shortcuts for the whole page** (`c`, `/`, Mod+K) | `HtmlSubscription.shortcuts([{ key, message, mod?, shift?, whileTyping?, whileModal? }])` in `subscriptions`. `whileTyping: true` for keys that must work in fields (Escape, Mod+K). Turn rows off by leaving them out of the table (while an overlay is open, say). | starter (`n`), `apps/linear-clone/src/app/shortcuts/contract.ts` |
| **Key sequences** (`G` then `M`) | `HtmlSubscription.keySequences(rows)`: rows take `keys: ['g', 'm']` in place of `key`, and single-key rows can sit in the same table. | linear-clone `contract.ts` |
| **Keys on one element** (Mod+Enter in a textarea, arrows in a picker) | `.on('keydown', handler, { preventDefault: true })` on the element. `HtmlKeyboard.shortcuts([...])` builds such a handler from rows. The server works out which keys the handler answers, and the browser cancels only those. | linear-clone `issue/page.ts` (`modEnter`), `issues/page.ts` (draft form), `view/picker.ts` |
| **Move focus** (open a panel and focus its input, focus a field after a shortcut) | `HtmlCommand.focus(Ref, () => Message.Done())` with `const Ref = Html.ref('Name', 'input')` and `h.input.ref(Ref)`. It runs in the browser after the patch. Keys pressed meanwhile wait for it, so typing goes to the new field. | starter `PressedNewTask`, linear-clone `DraftTitle` |
| **Scroll into view, select text, submit a form** | `HtmlCommand.scrollIntoView`, `select`, `requestSubmit` with a ref. Keyed refs: `Ref.at(key)`. | linear-clone `issue/page.ts` (picker options) |
| **Address bar** (filters, page number) | `$.run(ReplaceUrl.make({ url }))`; `props` reads the URL back. | admin `products/list.ts` |
| **Go to another URL** | `LoadUrl` or a plain link. With `onUrlChange` and `paths`, a URL the page serves stays in the session. `softNavigation` swaps the body for other hyper-effect pages. `PushUrl` adds a history entry. | admin `edit.ts` (`LoadUrl`), linear-clone `issues/page.ts` |
| **Drag and drop between server-rendered targets** (a board) | `.draggable({ [TYPE]: id })` on the source, `.dropTarget({ accepts: [TYPE], dropEffect: 'move' }).on('drop', ({ data }) => ...)` on the target (`data[TYPE]` is the id, from the browser: check it), with `dragstart`, `dragend` and `dragenter` as Messages. Drag previews and touch dragging need a Mount. Give a button or menu that does the same. | linear-clone board (`issues/page.ts`) |
| **Menus, popovers, dialogs, selects, toggle groups** | Kit components (`effect/ui/kit`, through crease). Their focus, positioning and transitions are kit Mounts in the client bundle. Use `highlightItemOnHover: false` on menus: hover is styled in CSS and costs no request per item. | linear-clone `issue/page.ts` (`DropdownMenu`), dispatch board (`ToggleGroup`) |
| **Popover placement** | The kit positions its own popups. For your own: CSS anchor positioning (`anchor-name` / `position-anchor`). | linear-clone `issue/page.ts` (`anchorName`) |
| **File uploads** | A file input's `.on('change', ({ files }) => ...)`, or `.dropTarget({ accepts: ['Files'], dropEffect: 'copy' }).on('drop', ({ files }) => ...)`. Files travel as multipart and reach update as web `File`s in the Message. A Command stores them; the Model keeps a reference. | admin `products/edit.ts`, `catalog/images.ts` |
| **Typing, IME, autofill** | Controlled `value` with an `input` handler (crease `Input` with `props: { value }` and `onUpdate`). The server never overwrites what the user is typing; setting the Model's value (to `''` after a save) clears the field. A fill that only fires `change` is turned into an `input`. | starter `newTaskForm`, dispatch `check:inputs` |
| **Something that must answer before the server does** (J/K moving a selection) | A Mount: `Mount.makeStream(name, { args }, (node, args, changes) => Stream)` attached with `.onMount(Mount.map(Mount(args), result => Message))`. It reports results to the server; the Model stays the source of truth. Register its module in the client entry. | linear-clone `view/selection.ts`, `src/client.ts` |
| **Maps, canvas, measuring, rich editors** | A Mount around the library (the crease map is one), or an island when a whole Effect UI component should run in the browser. | dispatch `map.ts` and `src/client.ts`, jellyware `widgets/` |
| **Animation frames, media queries, measuring** | Not on the server: `onAnimationFrame`, `onMediaQuery` and `HtmlCommand.waitForPaint` never fire in a session, and `HtmlCommand.measure` gives an empty rect. Do that work in a Mount. | `packages/core/src/remote-host.ts` |

## Writing a Mount

- The module runs in the browser: it imports nothing from the server (no stores, no `@hyper-effect/core` server modules).
- Give it a unique name (`'LinearRovingSelection'`). Kit Mounts share some names; the client tells them apart by the field names of their args.
- Put its module in the client entry: `start(Kit, Selection)`, and set `client: { entry }` in the page's options. A Mount missing from the entry logs `eui: no mount named <name> with args (...)` in the browser console and does nothing.
- What it reports comes from the browser and has no Schema check on the way: check it in `Mount.map` (`S.is(Moved)(moved) ? Message.MovedSelection(moved) : Message.Ignored()`) and again in update.
- Changes to its args arrive on `changes`. Clean up listeners with `Effect.acquireRelease`.

## Writing an island

Use `@hyper-effect/island` when the browser part is a whole component with its own Model (a chart with hover, a legend and a table view):

1. A contract module: `Island.make('app-chart', { Props, Event, component: () => import('./chart.client').then(m => m.Chart) })`.
2. The component (`chart.client.ts`): `Html.component({ name, props, model, message, events })`, reporting with `$.emit(event)`. It needs no services.
3. In the page's view: `Island.view(h, Chart, { id, props, onEvent: event => Message.X(...) })`.
4. In the client entry: `start(Kit, Charts)`.
5. Test the component with `Story` and acknowledge each event with `.emitted(...)`.

Reference: `examples/jellyware/src/app/widgets/` and `test/widgets.test.ts`. Jellyware's extensions use their own sandboxed islands (`@hyper-effect/jellyware/island`, see `examples/jellyware/AGENTS.md`).
