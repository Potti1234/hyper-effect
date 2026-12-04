import { Effect, Queue, Schema as S, Stream } from 'effect'
import { Mount } from 'effect/ui'

/* Moving the list's selection in the browser: J/K and the arrow keys move
   `data-selected` among the rows at once and report the row they moved to;
   the server then selects it too, so its next render agrees. The list's
   Model stays the source of truth: this only answers before it does.

   It runs in the browser, so this module is part of the client bundle
   (`src/client.ts`) and imports nothing from the server. */

export const Moved = S.Struct({ elementId: S.String })
export type Moved = typeof Moved.Type

const KEYS: Readonly<Record<string, 1 | -1>> = { j: 1, J: 1, ArrowDown: 1, k: -1, K: -1, ArrowUp: -1 }

const editable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null)

export const RovingSelection = Mount.makeStream(
  'LinearRovingSelection',
  // `enabled` is false while a picker or dialog is open.
  { args: { enabled: S.Boolean } },
  (list: HTMLElement, args, changes) =>
    Stream.callback<Moved>(queue =>
      Effect.gen(function* () {
        let enabled = args.enabled
        yield* changes.pipe(
          Stream.runForEach(next => Effect.sync(() => (enabled = next.enabled))),
          Effect.forkScoped,
        )
        const onKey = (event: KeyboardEvent) => {
          const by = KEYS[event.key]
          if (by === undefined || !enabled || event.defaultPrevented || event.repeat) return
          if (event.ctrlKey || event.metaKey || event.altKey || editable(event.target)) return
          const rows = [...list.querySelectorAll<HTMLElement>('[id^="row-"]')]
          if (rows.length === 0) return
          const current = rows.findIndex(row => row.getAttribute('data-selected') === 'true')
          const next = rows[current === -1 ? (by === 1 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, current + by))]
          if (next === undefined) return
          event.preventDefault()
          if (current !== -1) rows[current]!.setAttribute('data-selected', 'false')
          next.setAttribute('data-selected', 'true')
          next.scrollIntoView({ block: 'nearest' })
          Queue.offerUnsafe(queue, { elementId: next.id })
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => window.addEventListener('keydown', onKey)),
          () => Effect.sync(() => window.removeEventListener('keydown', onKey)),
        )
        return yield* Effect.never
      }),
    ),
)
