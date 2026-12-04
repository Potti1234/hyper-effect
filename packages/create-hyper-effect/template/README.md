# {{title}}

A hyper-effect app: Effect UI components whose renderer runs on the server, with Datastar in the browser.

```sh
npm start          # builds the CSS, serves http://localhost:4000
npm run dev        # the same, restarting on changes
npm test           # the component in an HtmlScene, and the page over HTTP
npm run typecheck
npm run check      # two people in Chromium against the running server
```

Sign in with any name. Open a second window with another name to watch changes arrive live. Press `N` to jump to the new-task field.

| File | What it is |
|---|---|
| `src/main.ts` | The server: the page's layer, sign-in routes, Commands, services, snapshot store |
| `src/app/tasks/page.ts` | The page: the component (Model, Message, update, view, Subscriptions), its Commands and its props |
| `src/app/tasks/store.ts` | Shared state with a change feed (in memory; a database in a real app) |
| `src/app/auth.ts` | Demo sign-in with a signed cookie |
| `src/crease` | crease components on Effect UI (button, input, card); copy more from crease |
| `test/tasks.test.ts` | HtmlScene tests of the component, HTTP tests of the page |
| `scripts/check.mjs` | The browser check |

## Adding a page

1. Create `src/app/<page>/page.ts` with an `Html.component` and `Hyper.page({ name, component, props })`, like `src/app/tasks/page.ts`.
2. Mount it in `src/main.ts`: `Hyper.layer(Page.page, { ...page, path: '/things/:id' })`, and provide the layers of its Commands.
3. Add HtmlScene tests for the component and a step to `scripts/check.mjs`.

## Environment

| Variable | Default | Use |
|---|---|---|
| `PORT` | `4000` | Listen port |
| `APP_SECRET` | dev value | Signs the sign-in cookie |
| `HYPER_SNAPSHOT_SECRET` | dev value | Seals session snapshots in `.hyper-sessions/` |

Set both secrets outside development.
