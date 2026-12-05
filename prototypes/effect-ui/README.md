# Prototype: Effect UI kit components on hyper-effect with Datastar

This prototype checks whether Effect UI kit components that need the browser can run with their state on the server, without islands, while Datastar keeps driving the page.

It is standalone: its own `package.json`, outside the npm workspaces, on `effect@4.2.0`. The rest of the repository stays on Effect 4.1 with Foldkit. Only Datastar's vendored bundle is shared with `packages/core`.

## Run it

```sh
cd prototypes/effect-ui
npm install          # applies patches/effect+4.2.0.patch
npm start            # builds dist/client.js, serves http://localhost:4310
```

Pages:

- `/`: a counter, a crease Select and a crease Dialog. The counter, the picked fruit and the notes are shared by every tab. The dialog and the draft belong to each tab.
- `/kitchen`: the kit components most likely to need the browser. Dropdown menu, combobox, tooltip, popover, tabs, accordion, checkbox, switch, radio group, number input, slider, textarea, date picker. What they report is echoed in the page.

Environment: `PORT`, `LATENCY_MS` (simulated one-way delay on posts and stream writes), `LOG_PATCHES=1` (logs every patch's size and target).

Endpoints for tests: `GET /stats` (per session), `GET /stats/server` (sessions and memory; start Node with `--expose-gc` for live memory), `GET /debug/drop/:id` (ends a session's stream), `GET /debug/forget/:id` (loses a session, as a restart would).

Checks (Playwright from the repository root):

```sh
NODE_PATH=../../node_modules node scripts/app-check.mjs [baseUrl]        # /, two tabs
NODE_PATH=../../node_modules node scripts/kitchen-check.mjs [baseUrl]    # /kitchen
NODE_PATH=../../node_modules node scripts/reconnect-check.mjs [baseUrl]  # dropped stream, lost session
node scripts/load.mjs [baseUrl] 50 200 500                                # many sessions, no browser
node --import tsx scripts/restore.ts                                      # snapshot and restore
node --import tsx scripts/harness.ts                                      # one session, no browser (SHOW=1 lists elements)
```

## How it works

The server runs Effect UI's renderer per session on its own host, `src/remote-host.ts`. The host keeps a small node tree. After each change it sends what changed over the session's SSE stream, and Datastar morphs it into the page. Shared state reaches every session as root props (`root.setProps`).

What only a browser can do is written on the elements and picked up by Datastar plugins in `src/client.ts`, which hand it to Effect UI's own `BrowserHost`:

| Attribute / event | Browser side |
|---|---|
| `data-eui-on` | `BrowserHost.setEvents` with stand-in handlers. BrowserHost builds Effect UI's plain payloads; they are posted to the session in order and dispatched to the real handler there. |
| `data-eui-props` | `BrowserHost.setProp` + `commit`: `value`, `checked`, `open`, `popoverOpen`. |
| `data-eui-mount` | Runs the named kit mount from the patched registry, publishes new args to it, posts its results. The server's mount stand-in passes the results to the renderer. |
| `data-eui-listen` | Document and window listeners through `HtmlSubscription.GlobalEvents`, on their own hidden element next to the root. |
| `datastar-eui-attrs` SSE event | Attribute lists for elements whose own attributes changed. |
| `datastar-eui-commands` SSE event | `focus`, `blur`, `scrollIntoView`, `select`, `requestSubmit`, `showPicker` through `BrowserHost.htmlHost`, and the ack of the last post batch. |

### What a flush sends

Only what changed:

- An element whose children or text changed is sent as an outer morph. The morph targets the nearest element the browser can find: one it already has with `data-eui-n`, or the root.
- An element whose own attributes changed is sent as its attribute list. The client applies it as the morph would: attributes not in the list are removed, the rest are set, and those in `data-preserve-attr` are kept.
- An element that changes once gets `data-eui-n` from then on, so its next change is a small patch of its own. Parts of the page that never change carry no extra ids.

The morph keeps attributes the browser owns with `data-preserve-attr`: `style` on elements with mounts (positioning writes inline style), `open` on `dialog`/`details`, and controlled `value`/`checked`/`selected`.

### Events, in order, one render apart

The browser posts events in batches, one batch at a time. The server dispatches a batch's messages one by one, waiting between them until the renderer has settled. Handlers are closures of the last view, as in the browser, where a render always runs between two events. Without that wait, ArrowDown and Enter in one batch picked nothing: Enter's handler still saw nothing highlighted.

### Which keys to cancel

With `preventDefault: true`, Effect UI cancels an event only when its handler produces a message, so Enter can submit while Shift+Enter adds a line. Here the handler runs on the server, after the browser had to decide. Handlers are pure, so the host asks them up front. Each key handler with `preventDefault: true` is called with 15 keys (the navigation keys, Enter, Space, Escape, Tab, Backspace, Delete and one printable key) under all 16 modifier combinations. The browser gets a bitmask per key. Handlers from headless parts come as a `Layered` (internal) with one entry per layer, and only the layers with `preventDefault: true` count.

Not covered: a handler that decides by caret position (`selectionStart`) is asked with no selection.

### Keys and focus that moves on the server's answer

Focus moves when the server's answer arrives: a focus command, or a kit mount that follows its args (the menu's highlighted item, a dialog that focuses its field after its own mount has reported back). A key pressed before then would go to the element that had focus.

So after a press (key, click, pointer down or up), until the page settles, keys on non-editable elements are held. Settled means no post in flight and 50 ms quiet after the last answer, so the mounts it started can post. The held keys are then replayed on the element that has focus.

- A replayed key has no default action of its own. Enter or Space on a button clicks it. A printable key, Backspace or Enter in a field is typed or submitted through `execCommand`/`requestSubmit`.
- When focus moves into a field, held keys are given to it at once.
- The window closes when the page settles, so hover or positioning traffic never holds keys, and a held key is let go after one second whatever happens.
- Typing into a field that has focus is never held.

### Inputs the user types in

The client sets the typed value as the element's controlled value before BrowserHost restores it, and ignores the server's `value` while its own input events are unanswered. Once they are answered, the server's value applies again.

## The patch

`patches/effect+4.2.0.patch` changes two places in `effect@4.2.0`:

1. `Mount.make` and `Mount.makeStream` register each definition under its name in a global registry, so the browser can find the body of a mount the server names. Most kit mounts are module-private (`TrackSelect`, `TrackMenu`, ...).
2. A host whose `runsMounts` is a function gets the mount's `changes` stream as a third argument, so a mount that runs elsewhere can follow its args.

Names are not unique: `TrackSwipe` (Drawer, Swipe), `TrackViewport` (Toast, internal viewport) and `TrackIndicator` (RadioGroup, Tabs) are each defined twice. Both sides tell them apart by name plus the sorted field names of their args.

Upstream asks, to replace the patch and the internals used:

- A public way to look up a mount definition by a unique name.
- `changes` passed to a `runsMounts` function.
- A public, side-effect-free way for a host to ask a handler whether it produces a message for a payload, covering `Layered` handlers. The probe in `remote-host.ts` reads `Layered.layers`, which is internal.
- A public restore: `Renderer.mount` with per-instance state, as `hydrateRun.hydrating` does (deep import in `scripts/restore.ts`), and a public way to read each instance's Model for a snapshot (the prototype uses a `MessageLog` sink).

## Verified (2026-12-04)

With Playwright, at 0 ms and at 60 ms simulated one-way latency, repeated runs:

- `/`, two tabs (5 steps): five fast clicks on the counter reach the other tab. A keyboard pick in the Select reaches the other tab, and focus returns to the trigger. Fast typing in the dialog keeps its text, Enter submits, the note reaches the other tab. Typing right after the click that opens the dialog lands in its field. Escape closes the dialog and returns focus.
- `/kitchen` (13 steps), all pass:
  - Menu: open, ArrowDown twice, Enter picks the second item, focus returns to the trigger.
  - Hovering over four menu items posts no pointermove traffic.
  - Combobox: typing filters the list, ArrowDown and Enter pick an item.
  - Tooltip shows on hover and hides on leave.
  - Popover: Escape closes it and returns focus.
  - Tabs: click, then ArrowRight moves selection and focus.
  - Accordion opens a section.
  - Checkbox and switch toggle.
  - Radio group: click, then ArrowUp.
  - Number input: ArrowUp steps, typing sets a value.
  - Slider: a pointer drag reports moves and the commit; ArrowRight steps.
  - Textarea: Enter is handled without a newline, Shift+Enter adds one.
  - Date picker opens and picks a day.
- Dropped stream: Datastar reconnects to the same session. The draft and the open dialog are kept, and the page stays live.
- Lost session: the page reloads into a new session that works.
- Snapshot and restore: the session's instance Models, saved as JSON and restored into a new renderer, give identical markup (draft and open dialog included).

Bugs found and fixed on the way:

- `TrackSelect` reads `changes` twice. A queue gave each update to only one reader; the client publishes args through a `PubSub`.
- Datastar can run an attribute's old cleanup after its new apply. A changed `data-eui-on` then lost its handlers. Cleanups now only undo what they set.
- Keys in one batch were dispatched without a render between them (see above).

Bugs in the kitchen page itself, not in the design: the crease Switch takes `onToggle`, the date picker emits `OpenChanged`, and the slider had no CSS to be dragged.

## Measurements (localhost, one machine)

| | |
|---|---|
| Event post round trip in the browser | median 8 ms |
| Server: applying one posted message | 0.01–0.5 ms |
| Patches on `/kitchen` (43 KB page), one check run | median 613 B, 90th percentile 1.4 KB; 335 of 431 updates were attribute lists |
| Largest patch | 60 KB: the date picker's calendar on first open (42 day cells, each with its handlers' JSON) |
| A shared change, per session | 208 B |
| Live heap per session (`/`, Select and Dialog) | about 130 KB |
| A shared change reaching every session's stream | 50 sessions: 70 ms; 200: 90 ms; 500: 300–550 ms (the load script reads all streams on the same machine) |
| Client bundle (Select and Dialog only) | 648 KiB minified, 219 KB gzip; Effect core is 444 KiB of it |
| Client bundle (whole kit, `/kitchen`) | 984 KiB minified, 330 KB gzip |

## Open

- **Bundle.** Effect itself is most of the client. Load the client only on pages that use components with mounts, and generate the list of kit modules per app.
- **Handler JSON.** `data-eui-on` repeats the same options and key masks on every day of a calendar. A per-page table would make large widgets much smaller.
- **Document listeners' `preventDefault`.** A listener's `preventDefault` callback is ignored on the server. The kit's Escape handling for stacked layers uses it.
- **Restore in the server.** Proven in `scripts/restore.ts`; not wired to session storage.
- **File inputs and the document head.** Not covered (`head: false` here).
- **A stream that ends cleanly** (a proxy closing an idle connection) is not reconnected by Datastar. The core already handles this by failing the stream; the port keeps that.
