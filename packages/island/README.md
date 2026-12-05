# @hyper-effect/island

An Effect UI component that runs in the browser inside a server-rendered hyper-effect page, for what must not wait for the server: a chart following the pointer, a map being panned.

```sh
npm install @hyper-effect/island
```

To start a new app: `npm create hyper-effect my-app`.

```ts
// chart-contract.ts: shared by the page and the client entry
export const Chart = Island.make('app-chart', {
  Props: ChartProps,
  Event: ChartEvent,
  component: () => import('./chart.client').then(module => module.Chart),
})

// in a page's view
Island.view(h, Chart, { id: 'done-per-day', props, onEvent: event => Message.ClickedDay({ x: event.x }) })

// src/client.ts
start(Kit, Charts)
```

- `make(name, { Props, Event, component })` is a Mount that runs the component with `BrowserHost.mountEffect`. The component is an `Html.component` with `props` and `events`; it is loaded when the island first mounts.
- `view(h, island, { id, props, onEvent?, class? })` renders the island's element. New props reach the running component through `setProps`; what it emits comes back to the page as a Message, decoded with the Event Schema. Without `onEvent` the browser sends no events.
- Register each island's contract module in the app's client entry, next to the kit.
