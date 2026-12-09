/**
 * Draws a grid layout with CSS grid: each item takes `grid-column` and
 * `grid-row` from its rectangle, so the browser does the layout and nothing
 * measures. Rows are square by default, sized from the grid's width with
 * container query units.
 *
 * `Grid` is a view function, not a component: the caller owns the layout
 * and any gesture state, and draws each item's content. Gestures arrive
 * through `onGesture`, from the `TrackGrid` mount on the grid element.
 *
 * The app imports `grid.css` once, next to its other stylesheets.
 */
import type { View } from "effect/ui"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { bottom, type Placement, type Rect, type SizeLimits } from "./Geometry"
import {
  columnsAttribute,
  type GestureMode,
  type GridGesture,
  handleAttribute,
  itemAttribute,
  limitsAttribute,
  rectAttribute,
  TrackGrid
} from "./TrackGrid"

/** A gesture in progress, as the caller's Model holds it. */
export interface ActiveGesture {
  readonly id: string
  readonly mode: GestureMode
  /** Where the item was drawn when the gesture started. */
  readonly origin: Rect
}

/** What `renderItem` gets to make its item draggable and resizable. */
export interface ItemFrame<M> {
  /** Marks an element as the item's move handle and makes it keyboard operable. */
  readonly handle: <B extends Html.Element<M, any, Html.EventsOf<"div">, any, any>>(builder: B, label: string) => B
  readonly editing: boolean
  readonly active: boolean
}

export interface GridOptions<M, P extends Placement, R, RE> {
  readonly columns: number
  /** The items where they are shown now: during a gesture, the preview. */
  readonly items: ReadonlyArray<P>
  readonly editing: boolean
  readonly gesture?: ActiveGesture | null | undefined
  /** The rectangle the gestured item would take on release. */
  readonly target?: Rect | null | undefined
  /** Rows the grid shows at least, so an empty grid has a surface. */
  readonly minRows?: number | undefined
  /** The gap between cells in px. */
  readonly gap?: number | undefined
  /** A row's height. Square cells by default. */
  readonly rowHeight?: string | undefined
  readonly label: string
  /** Each item's size limits, so a resize stops at them on screen too. */
  readonly limitsOf?: ((item: P) => SizeLimits) | undefined
  readonly renderItem: (item: P, frame: ItemFrame<M>) => View.Input<M, R>
  readonly onGesture: (gesture: GridGesture) => M
  /** A key pressed on an item's handle: arrows to move, Shift and arrows to resize. */
  readonly onHandleKey?: ((item: P, key: Html.KeyPayload) => M | undefined) | undefined
  readonly empty?: View.Input<M, RE> | undefined
}

const rectValue = ({ x, y, w, h }: Rect) => `${x},${y},${w},${h}`

const limitsValue = (limits: SizeLimits | undefined) =>
  limits === undefined
    ? undefined
    : [limits.minW, limits.minH, limits.maxW, limits.maxH].map((n) => Number.isSafeInteger(n) && n < 1e6 ? String(n) : "").join(",")

const area = ({ x, y, w, h }: Rect) => ({
  gridColumn: `${x + 1} / span ${w}`,
  gridRow: `${y + 1} / span ${h}`
})

const resizeEdges: ReadonlyArray<Exclude<GestureMode, "move">> = ["e", "s", "se"]

export const Grid = <M, P extends Placement, R = never, RE = never>(h: Html.H<M>, options: GridOptions<M, P, R, RE>) => {
  const { columns, items, editing, gesture = null, target = null, gap = 8 } = options
  // While editing, one free row below the items takes drops and new blocks.
  const rows = Math.max(options.minRows ?? 1, bottom(items) + (editing ? 1 : 0))

  const handle = (item: P) =>
  <B extends Html.Element<M, any, Html.EventsOf<"div">, any, any>>(builder: B, label: string): B =>
    (editing
      ? builder
        .attrs({
          [handleAttribute]: "move",
          tabindex: "0",
          role: "button",
          "aria-roledescription": "movable block",
          "aria-label": label,
          "aria-keyshortcuts": "ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowRight Shift+ArrowDown"
        })
        .style({ touchAction: "none", cursor: gesture?.id === item.id ? "grabbing" : "grab" })
        .on("keydown", (key) => options.onHandleKey?.(item, key), { preventDefault: true })
      : builder) as B

  const itemView = (item: P) => {
    const active = gesture?.id === item.id
    // The gestured item stays where it started and follows the pointer by
    // CSS variables; its target shows as the placeholder.
    const drawnAt = active ? gesture.origin : item
    return h.div
      .key(item.id)
      .class("effect-grid-item")
      .attrs({
        [itemAttribute]: item.id,
        [rectAttribute]: rectValue(drawnAt),
        [limitsAttribute]: limitsValue(options.limitsOf?.(item)),
        "data-gesture": active ? gesture.mode : undefined
      })
      .style(area(drawnAt))
      .children(
        options.renderItem(item, { handle: handle(item), editing, active }),
        editing && resizeEdges.map((edge) =>
          h.div.key(edge).class("effect-grid-resize").attrs({
            [handleAttribute]: edge,
            "data-edge": edge,
            "aria-hidden": "true"
          })
        )
      )
  }

  return h.div.class("effect-grid-frame").children(
    h.div
      .class("effect-grid")
      .attrs({
        role: "group",
        "aria-label": options.label,
        [columnsAttribute]: String(columns),
        "data-editing": editing ? "" : undefined,
        "data-gesture": gesture?.mode
      })
      .style({
        "--grid-columns": String(columns),
        "--grid-rows": String(rows),
        "--grid-gap": `${gap}px`,
        "--grid-row-height": options.rowHeight
      })
      .onMount(TrackGrid({ disabled: !editing }).pipe(Mount.map(options.onGesture)))
      .children(
        items.length === 0 && options.empty !== undefined
          ? h.div.key("empty").class("effect-grid-empty").children(options.empty)
          : undefined,
        gesture !== null && target !== null
          ? h.div.key("placeholder").class("effect-grid-placeholder").attr("aria-hidden", "true").style(area(target))
          : undefined,
        items.map(itemView)
      )
  )
}
