---
name: hyper-effect
description: Use whenever building or changing a hyper-effect app or page, where Effect UI components render on the server (one renderer per open page) and Datastar keeps the browser in step. Triggers on imports from `@hyper-effect/core` or `@hyper-effect/island`, on `effect/ui` code in a hyper-effect app, on files under apps/, examples/ or packages/ of the hyper-effect repository, on `npm run create`, and on requests like "add a page", "build an app with hyper-effect", "make this live/real-time", "add a form/list/upload to the app", "add a shortcut", "add an island". Explains the architecture, the rules that keep pages correct and secure, the workflow, testing, and where working references live.
---

# hyper-effect

A hyper-effect page is an Effect UI root component (`effect/ui`, `effect/ui/html`) whose renderer runs on the server. Each open page has a session there with one renderer. The browser loads the server-rendered HTML, posts the events the view binds, and Datastar morphs in what changed. There is no client state to manage, no API layer and no JSON contract between front and back.

How it fits together:
- **Server.** `Hyper.page({ name, component, props })` declares a page. `Hyper.layer(page, options)` serves it: the page GET, its SSE stream, and its event and upload POSTs under `/_hyper/<name>/`.
- **Browser to server.** The browser posts events (a click on element n, an `input` with its value, a submit with its fields), in numbered batches, applied in order. It never posts Messages: only handlers bound in the current view can fire, and each payload is checked against its event kind first.
- **Server to browser.** After each update the session sends the changed subtrees as Datastar morphs, plus focus, scroll and navigation commands.
- **Browser-only work** (the kit's popovers and focus handling, a map, J/K moving a selection before the server answers) is a Mount. Mounts run in the client bundle, which `client: { entry }` names and esbuild builds when the server starts. Its entry calls `start(...modules)` from `@hyper-effect/core/client`.
- **Snapshots.** Every component's Model is encoded after each change and stored in the app's `KeyValueStore`. A restarted or failed-over server restores the session from it.

Effect UI's own documentation is the doc comments in `node_modules/effect/dist/ui/**/*.d.ts` (`Component.d.ts`, `Command.d.ts`, `Subscription.d.ts`, `Mount.d.ts`, `html/Html.d.ts`, `html/HtmlCommand.d.ts`, `html/HtmlSubscription.d.ts`, `testing/Story.d.ts`, `testing/Steps.d.ts`, `html/testing/HtmlScene.d.ts`). Read them for anything about Model, Message, update, view, Commands, Subscriptions and tests. This skill covers what is specific to hyper-effect.

## How to approach the work

- **Start from a working page.** In the hyper-effect repository: `apps/starter` is the smallest complete app (what `npm run create` generates). `examples/admin` is a business app (lists, filters, forms, uploads, roles, conflicts, Postgres). `examples/dispatch` is live collaboration (shared state, presence, the crease map Mount). `apps/linear-clone` has shortcuts, a Mount, `onUrlChange` and drag and drop. `examples/jellyware` has islands and extensions. Copy their shape before inventing anything. File pointers by task: [references/patterns.md](references/patterns.md).
- **Read the app's `AGENTS.md`** if it has one. Its rules win over this skill.
- **One page, one root component.** A page file holds its Model, Message, Commands, Subscriptions, the component (`Html.component({...}).make({...})`) and `page`. It is mounted in `src/main.ts` with `Hyper.layer(page, { ...options, path })`. Shared state between users lives in services with a change feed, never in a page.
- **Make it work in a browser, not only in tests.** See the done checklist below.

## A page in brief

```ts
const Model = S.Struct({ items: S.Array(Item), draft: S.String, isAdding: S.Boolean })
const Props = S.Struct({ user: S.String, items: S.Array(Item) })
const Message = UiSchema.TaggedEnum({
  ChangedDraft: { text: S.String },   // from an input handler
  SubmittedDraft: {},                 // from the form's submit
  GotItems: { items: S.Array(Item) }, // from a Subscription
  SucceededAdd: {},                   // a Command's result
})

export class AddItem extends Command.Service<AddItem>()('app/AddItem', { args: { text: S.String } }) {
  static readonly layer = this.toLayer(Effect.gen(function* () {
    const store = yield* Items
    return ({ text }) => store.add(text).pipe(Effect.as(Component.noop))
  }))
}

export const ItemList = Html.component({ name: 'ItemList', props: Props, model: Model, message: Message }).make({
  init: $ => ({ items: $.props.items, draft: '', isAdding: false }),
  update: {
    ChangedDraft: ($, { text }) => $.evolve({ draft: text }),
    SubmittedDraft: $ => $.model.isAdding ? $.model
      : $.evolve({ isAdding: true }).run(AddItem.make({ text: $.model.draft }).pipe(Command.map(() => Message.SucceededAdd()))),
    SucceededAdd: $ => $.evolve({ draft: '', isAdding: false }),
    GotItems: ($, { items }) => $.evolve({ items }),
  },
  subscriptions: () => [itemChanges],
  view: (h, model) => h.form.on('submit', Message.SubmittedDraft()).children(/* ... */),
})

export const page = Hyper.page({
  name: 'items',                          // endpoint segment and snapshot key: unique per app
  component: ItemList,
  props: request => Effect.gen(function* () { /* authenticate, load; PageRedirect / PageNotFound */ }),
})
```

The full version is `apps/starter/src/app/tasks/page.ts`. The API is in [references/api.md](references/api.md).

## Rules that keep pages correct

1. **update and view stay pure.** No clock, no randomness, no I/O. Side effects are Commands, outside data comes in through Subscriptions.
2. **Commands that use the app's services are `Command.Service`s.** Their layer goes into `src/main.ts` (`Layer.provide(commands)`), and into `serve(...)`'s services in HTTP tests. Expected failures become results (`success: S.Union([...])`) or a declared `error` mapped with `Command.match`, so update always hears back.
3. **Re-check permissions in update.** The browser can only fire handlers the view bound, but it decides when, and it controls payloads: typed text, files, drop data, Mount results, island events. Check roles, ownership and ids in update, as for an HTTP API. A control hidden in the view is not a permission check.
4. **No `window`, `document` or `localStorage` on the server.** Commands, Subscriptions and views run there. Browser work is a Mount, registered in the client entry. Read [references/browser.md](references/browser.md) before building anything browser-only.
5. **Shared state lives in services with a change feed,** delivered by a `Subscription`. Let the feed emit the current value first: a restored session's Model may be behind. Build the Message once per change with `memoizeLast`, throttle busy feeds with `sampleLatest`.
6. **The Model is plain data.** Every component's Model is encoded with `Schema.toCodecJson` for snapshots: no `File`s, functions, class instances or Effects. Keep an id and load the rest.
7. **`props` authenticates and loads.** Fail with `PageRedirect` (to sign-in) or `PageNotFound`. Set `principal` in the options so a session belongs to its user and ends when they sign out. `props` runs again when a session is restored.
8. **Every page needs a unique `name`.** It names the endpoints and the snapshots.

Pitfalls found the hard way: [references/gotchas.md](references/gotchas.md).

## Workflow

1. **New app:** `npm run create -- <name> [--title "Title"]` at the monorepo root, then `npm install`. It goes to `apps/<name>` with sign-in, a live page, a store, crease components, Story, HtmlScene and HTTP tests, and a browser check.
2. **New page:** copy the shape of `apps/starter/src/app/tasks/page.ts`. Add a store service if it shows shared data. Mount it in `main.ts` with a unique `name` and a `path` (`/things/:id` gives `request.params.id` in `props`). Provide its Commands' layers.
3. **UI:** crease components live in `src/crease/ui` (styles) and `src/crease/behaviors` (kit re-exports). They take `(h, options)`. More come from the crease Effect UI registry: `node tools/crease/copy-effect-ui.mjs <crease>/effect-ui/src <app>/src/crease <component...>` copies a component and every file it imports. Plain `h.*` elements with Tailwind classes are fine too.
4. **Browser-only behaviour:** check [references/browser.md](references/browser.md). Shortcuts are `HtmlSubscription.shortcuts` or `keySequences`, focus is `HtmlCommand.focus` with an `Html.ref`, drag and drop is `.draggable(...)` and `.dropTarget(...)`. Only work that needs the DOM itself is a Mount or an island.
5. **Test:**
   - update with `Story` (`effect/ui/testing`): `Story.make(Component, props)`, `.send(message)`, `.expectExact(Command.make(...))`, `.resolve(Command, result)`. Every Command must be resolved and every emitted event acknowledged with `.emitted(...)`, or the next step throws.
   - the view with `HtmlScene` (`effect/ui/html/testing`): `.click`, `.type`, `.change`, `.keydown`, `.drop`, `.expect(locator)`.
   - the page over HTTP with `@hyper-effect/core/testing`: `serve`, `openPage`, `nodeOf`, `postBatch` with `payloads`, `openStream`, `readUntil`.
   - the browser with `scripts/check.mjs` (Playwright). Extend it with every feature: only a browser shows morphs, focus, Mounts and typing while the page updates.
   Details and examples: [references/api.md](references/api.md#testing).
6. **Run:** `npm start` (builds the CSS and starts the server). The client bundle is built at start-up, so a change to a Mount needs a restart.

## Done checklist

- [ ] `npm run typecheck` and `npm test` pass (in the monorepo, `npm test` at the root runs every project).
- [ ] `npm run check` passes against `npm start` (dispatch: `check:dispatch`, `check:browser`, `check:inputs`, `check:restart`; admin: `check:admin`).
- [ ] No errors in the server log or the browser console (look for `eui: no mount named ...`).
- [ ] update re-checks permissions for every bound event; Command failures reach update as Messages.
- [ ] No browser globals outside Mounts and island components; every Mount is in the client entry.
- [ ] The Model is plain data.
- [ ] You looked at the page in a browser, in two windows if it shows shared data.

## Deeper references in the repository

- `docs/guide.md`: how it fits together, correctness, security, known limits.
- `packages/core/README.md`: exports, options, snapshots, stores.
- `packages/core/src/*.ts`: the source, with design notes at the top of each file (`server.ts`, `page.ts`, `session.ts`, `remote-host.ts`, `client/index.ts`).
- `packages/island/README.md`: islands.
- `prototypes/effect-ui/PORT-PLAN.md`: what changed in the port to Effect UI, and the known limits.
- `docs/deployment.md`: proxies, compression, several processes, Postgres.
