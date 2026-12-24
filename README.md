# hyper-effect

**The Elm architecture on the server, on [Effect](https://effect.website).**

A page is an [Effect UI](https://effect.website) component (Model, Message, `update`, `view`, Commands, Subscriptions) whose renderer runs in a server session, one per open page. In the browser, [Datastar](https://data-star.dev) posts the events the view binds and morphs in the changed markup. [crease/ui](https://github.com/Potti1234/creaseui)'s Effect UI components render on the server too; what they must do in the browser (open a popover, move focus, run a map) runs there as a **Mount**. A part that needs its own state in the browser (a chart following the pointer) is an **island**: an Effect UI component that runs in the browser and talks to its page through two Schemas.

No client state to sync, no API layer, no JSON contract between front and back: one component per page, live for every viewer.

> **Status: experimental, 0.x.** Validated by five apps, about 290 tests and browser checks, but the API is not frozen. It needs `effect@4.2.0` with a small patch (`patches/effect+4.2.0.patch`, applied by `patch-package` on install) until the same changes are in Effect. See [where it stands](#project-status).

## Quick start

Use Node 26 for the full workspace and its checks. Core and the generated starter support Node 22.19+. The Postgres checks use Docker.

```sh
npm install
npm start                 # Dispatch demo on http://localhost:3000 (builds the CSS)
npm run start:admin       # catalog admin on http://localhost:3200
npm run create -- my-app  # a new app in apps/my-app from the template, then npm install
npm test                  # vitest across every workspace
npm run typecheck         # every workspace
```

Open the demo in two browsers, sign in with two names, and watch changes, presence and the map stay in sync.

## A page in a nutshell

```ts
export const TaskList = Html.component({ name: 'TaskList', props: Props, model: Model, message: Message }).make({
  init: $ => ({ tasks: $.props.tasks, draft: '', draftError: null, /* ... */ }),
  update: {
    ChangedDraft: ($, { title }) => $.evolve({ draft: title, draftError: null }),
    SubmittedDraft: $ => $.evolve({ isAdding: true }).run(AddTask.make({ title: $.model.draft, by: $.props.user })),
    GotTasks: ($, { tasks }) => $.evolve({ tasks }),  // from the store's change feed
    // ...
  },
  subscriptions: () => [taskChanges, keys],            // every open page updates live
  view: (h, model) => h.main.children(/* crease Input, Button, the list */),
})

export const page = Hyper.page({
  name: 'tasks',
  component: TaskList,
  props: request =>                                    // per page load: authenticate, then load data
    Effect.gen(function* () {
      const user = yield* requireUser(request)
      const tasks = yield* Tasks.use(store => store.current)
      return { user, tasks }
    }),
})

// src/main.ts
HttpRouter.serve(Hyper.layer(TaskPage.page, { path: '/', principal: Auth.principal })).pipe(Layer.provide(TaskPage.commands) /* ... */)
```

Shortened from [`apps/starter`](apps/starter), the app `create-hyper-effect` generates.

## Repository layout

| Path | What it is |
|---|---|
| [`packages/core`](packages/core) | `@hyper-effect/core`: pages, the session runtime (an Effect UI renderer on a server host), the browser client (`@hyper-effect/core/client`, built with esbuild when the server starts), Datastar plugins, ordered exactly-once event batches, uploads, navigation, snapshot stores (file, SQL), security, compression, metrics. Test helpers at `@hyper-effect/core/testing`. |
| [`packages/island`](packages/island) | `@hyper-effect/island`: an Effect UI component that runs in the browser inside a page, with its props and events as Schemas. |
| [`packages/jellyware`](packages/jellyware) | `@hyper-effect/jellyware`: extensions loaded, swapped and unloaded while an app runs, each in a process of its own; changes by prompt with checks and review. |
| [`packages/create-hyper-effect`](packages/create-hyper-effect) | The app generator and its template (sign-in, live list, form, Story and HTTP tests, Playwright check). |
| [`examples/dispatch`](examples/dispatch) | **Dispatch**: a live incident board for several dispatchers, with crease components, a MapLibre map, presence, restart survival and a multi-core router. |
| [`examples/admin`](examples/admin) | **Catalog admin** — CRUD with roles, URL-synced search/filter/sort/pagination, image uploads, edit conflicts, in-memory or Postgres (LISTEN/NOTIFY). |
| [`apps/starter`](apps/starter) | The template as generated. |
| [`apps/linear-clone`](apps/linear-clone) | A Linear clone, first built by an agent from only the skill and template; its [`EXPERIMENT.md`](apps/linear-clone/EXPERIMENT.md) is the friction log (from the Foldkit version). |
| [`examples/jellyware`](examples/jellyware) | The Linear clone with extensions: pages, cards, badges, charts, maps and sandboxed islands added while it runs. |
| [`tools`](tools) | Load and profile scripts, a cluster balancer and checks, nginx and a bad-network shaper, throwaway Postgres, copying crease components into an app. |
| [`.claude/skills/hyper-effect`](.claude/skills/hyper-effect/SKILL.md) | Agent skill: architecture, rules, workflow, API map, patterns, pitfalls. |
| [`docs`](docs) | Guide, roadmap, performance, deployment, compatibility, design proposals. |

All workspaces are TypeScript sources run with `tsx` and share one copy of `effect` (4.2.0, patched).

## Checks

Unit and property tests run with `npm test`. Browser checks drive Chromium (Playwright) against a running server:

| Command | What it checks |
|---|---|
| `npm run check:dispatch` | two dispatchers, random 0–300 ms POST latency, CSP enforced (needs `npm start`) |
| `npm run check:restart` | kills and restarts the server under an open page |
| `npm run check:inputs` | IME composition, autofill and change-only fills on a morphing page |
| `npm run check:admin` | two editors and a viewer against the admin (needs `npm run start:admin`) |
| `npm run check:cluster` | two Dispatch nodes behind a balancer, one killed mid-session |
| `npm run check:admin-nodes` | two admin processes on one Postgres (`npm run db:start` first) |
| `npm run perf:load -- 200 1 15` | load test: pages, changes per second, seconds (`perf:profile` adds a CPU profile) |
| `cd apps/<app> && npm run check` | each app's own browser check (needs that app's `npm start`) |
| `npm run lint` | ESLint over packages, apps and examples, plus [shared rule tests](docs/server-performance.md) |
| `npm run check:pack` | stages the compiled packages, imports their server entries under Node and bundles the browser entry |
| `npm run check:create` | after `check:pack`: `npm create hyper-effect` from the packed tarballs in an empty directory, then install, typecheck and test the app |
| `npm run check:crease` | compares the crease copies (`src/crease`) with creaseui's Effect UI sources at the commit in `tools/crease/upstream.json` |

Check artefacts (screenshots, logs, profiles) go to `output/`, which is git-ignored.

## Documentation

- [Guide](docs/guide.md): how it fits together: sessions, events, Mounts, islands, uploads, keyboard, navigation, correctness mechanisms, security, known limits.
- [Porting plan](prototypes/effect-ui/PORT-PLAN.md): the move from Foldkit to Effect UI, what changed and what is open.
- [Roadmap](docs/roadmap.md): experiments, results and the path to 0.1 (written for the Foldkit version).
- [Performance](docs/performance.md): method, measurements, profile, levers tried and open (measured on the Foldkit version).
- [Deployment](docs/deployment.md): production mode, proxies, HTTP/2, multiple nodes, Postgres.
- History, from the Foldkit version: [design: latency](docs/design-latency.md), [hardening log](docs/hardening-log.md), [crease changes](docs/crease-changes.md), [crease journal](docs/crease-journal.md), [compatibility](docs/compatibility.md), [research notes](RESEARCH.md).

## Project status

**Done:** pages as Effect UI components rendered on the server; crease's Effect UI components with their browser behaviour as Mounts; islands as Effect UI components in the browser; Schema-validated forms; live multi-user state and presence; ordered, exactly-once event batches, and sessions that survive a restart; uploads; URL-synced state and navigation within a page; keyboard shortcuts; prefetch without sessions; CSP, sealed snapshots, rate limits; extensions in their own processes; the app template and agent skill.

**The move to Effect UI:** the Foldkit version's browser checks pass unchanged or with small, recorded adaptations (Dispatch 24/24, admin 24/24, inputs 6/6, restart 4/4, starter 11/11, linear-clone 53/53, jellyware 53/53 and its extensions 110/110). See [the porting plan](prototypes/effect-ui/PORT-PLAN.md).

**Still to rerun on Effect UI:** two admin processes on Postgres (`check:admin-nodes`), the SQL snapshot store's tests, and the load test.

**Still open:** Effect UI support for remote Mounts and the kit Menu fix (the generator currently installs the patch); a public snapshot restore API; new performance measurements (the numbers in [performance](docs/performance.md) are from the Foldkit version); snapshots smaller than the whole Model; API freeze (see [releasing](docs/releasing.md)); Datastar without `'unsafe-eval'`. Not yet tested: Safari and mobile browsers, Caddy, HTTP/3, Redis, server hardware.

## License

[MIT](LICENSE)
