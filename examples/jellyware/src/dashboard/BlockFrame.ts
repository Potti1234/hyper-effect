/**
 * The frame around every block: a header with the block's name, which is
 * the move handle while editing, its menu, and the body. The body shows the
 * block, or says plainly why it can't, for each state `Registry.resolve`
 * returns. The block and its place are kept in every case.
 */
import type { Schema } from "effect"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { IconName } from "../crease/behaviors/icon"
import { Icon } from "../crease/ui/icon"
import type { ItemFrame } from "../grid/GridView"
import type { BlockState } from "./Block"
import type { BlockItem } from "./Layout"

export const blockLabel = <R>(state: BlockState<R>): string =>
  state._tag === "UnknownType" ? "Unknown block" : state.block.label

const Notice = <M>(h: Html.H<M>, options: {
  readonly icon: IconName
  readonly title: string
  readonly text: string
  readonly detail?: string | undefined
}) =>
  h.div.class("flex h-full flex-col items-center justify-center gap-2 px-3 text-center").children(
    h.span.class("flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground").children(
      Icon(h, { name: options.icon, size: "sm" })
    ),
    h.p.class("text-sm font-medium text-balance").children(options.title),
    h.p.class("max-w-xs text-xs text-pretty text-muted-foreground").children(options.text),
    options.detail !== undefined &&
      h.details.class("max-w-full text-start text-xs text-muted-foreground").children(
        h.summary.class("cursor-pointer").children("Details"),
        h.pre.class("mt-1 max-h-24 overflow-auto rounded bg-muted p-2 text-[11px] whitespace-pre-wrap").children(
          options.detail
        )
      )
  )

export const BlockBody = <M, R>(
  h: Html.H<M>,
  item: BlockItem,
  state: BlockState<R>,
  editing: boolean,
  content?: Schema.Json | undefined
) => {
  switch (state._tag) {
    case "Ready":
      return state.block.render(h, {
        id: item.id,
        config: state.config,
        size: { w: item.w, h: item.h },
        editing,
        content
      })
    case "Locked":
      return Notice(h, {
        icon: "lock-keyhole",
        title: "Not unlocked",
        text: `This block needs the “${state.feature}” feature. It keeps its place on the dashboard.`
      })
    case "UnknownType":
      return Notice(h, {
        icon: "circle-question-mark",
        title: "Unknown block",
        text: `This version doesn't know blocks of type “${state.type}”. The block is kept and saved unchanged.`
      })
    case "Outdated":
      return Notice(h, {
        icon: "circle-fading-arrow-up",
        title: "Saved by a newer version",
        text:
          `Its settings have version ${state.version}; this version reads up to ${state.block.version}. Reload the page to update, or reset the block's settings.`
      })
    case "InvalidConfig":
      return Notice(h, {
        icon: "triangle-alert",
        title: "Settings couldn't be read",
        text: "Reset the block's settings from its menu to show it again.",
        detail: state.message
      })
  }
}

export const BlockFrame = <M, R, RM>(h: Html.H<M>, options: {
  readonly item: BlockItem
  readonly state: BlockState<R>
  readonly frame: ItemFrame<M>
  readonly menu: View.Input<M, RM>
  /** The content of a described block (see `BlockRenderContext.content`). */
  readonly content?: Schema.Json | undefined
}) => {
  const { item, state, frame } = options
  const label = blockLabel(state)
  return h.section
    .class(
      "flex h-full flex-col overflow-hidden rounded-lg border bg-card text-card-foreground shadow-sm transition-shadow",
      frame.active && "shadow-lg ring-2 ring-ring/40",
      state._tag !== "Ready" && "border-dashed"
    )
    .attrs({ "aria-label": label, "data-block-state": state._tag })
    .children(
      h.header.class("flex h-9 shrink-0 items-center gap-1 ps-3 pe-1").children(
        frame.handle(
          h.div.class(
            "flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          ),
          `Move ${label}. Arrow keys move, Shift and arrow keys resize.`
        ).children(
          frame.editing && h.span.class("text-muted-foreground/70").children(Icon(h, { name: "grip-vertical", size: "xs" })),
          h.span.class("truncate text-xs font-medium text-muted-foreground").children(label)
        ),
        frame.editing &&
          h.span.class("shrink-0 px-1 text-[11px] text-muted-foreground tabular-nums").children(
            `${item.w} × ${item.h}`
          ),
        options.menu
      ),
      h.div.class("min-h-0 flex-1 overflow-hidden px-3 pb-3").children(BlockBody(h, item, state, frame.editing, options.content))
    )
}
