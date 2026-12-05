import { Effect, Queue, Schema as S, Stream } from 'effect'
import { Mount } from 'effect/ui'

import { MAX_FRAME_HEIGHT, MOUNT_NAME, type ToFrame, fromFrame, isFrameSrc } from './contract.ts'

/* In the page: the Mount that hosts an extension's island in a sandboxed
   frame. `islandView` (view.ts) renders it on the server; the browser runs
   it, so the app's client entry passes this module to `start`:

     import * as JellywareIslands from '@hyper-effect/jellyware/island-host'
     start(Kit, JellywareIslands)

   Its args hold the frame's address, its height (null: as tall as its
   content), a label, the island's props (already encoded as JSON by the
   server) and whether the page listens to its events. New props go to the
   frame; a new address (a new version of the extension) loads the frame
   again. Messages count only from this Mount's own frame; its events leave
   as the Mount's results, which the page decodes with the island's Event
   Schema. The Mount knows no contract: the client bundle is built when the
   app starts, before any extension is loaded. */

export const IslandFrame = Mount.makeStream(
  MOUNT_NAME,
  {
    args: {
      src: S.String,
      height: S.NullOr(S.Number),
      label: S.String,
      props: S.Json,
      emits: S.Boolean,
    },
  },
  // The node is the `jellyware-island` element, which Effect UI types as unknown.
  (element: unknown, args, changes) =>
    Stream.callback<unknown>(queue =>
      Effect.gen(function* () {
        const node = element as HTMLElement
        let current = args
        let ready = false
        let failed = false

        // A child of its own: the server renders the element empty and never
        // patches inside it.
        const wrapper = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const child = document.createElement('div')
            child.setAttribute('data-island-root', '')
            return node.appendChild(child)
          }),
          child => Effect.sync(() => child.remove()),
        )
        const frame = document.createElement('iframe')
        // Scripts only: an opaque origin, no cookies or storage of the app,
        // no access to this page, no forms, popups or navigation of the page.
        frame.setAttribute('sandbox', 'allow-scripts')
        frame.setAttribute('referrerpolicy', 'no-referrer')
        frame.setAttribute('loading', 'lazy')
        frame.style.cssText = 'display:block;width:100%;border:0;background:transparent;color-scheme:normal'
        wrapper.appendChild(frame)

        const post = (message: ToFrame) => {
          if (ready) frame.contentWindow?.postMessage(message, '*')
        }
        const dark = () => node.closest('.dark') !== null

        /** The island failed: say so where it was, and tell the server,
         *  which shows it with the extension. */
        const fail = (text: string) => {
          if (failed) return
          failed = true
          node.setAttribute('data-island-error', text)
          frame.style.display = 'none'
          const note = document.createElement('div')
          note.setAttribute('role', 'alert')
          note.setAttribute('data-island-failed', '')
          note.className = 'rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive'
          note.textContent = `This part of the page failed: ${text}`
          frame.after(note)
          if (isFrameSrc(current.src)) {
            void fetch(`${current.src}/error`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'text/plain' },
              body: text.slice(0, 1000),
            }).catch(() => undefined)
          }
        }

        const load = () => {
          ready = false
          failed = false
          node.removeAttribute('data-island-error')
          wrapper.querySelector('[data-island-failed]')?.remove()
          frame.style.display = 'block'
          frame.title = current.label
          frame.style.height = `${current.height ?? 120}px`
          // Only a frame of this app's: anything else stays blank.
          if (isFrameSrc(current.src)) frame.src = current.src
          else fail('The island has no valid address.')
        }

        const onMessage = (event: MessageEvent) => {
          if (event.source === null || event.source !== frame.contentWindow) return
          const message = fromFrame(event.data)
          if (message === null) return
          switch (message.type) {
            case 'ready':
              ready = true
              post({ type: 'theme', dark: dark() })
              post({ type: 'props', props: current.props })
              return
            case 'event':
              if (current.emits) Queue.offerUnsafe(queue, message.detail)
              return
            case 'height':
              if (current.height === null) frame.style.height = `${Math.max(24, Math.min(MAX_FRAME_HEIGHT, message.height))}px`
              return
            case 'error':
              fail(message.message)
              return
          }
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => window.addEventListener('message', onMessage)),
          () => Effect.sync(() => window.removeEventListener('message', onMessage)),
        )

        // The page's colour scheme, now and when it changes.
        const themed = node.closest('#app') ?? document.documentElement
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const observer = new MutationObserver(() => post({ type: 'theme', dark: dark() }))
            observer.observe(themed, { attributes: true, attributeFilter: ['class'] })
            return observer
          }),
          observer => Effect.sync(() => observer.disconnect()),
        )

        load()
        yield* changes.pipe(
          Stream.runForEach(next =>
            Effect.sync(() => {
              const reload = next.src !== current.src
              current = next
              if (reload) return load()
              frame.title = next.label
              if (next.height !== null) frame.style.height = `${next.height}px`
              post({ type: 'props', props: next.props })
            }),
          ),
          Effect.forkScoped,
        )
        return yield* Effect.never
      }),
    ),
)
