import type { Schema } from 'effect'

/* An extension's own browser code: an island, an Effect UI component that
   runs in a sandboxed frame inside one of its pages. Safe to import on the
   server and in the browser.

   The contract is two Schemas, as for the app's islands: `Props` go from
   the page to the island (whenever the page renders new ones), `Event`
   from the island to the page, where the page's `onEvent` turns them into
   Messages. Between the page and the frame they travel as `postMessage`s:

   page → frame   { type: 'props', props }   the props, encoded as JSON
                  { type: 'theme', dark }     the page's colour scheme
   frame → page   { type: 'ready' }           ready for props
                  { type: 'event', detail }   an event, encoded as JSON
                  { type: 'height', height }  the content's height in px
                  { type: 'error', message }  the island failed

   On the page a Mount (host.ts) holds the frame; in the frame `runIsland`
   (frame.ts) mounts the component. */

export interface IslandSpec<Props, Event> {
  /** Its key in extension.json's `"islands"`. */
  readonly name: string
  readonly Props: Schema.Codec<Props, unknown, never, never>
  readonly Event: Schema.Codec<Event, unknown, never, never>
}

export const defineIsland = <Props, Event>(spec: IslandSpec<Props, Event>): IslandSpec<Props, Event> => spec

/** Where frames are served; a frame's address must start with it. */
export const FRAME_PATH = '/_jellyware/islands/'

/** The name of the Mount that hosts an extension's island in a page. */
export const MOUNT_NAME = 'jellyware:island'

/** The highest a frame grows to fit its content. */
export const MAX_FRAME_HEIGHT = 4000

export type ToFrame = Readonly<{ type: 'props'; props: unknown }> | Readonly<{ type: 'theme'; dark: boolean }>

export type FromFrame =
  | Readonly<{ type: 'ready' }>
  | Readonly<{ type: 'event'; detail: unknown }>
  | Readonly<{ type: 'height'; height: number }>
  | Readonly<{ type: 'error'; message: string }>

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null

/** A message from a frame, when it is one. */
export const fromFrame = (data: unknown): FromFrame | null => {
  if (!isRecord(data)) return null
  switch (data['type']) {
    case 'ready':
      return { type: 'ready' }
    case 'event':
      return { type: 'event', detail: data['detail'] }
    case 'height':
      return typeof data['height'] === 'number' && Number.isFinite(data['height']) ? { type: 'height', height: data['height'] } : null
    case 'error':
      return { type: 'error', message: String(data['message'] ?? 'The island failed.') }
    default:
      return null
  }
}

/** A message from the page, when it is one. */
export const toFrame = (data: unknown): ToFrame | null => {
  if (!isRecord(data)) return null
  if (data['type'] === 'props') return { type: 'props', props: data['props'] }
  if (data['type'] === 'theme') return { type: 'theme', dark: data['dark'] === true }
  return null
}

/** Whether `src` is a frame's address on this app: a path under
 *  `FRAME_PATH`, never another origin (`//host`) or a `..` step. */
export const isFrameSrc = (src: string): boolean =>
  src.startsWith(FRAME_PATH) && !src.includes('\\') && !src.split('/').includes('..')
