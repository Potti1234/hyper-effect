/**
 * Pointer gestures on a grid: moving an item by its handle and resizing it
 * by its edges. Attach `TrackGrid` to the grid element with `onMount` and map
 * each `GridGesture` to a message.
 *
 * The mount only reports where the pointer points, in cells. It never
 * changes the layout: the component's `update` asks `GridEngine` what the
 * layout looks like with the item there, so every decision stays in pure,
 * testable code. Pointer movement within a cell writes CSS variables on the
 * item and renders nothing:
 *
 * - `--grid-drag-x` and `--grid-drag-y`: the pointer's offset from where the
 *   move started, in px. `translate: var(--grid-drag-x) var(--grid-drag-y)`
 *   keeps the item under the pointer.
 * - `--grid-resize-w` and `--grid-resize-h`: the item's width and height
 *   under the pointer, in px.
 *
 * Marking up the grid:
 *
 * - the grid element: `data-grid-columns` set to its number of columns
 * - each item: `data-grid-item` set to its id, and `data-grid-rect` set to
 *   `x,y,w,h` as the item is drawn when the gesture starts
 * - move handles: `data-grid-handle="move"`; resize handles:
 *   `data-grid-handle` set to `e`, `s` or `se`. Give them
 *   `touch-action: none`, or a finger scrolls the page instead.
 *
 * Gestures:
 *
 * - After 4px of movement, `Started` names the item and the gesture.
 *   `Moved` reports where the item's top left corner is, in cells and not
 *   rounded (to an eighth of a cell), so the engine can tell how far it
 *   covers its neighbors. `Resized` reports each new size in cells. Both
 *   only when the value changes, not on every pointer event.
 * - A resize stays within the item's limits (`data-grid-limits`, as
 *   `minW,minH,maxW,maxH`) and the grid's columns right of the item, on
 *   screen too: the item stops growing where the layout would stop it.
 * - Releasing reports `Dropped`. Escape, pointer cancellation, a lost pointer
 *   capture, a missed release, window blur and `disabled` report
 *   `Cancelled`; the component then puts the layout back.
 * - Dragging near the edge of a scroller or of the viewport scrolls it.
 * - The click that ends a gesture is swallowed, so releasing a handle never
 *   presses a button under it. A press that doesn't move keeps its click.
 */
import { Effect, Queue, Schema, Stream } from "effect"
import { Mount, UiSchema } from "effect/ui"

export const GestureMode = Schema.Literals(["move", "e", "s", "se"])
export type GestureMode = typeof GestureMode.Type

export const GridGesture = UiSchema.TaggedEnum({
  Started: { id: Schema.String, mode: GestureMode },
  /** The item's top left corner, in cells, not rounded. */
  Moved: { id: Schema.String, x: Schema.Finite, y: Schema.Finite },
  Resized: { id: Schema.String, w: Schema.Int, h: Schema.Int },
  Dropped: { id: Schema.String },
  Cancelled: { id: Schema.String }
})
export type GridGesture = typeof GridGesture.Type

export const itemAttribute = "data-grid-item"
export const rectAttribute = "data-grid-rect"
export const handleAttribute = "data-grid-handle"
export const columnsAttribute = "data-grid-columns"
export const limitsAttribute = "data-grid-limits"

export const TrackGridArgs = Schema.Struct({ disabled: Schema.Boolean })
export type TrackGridArgs = typeof TrackGridArgs.Type

const slop = 4
const edgeZone = 48
const maxScrollStep = 18
const noDrag = "button, a[href], input, select, textarea, [contenteditable=''], [contenteditable='true']"

const parseRect = (value: string | null) => {
  const parts = (value ?? "").split(",").map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return undefined
  const [x, y, w, h] = parts as [number, number, number, number]
  return { x, y, w, h }
}

const isMode = Schema.is(GestureMode)

const parseLimits = (value: string | null) => {
  const [minW = 1, minH = 1, maxW = Infinity, maxH = Infinity] = (value ?? "").split(",").map(Number)
    .map((part) => Number.isFinite(part) && part > 0 ? part : undefined)
  return { minW, minH, maxW, maxH }
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max))

