import { Context, type Effect, Option, Schema as S } from 'effect'
import { Component, Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { IslandSpec } from './contract.ts'
import { IslandFrame } from './host.ts'

/* On the server: what an extension renders for one of its islands, and
   where it finds the frame of the version that runs. */

/** The frames of the extension's islands, as built for the version that
 *  runs; read while building its layer and handed to its pages. */
export class ExtensionIslands extends Context.Service<
  ExtensionIslands,
  {
    /** The address of an island's frame (extension.json's `"islands"`). */
    readonly src: (name: string) => Effect.Effect<string>
  }
>()('@hyper-effect/jellyware/ExtensionIslands') {}

export type IslandViewConfig<Props, Event, Msg> = Readonly<{
  /** Stable and unique on the page: the frame lives as long as it does. */
  id: string
  /** From `ExtensionIslands.src(name)`. */
  src: string
  props: Props
  /** What the frame is, for screen readers. */
  label: string
  /** In pixels; without it, the frame is as tall as its content. */
  height?: number
  /** Turns the island's events into Messages (undefined drops one). They
   *  come from the browser: check them in update. Without it, the frame's
   *  events are not sent to the server. */
  onEvent?: (event: Event) => Msg | undefined
  class?: string
}>

/** The element that holds an island's frame; the browser runs the
 *  `IslandFrame` Mount on it (host.ts), and the island's events come back
 *  decoded with its Event Schema. */
export const islandView = <Props, Event, Msg>(spec: IslandSpec<Props, Event>, config: IslandViewConfig<Props, Event, Msg>, h: Html.H<Msg>) => {
  const encodeProps = S.encodeSync(S.toCodecJson(spec.Props))
  const decodeEvent = S.decodeUnknownOption(S.toCodecJson(spec.Event))
  const onEvent = config.onEvent
  const mount = IslandFrame({
    src: config.src,
    height: config.height ?? null,
    label: config.label,
    // Plain JSON: the Mount in the browser knows no contract.
    props: encodeProps(config.props) as S.Json,
    emits: onEvent !== undefined,
  })
  // A custom element, as before the port: pages and checks find islands by it.
  return h
    .el('jellyware-island')
    .key(config.id)
    .attrs({ id: config.id, 'data-jellyware-island': spec.name, class: config.class ?? 'block w-full' })
    .onMount(
      Mount.map(mount, raw =>
        Option.match(decodeEvent(raw), {
          onNone: () => Component.noop,
          onSome: event => onEvent?.(event) ?? Component.noop,
        }),
      ),
    )
}