/** Eighths of a cell: fine enough for coverage, coarse enough not to flood `update`. */
const quantize = (cells: number) => Math.round(cells * 8) / 8

const scrollerOf = (element: Element): Element | null => {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const style = getComputedStyle(at)
    if (/(auto|scroll)/.test(style.overflowY + style.overflowX) && at.scrollHeight > at.clientHeight) return at
  }
  return element.ownerDocument.scrollingElement
}

/** How far the pointer has to travel to scroll, near an edge: faster closer to it. */
const toward = (start: number, end: number, at: number): number => {
  const zone = Math.min(edgeZone, (end - start) / 2)
  if (at - start < zone) return -Math.ceil(maxScrollStep * (1 - (at - start) / zone))
  if (end - at < zone) return Math.ceil(maxScrollStep * (1 - (end - at) / zone))
  return 0
}

interface Tracker {
  readonly cancel: () => void
  readonly stop: () => void
}

const follow = (node: HTMLElement, disabled: () => boolean, report: (gesture: GridGesture) => void): Tracker => {
  const document = node.ownerDocument
  const view = document.defaultView
  let active: { readonly end: (dropped: boolean) => void } | undefined

  const onDown = (down: PointerEvent) => {
    if (disabled() || active !== undefined || down.button !== 0 || !down.isPrimary) return
    const target = down.target instanceof Element ? down.target : null
    const handle = target?.closest(`[${handleAttribute}]`)
    const item = handle?.closest(`[${itemAttribute}]`)
    if (handle == null || item == null || !node.contains(item) || !(item instanceof HTMLElement)) return
    // A button inside the handle (the block menu) keeps its own press.
    const control = target?.closest(noDrag)
    if (control != null && control !== handle && handle.contains(control)) return
    const mode = handle.getAttribute(handleAttribute)
    const origin = parseRect(item.getAttribute(rectAttribute))
    const id = item.getAttribute(itemAttribute)
    const limits = parseLimits(item.getAttribute(limitsAttribute))
    const columns = Number(node.getAttribute(columnsAttribute)) || Infinity
    if (!isMode(mode) || origin === undefined || id === null) return
    // The gesture stays within the grid as it was when it started: the
    // columns, and down to the free row below the other items. Followed
    // further, the item would widen or lengthen the page, auto-scrolling would
    // chase the pointer and the page would grow without end.
    const others = [...node.querySelectorAll(`[${itemAttribute}]`)]
      .filter((other) => other !== item)
      .map((other) => parseRect(other.getAttribute(rectAttribute)))
      .filter((rect) => rect !== undefined)
    const othersBottom = Math.max(0, ...others.map((rect) => rect.y + rect.h))
    const bounds = {
      maxX: Math.max(0, columns - origin.w),
      maxY: Math.max(origin.y, othersBottom),
      maxH: Math.max(origin.h, Math.max(othersBottom, origin.y + origin.h) + 1 - origin.y)
    }

    const listening = new AbortController()
    const signal = { signal: listening.signal }
    const scroller = scrollerOf(node)
    const startScroll = { left: scroller?.scrollLeft ?? 0, top: scroller?.scrollTop ?? 0 }
    let phase: "pressed" | "dragging" | "cancelled" = "pressed"
    let pointer = { x: down.clientX, y: down.clientY }
    let pitch = { x: 1, y: 1, gapX: 0, gapY: 0 }
    let last = { a: Number.NaN, b: Number.NaN }
    let frame = 0

    const measure = () => {
      // The item's own box gives the cell pitch, whatever sizes the grid.
      const box = item.getBoundingClientRect()
      const style = getComputedStyle(node)
      const gapX = Number.parseFloat(style.columnGap) || 0
      const gapY = Number.parseFloat(style.rowGap) || 0
      pitch = { x: (box.width + gapX) / origin.w, y: (box.height + gapY) / origin.h, gapX, gapY }
    }

    const track = () => {
      const dx = pointer.x - down.clientX + (scroller?.scrollLeft ?? 0) - startScroll.left
      const dy = pointer.y - down.clientY + (scroller?.scrollTop ?? 0) - startScroll.top
      if (mode === "move") {
        const cellX = clamp(origin.x + dx / pitch.x, 0, bounds.maxX)
        const cellY = clamp(origin.y + dy / pitch.y, 0, bounds.maxY)
        item.style.setProperty("--grid-drag-x", `${(cellX - origin.x) * pitch.x}px`)
        item.style.setProperty("--grid-drag-y", `${(cellY - origin.y) * pitch.y}px`)
        const x = quantize(cellX)
        const y = quantize(cellY)
        if (x !== last.a || y !== last.b) report(GridGesture.Moved({ id, x, y }))
        last = { a: x, b: y }
      } else {
        const growX = mode === "s" ? 0 : dx
        const growY = mode === "e" ? 0 : dy
        // In cells, not rounded, and within the limits and the columns.
        const maxW = Math.min(limits.maxW, columns - origin.x)
        const cellsW = clamp(origin.w + growX / pitch.x, Math.min(limits.minW, maxW), maxW)
        const cellsH = clamp(origin.h + growY / pitch.y, limits.minH, Math.min(limits.maxH, bounds.maxH))
        item.style.setProperty("--grid-resize-w", `${cellsW * pitch.x - pitch.gapX}px`)
        item.style.setProperty("--grid-resize-h", `${cellsH * pitch.y - pitch.gapY}px`)
        const w = Math.max(1, Math.round(cellsW))
        const h = Math.max(1, Math.round(cellsH))
        if (w !== last.a || h !== last.b) report(GridGesture.Resized({ id, w, h }))
        last = { a: w, b: h }
      }
    }

    const scroll = () => {
      frame = 0
      if (phase !== "dragging" || scroller === null) return
      const viewport = scroller === document.scrollingElement
      const box = viewport
        ? { left: 0, top: 0, right: view?.innerWidth ?? 0, bottom: view?.innerHeight ?? 0 }
        : scroller.getBoundingClientRect()
      const before = { left: scroller.scrollLeft, top: scroller.scrollTop }
      scroller.scrollBy?.(toward(box.left, box.right, pointer.x), toward(box.top, box.bottom, pointer.y))
      if (scroller.scrollLeft === before.left && scroller.scrollTop === before.top) return
      track()
      frame = view?.requestAnimationFrame(scroll) ?? 0
    }

    const clear = () => {
      if (frame !== 0) view?.cancelAnimationFrame(frame)
      frame = 0
      for (const property of ["--grid-drag-x", "--grid-drag-y", "--grid-resize-w", "--grid-resize-h"]) {
        item.style.removeProperty(property)
      }
    }

    // The model draws the item at its new place a render after the release.
    // Until that render removes `data-gesture`, the variables keep the item
    // where the pointer left it; clearing them sooner showed it at its
    // starting cell for a frame. Then the item glides from there to its cell.
    const settle = () => {
      if (view === null) return clear()
      const before = item.getBoundingClientRect()
      const observer = new view.MutationObserver(() => {
        if (item.hasAttribute("data-gesture")) return
        done()
        const after = item.getBoundingClientRect()
        const reduced = view.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
        const offset = { x: before.left - after.left, y: before.top - after.top }
        if (mode !== "move" || reduced || item.isConnected === false || (offset.x === 0 && offset.y === 0)) return
        item.animate?.(
          [{ translate: `${offset.x}px ${offset.y}px` }, { translate: "0px 0px" }],
          { duration: 160, easing: "ease-out" }
        )
      })
      // In case no render follows, as when the item is gone.
      const fallback = view.setTimeout(() => {
        if (!item.hasAttribute("data-gesture")) done()
      }, 1000)
      const done = () => {
        observer.disconnect()
        view.clearTimeout(fallback)
        clear()
      }
      observer.observe(item, { attributes: true, attributeFilter: ["data-gesture"] })
    }

    const swallowClick = () => {
      if (view === null) return
      const swallow = (click: Event) => {
        click.stopImmediatePropagation()
        click.preventDefault()
      }
      view.addEventListener("click", swallow, { capture: true, once: true })
      view.setTimeout(() => view.removeEventListener("click", swallow, { capture: true }))
    }

    const end = (dropped: boolean) => {
      listening.abort()
      if (item.hasPointerCapture?.(down.pointerId) === true) item.releasePointerCapture(down.pointerId)
      active = undefined
      if (phase === "pressed") return clear()
      // Cancelled already: its settle clears the variables.
      if (phase === "cancelled") return
      settle()
      report(dropped ? GridGesture.Dropped({ id }) : GridGesture.Cancelled({ id }))
    }

    // Escape and lost capture end the gesture but keep listening, so the
    // release that follows doesn't click what is under the pointer.
    const cancel = () => {
      if (phase !== "dragging") return end(false)
      phase = "cancelled"
      settle()
      report(GridGesture.Cancelled({ id }))
    }

    const start = () => {
      phase = "dragging"
      measure()
      report(GridGesture.Started({ id, mode }))
      try {
        item.setPointerCapture?.(down.pointerId)
      } catch {
        // The pointer is gone already, as after a synthetic event.
      }
      item.addEventListener("lostpointercapture", (lost) => {
        if (lost.pointerId === down.pointerId) cancel()
      }, signal)
      const unselect = () => view?.getSelection()?.removeAllRanges()
      unselect()
      document.addEventListener("selectionchange", unselect, signal)
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || phase !== "dragging") return
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }, { ...signal, capture: true })
    }

    document.addEventListener("pointermove", (moved) => {
      if (moved.pointerId !== down.pointerId) return
      // A release the document never heard about: the target is unreliable.
      if (moved.buttons === 0) return end(false)
      if (phase === "cancelled") return
      pointer = { x: moved.clientX, y: moved.clientY }
      if (phase === "pressed") {
        if (Math.max(Math.abs(pointer.x - down.clientX), Math.abs(pointer.y - down.clientY)) < slop) return
        start()
      }
      track()
      if (frame === 0) frame = view?.requestAnimationFrame(scroll) ?? 0
    }, signal)
    document.addEventListener("pointerup", (up) => {
      if (up.pointerId !== down.pointerId) return
      if (phase !== "pressed") swallowClick()
      end(phase === "dragging")
    }, signal)
    document.addEventListener("pointercancel", (cancelled) => {
      if (cancelled.pointerId === down.pointerId) end(false)
    }, signal)
    // A second press from the same pointer means the release was missed.
    document.addEventListener("pointerdown", (again) => {
      if (again.pointerId === down.pointerId && again !== down) end(false)
    }, { ...signal, capture: true })
    document.addEventListener("dragstart", (event) => event.preventDefault(), signal)
    view?.addEventListener("blur", () => end(false), signal)
    active = { end }
  }

  node.addEventListener("pointerdown", onDown)
  return {
    cancel: () => active?.end(false),
    stop: () => {
      node.removeEventListener("pointerdown", onDown)
      active?.end(false)
    }
  }
}

/**
 * Tracks move and resize gestures on the items of a grid and reports
 * `GridGesture`s. Setting `disabled` cancels a gesture in progress and
 * ignores new presses.
 *
 * In a Scene, simulate a gesture with `mounted(TrackGrid, gesture)`.
 */
export const TrackGrid = Mount.makeStream(
  "TrackGrid",
  { args: TrackGridArgs },
  (node: HTMLElement, args, changes) =>
    Stream.callback<GridGesture>((queue) => {
      let disabled = args.disabled
      return Effect.acquireRelease(
        Effect.sync(() => follow(node, () => disabled, (gesture) => Queue.offerUnsafe(queue, gesture))),
        (tracker) => Effect.sync(() => tracker.stop())
      ).pipe(
        Effect.tap((tracker) =>
          Effect.forkScoped(Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              if (next.disabled && !disabled) tracker.cancel()
              disabled = next.disabled
            })))
        )
      )
    })
)
