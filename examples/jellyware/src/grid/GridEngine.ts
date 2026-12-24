/**
 * A pure layout engine for a grid of rectangular items: a port of what
 * gridstack's `GridStackEngine` decides in `mode: "float"`, without a DOM.
 *
 * Every function takes the items and returns new items. When nothing
 * changes it returns the very same array, so a caller can tell a no-op from
 * a change with `===`. Items keep their order and their extra fields: the
 * engine is generic over anything that has an `id` and a rectangle.
 *
 * What gridstack does in float mode, and where it is here:
 *
 * | gridstack | here |
 * | --- | --- |
 * | items stay where they are put; no gravity | every function; `compact` is opt-in |
 * | `_fixCollisions`: what an item lands on is pushed down below it, in a chain | `pushDownFrom` |
 * | `directionCollideCoverage`: a drag pushes only once it covers more than half of an item, from the side it comes from | `coveredItem`, used by `drag` |
 * | `moveNode` #2819: a diagonal drag that covers nothing retries along its main axis | `drag` |
 * | `_packNodes` in float mode: pushed items rise back toward where the gesture found them | `floatBack` |
 * | `nodeBoundFix`: limits and columns; a move shifts left, a resize gets narrower | `Geometry.clampRect` |
 * | `moveNode` for a resize: whatever the new size covers is pushed down, no coverage test | `resizeTo` |
 * | `column(n, "none")`: items keep x and w where they fit, are clamped, collisions pushed | `setColumns` |
 * | `cacheLayout` / `columnChanged`: going back to more columns restores the wider layout | `changeColumns`, `ColumnCache` |
 * | `layoutsNodesChange`: edits at fewer columns carry over to the cached wider layouts | `trackColumnCache` |
 * | `prepareNode`: a duplicate id gets a suffix (`_1`, `_2`…) | `normalize` |
 * | `findEmptyPosition`: a new item takes the first free cell, row by row | `findFreeCell` |
 *
 * Not ported, because the dashboard doesn't use them: `locked` items,
 * `maxRow`, swapping (gridstack swaps only outside float mode), sub-grids,
 * and dragging items in from outside the grid.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import {
  bottom,
  byReadingOrder,
  clampRect,
  overlaps,
  type Placement,
  Rect,
  rectOf,
  sameRect,
  type Size,
  type SizeLimits
} from "./Geometry"

export interface GridOptions<P extends Placement> {
  readonly columns: number
  /** The size limits of one item. Items without limits take `Geometry.unlimited`. */
  readonly limitsOf: (item: P) => SizeLimits
}

/** Where a dragged item is, in cells: its top left corner, not rounded. */
export interface DragPosition {
  readonly x: number
  readonly y: number
}

const withRect = <P extends Placement>(item: P, rect: Rect): P =>
  sameRect(item, rect) ? item : { ...item, x: rect.x, y: rect.y, w: rect.w, h: rect.h }

const sameItems = <P>(a: ReadonlyArray<P>, b: ReadonlyArray<P>): boolean =>
  a.length === b.length && a.every((item, i) => item === b[i])

const settledOrSame = <P>(items: ReadonlyArray<P>, next: ReadonlyArray<P>) => sameItems(items, next) ? items : next

/**
 * Pushes every item that overlaps `anchorId` down below it, and every item
 * those overlap below them, until nothing overlaps. The anchor never moves.
 * Items only ever move down, so this always ends. gridstack's
 * `_fixCollisions` in float mode.
 */
const pushDownFrom = <P extends Placement>(items: ReadonlyArray<P>, anchorId: string): ReadonlyArray<P> => {
  const current = new Map(items.map((item) => [item.id, item]))
  const queue = [anchorId]
  while (queue.length > 0) {
    const pusher = current.get(queue.shift()!)
    if (pusher === undefined) continue
    const pushed = [...current.values()]
      .filter((other) => other.id !== pusher.id && other.id !== anchorId && overlaps(pusher, other))
      .sort(byReadingOrder)
    for (const other of pushed) {
      current.set(other.id, withRect(other, { ...rectOf(other), y: pusher.y + pusher.h }))
      queue.push(other.id)
    }
  }
  return settledOrSame(items, items.map((item) => current.get(item.id) ?? item))
}

/**
 * Float mode's way back: every item a gesture pushed down rises toward the
 * row it had when the gesture started, to the highest free row on the way.
 * Like gridstack's `_packNodes`, it may pass over an item in between. The
 * gestured item itself stays.
 */
const floatBack = <P extends Placement>(
  items: ReadonlyArray<P>,
  origin: ReadonlyArray<P>,
  exceptId: string
): ReadonlyArray<P> => {
  const startRow = new Map(origin.map((item) => [item.id, item.y]))
  const current = new Map(items.map((item) => [item.id, item]))
  for (const item of [...items].sort(byReadingOrder)) {
    const start = startRow.get(item.id)
    if (item.id === exceptId || start === undefined || item.y <= start) continue
    const others = [...current.values()].filter((other) => other.id !== item.id)
    let rect = rectOf(item)
    for (let y = item.y - 1; y >= start; y--) {
      const candidate = { ...rect, y }
      if (!others.some((other) => overlaps(candidate, other))) rect = candidate
    }
    current.set(item.id, withRect(item, rect))
  }
  return settledOrSame(items, items.map((item) => current.get(item.id) ?? item))
}

/** Puts `id` at `rect` and pushes down whatever it now covers. */
const placeAt = <P extends Placement>(items: ReadonlyArray<P>, index: number, rect: Rect): ReadonlyArray<P> => {
  const item = items[index]!
  if (sameRect(item, rect)) return items
  const next = [...items]
  next[index] = withRect(item, rect)
  return pushDownFrom(next, item.id)
}

/**
 * Places `id` at `cell`, clamped to its limits and the columns, and pushes
 * whatever it lands on down. For keyboard moves and programmatic placement:
 * a pointer drag goes through `drag`, which only pushes what it covers
 * enough.
 */
export const move = <P extends Placement>(
  items: ReadonlyArray<P>,
  id: string,
  cell: { readonly x: number; readonly y: number },
  options: GridOptions<P>
): ReadonlyArray<P> => {
  const index = items.findIndex((item) => item.id === id)
  if (index === -1) return items
  const item = items[index]!
  return placeAt(items, index, clampRect({ ...rectOf(item), ...cell }, options.limitsOf(item), options.columns))
}

/**
 * Gives `id` a new size, clamped to its limits and to the columns right of
 * it, and pushes down what it now covers. Its left and top edges stay.
 */
export const resize = <P extends Placement>(
  items: ReadonlyArray<P>,
  id: string,
  size: Size,
  options: GridOptions<P>
): ReadonlyArray<P> => {
  const index = items.findIndex((item) => item.id === id)
  if (index === -1) return items
  const item = items[index]!
  return placeAt(items, index, clampRect({ ...rectOf(item), ...size }, options.limitsOf(item), options.columns, "resize"))
}

/**
 * Which of `candidates` the dragged item covers by more than half, coming
 * from `from` (where it was last placed) to `at` (where the pointer has it
 * now). gridstack's `directionCollideCoverage`: the swept area counts, and
 * only an axis on which the two started apart decides the coverage, so an
 * item already beside another can still pass it along the other axis.
 */
export const coveredItem = <P extends Placement>(
  from: Rect,
  at: DragPosition,
  candidates: ReadonlyArray<P>
): P | undefined => {
  const swept = {
    x: Math.min(from.x, at.x),
    y: Math.min(from.y, at.y),
    w: from.w + Math.abs(at.x - from.x),
    h: from.h + Math.abs(at.y - from.y)
  }
  let best: P | undefined
  let most = 0.5
  for (const candidate of candidates) {
    let yOver = Number.MAX_VALUE
    let xOver = Number.MAX_VALUE
    if (from.y + from.h <= candidate.y) yOver = (swept.y + swept.h - candidate.y) / candidate.h
    else if (from.y >= candidate.y + candidate.h) yOver = (candidate.y + candidate.h - swept.y) / candidate.h
    if (from.x + from.w <= candidate.x) xOver = (swept.x + swept.w - candidate.x) / candidate.w
    else if (from.x >= candidate.x + candidate.w) xOver = (candidate.x + candidate.w - swept.x) / candidate.w
    const over = Math.min(xOver, yOver)
    if (over > most) {
      most = over
      best = candidate
    }
  }
  return best
}

/**
 * One step of a pointer drag, from the layout of the previous step:
 *
 * 1. The item's cell is `at` rounded, kept inside the columns.
 * 2. A free cell: the item goes there.
 * 3. A cell over other items: it goes there only when it covers one of them
 *    by more than half (`coveredItem`), and pushes them down.
 * 4. Not covered enough on a diagonal: it tries again along the axis it moved
 *    most on, so it slides along a neighbor instead of sticking.
 * 5. Otherwise it stays where the last step put it.
 *
 * Whatever an earlier step pushed rises back toward its place in `origin`,
 * the layout when the drag started (`floatBack`).
 */
export const drag = <P extends Placement>(
  current: ReadonlyArray<P>,
  origin: ReadonlyArray<P>,
  id: string,
  at: DragPosition,
  options: GridOptions<P>
): ReadonlyArray<P> => {
  const index = current.findIndex((item) => item.id === id)
  if (index === -1) return current
  const item = current[index]!
  const target = clampRect({ ...rectOf(item), x: Math.round(at.x), y: Math.round(at.y) }, options.limitsOf(item), options.columns)
  if (sameRect(item, target)) return current
  const others = current.filter((other) => other.id !== id)
  const tryAt = (rect: Rect): ReadonlyArray<P> | undefined => {
    const hit = others.filter((other) => overlaps(rect, other))
    if (hit.length === 0 || coveredItem(item, at, hit) !== undefined) return placeAt(current, index, rect)
    return undefined
  }
  let next = tryAt(target)
  if (next === undefined && target.x !== item.x && target.y !== item.y) {
    const horizontal = Math.abs(target.x - item.x) >= Math.abs(target.y - item.y)
    next = tryAt(horizontal ? { ...target, y: item.y } : { ...target, x: item.x })
  }
  return next === undefined ? current : floatBack(next, origin, id)
}

/**
 * One step of a resize gesture, from the layout of the previous step: the
 * new size is clamped (`resize`) and pushes down what it covers, with no
 * coverage test, and what an earlier step pushed rises back.
 */
export const resizeTo = <P extends Placement>(
  current: ReadonlyArray<P>,
  origin: ReadonlyArray<P>,
  id: string,
  size: Size,
  options: GridOptions<P>
): ReadonlyArray<P> => {
  const next = resize(current, id, size, options)
  return next === current ? current : floatBack(next, origin, id)
}

/**
 * Places clamped items the way gridstack adds them after a column change:
 * from the last in reading order to the first, each pushing down what it
 * lands on, so earlier items keep their place.
 */
const placeAll = <P extends Placement>(items: ReadonlyArray<P>, options: GridOptions<P>): ReadonlyArray<P> => {
  let placed: ReadonlyArray<P> = []
  for (const item of [...items].sort(byReadingOrder).reverse()) {
    placed = pushDownFrom([...placed, withRect(item, clampRect(item, options.limitsOf(item), options.columns))], item.id)
  }
  const byId = new Map(placed.map((item) => [item.id, item]))
  return settledOrSame(items, items.map((item) => byId.get(item.id) ?? item))
}

/**
 * Changes the number of columns without a layout to go back to
 * (gridstack's `column(n, "none")`): items keep their column and width where
 * they fit; one that is too wide gets narrower, one that sticks out moves
 * left, and what they then overlap moves down.
 */
export const setColumns = <P extends Placement>(items: ReadonlyArray<P>, options: GridOptions<P>): ReadonlyArray<P> =>
  placeAll(items, options)

/** An item's place at some number of columns. Rows carry over from the live layout, so `h` isn't kept. */
export const CachedPlace = Schema.Struct({ id: Schema.String, x: Schema.Int, y: Schema.Int, w: Schema.Int })
export type CachedPlace = typeof CachedPlace.Type

/** The layouts the grid had at more columns, to go back to. */
export const ColumnCache = Schema.Array(Schema.Struct({ columns: Schema.Int, places: Schema.Array(CachedPlace) }))
export type ColumnCache = typeof ColumnCache.Type

const placesOf = (items: ReadonlyArray<Placement>): ReadonlyArray<CachedPlace> =>
  items.map(({ id, x, y, w }) => ({ id, x, y, w }))

/**
 * Changes the number of columns and remembers what fewer columns lose:
 *
 * - Fewer columns: the layout at `from` is cached, then `setColumns`.
 * - More columns, cached: items take their cached column, row and width
 *   (their height stays), new items keep theirs; then `setColumns`.
 * - More columns, not cached, but cached at even more: that wider layout,
 *   clamped (gridstack's fallback to its widest cache).
 */
export const changeColumns = <P extends Placement>(
  items: ReadonlyArray<P>,
  from: number,
  cache: ColumnCache,
  options: GridOptions<P>
): { readonly items: ReadonlyArray<P>; readonly cache: ColumnCache } => {
  const to = options.columns
  if (to === from) return { items, cache }
  if (to < from) {
    const nextCache = [...cache.filter((layout) => layout.columns !== from), { columns: from, places: placesOf(items) }]
    return { items: setColumns(items, options), cache: nextCache }
  }
  const widest = cache.reduce<ColumnCache[number] | undefined>(
    (found, layout) => found === undefined || layout.columns > found.columns ? layout : found,
    undefined
  )
  const cached = cache.find((layout) => layout.columns === to) ??
    (widest !== undefined && widest.columns !== from && widest.columns > to ? widest : undefined)
  if (cached === undefined) return { items: setColumns(items, options), cache }
  const places = new Map(cached.places.map((place) => [place.id, place]))
  const restored = items.map((item) => {
    const place = places.get(item.id)
    return place === undefined ? item : withRect(item, { x: place.x, y: place.y, w: place.w, h: item.h })
  })
  return { items: placeAll(restored, options), cache }
}

/**
 * Carries an edit made at `columns` over to the cached layouts, as
 * gridstack's `layoutsNodesChange` does: at more columns, a changed row moves
 * by the same amount, a changed column or width scales; layouts at fewer
 * columns are dropped, to be made again when needed.
 */
export const trackColumnCache = (
  cache: ColumnCache,
  before: ReadonlyArray<Placement>,
  after: ReadonlyArray<Placement>,
  columns: number
): ColumnCache => {
  if (cache.length === 0 || before === after) return cache
  const was = new Map(before.map((item) => [item.id, item]))
  return cache.filter((layout) => layout.columns >= columns).map((layout) => {
    if (layout.columns === columns) return layout
    const ratio = layout.columns / columns
    const now = new Map(after.map((item) => [item.id, item]))
    return {
      columns: layout.columns,
      places: layout.places.flatMap((place) => {
        const item = now.get(place.id)
        if (item === undefined) return []
        const old = was.get(place.id)
        if (old === undefined) return [place]
        return [{
          id: place.id,
          y: item.y === old.y ? place.y : Math.max(0, place.y + item.y - old.y),
          x: item.x === old.x ? place.x : Math.max(0, Math.round(item.x * ratio)),
          w: item.w === old.w ? place.w : Math.max(1, Math.round(item.w * ratio))
        }]
      })
    }
  })
}

/** Gravity: moves every item up as far as it goes, in reading order. */
export const compact = <P extends Placement>(items: ReadonlyArray<P>): ReadonlyArray<P> => {
  const placed: Array<P> = []
  const compacted = new Map<string, P>()
  for (const item of [...items].sort(byReadingOrder)) {
    let rect = rectOf(item)
    while (rect.y > 0 && !placed.some((other) => overlaps({ ...rect, y: rect.y - 1 }, other))) {
      rect = { ...rect, y: rect.y - 1 }
    }
    const next = withRect(item, rect)
    placed.push(next)
    compacted.set(item.id, next)
  }
  return settledOrSame(items, items.map((item) => compacted.get(item.id) ?? item))
}

/**
 * The first free cell for an item of `size`, row by row from the top left
 * (gridstack's `findEmptyPosition`). Without room in the occupied rows, the
 * first row below them.
 */
export const findFreeCell = (
  rects: ReadonlyArray<Rect>,
  columns: number,
  size: Size
): { readonly x: number; readonly y: number } => {
  const w = Math.min(size.w, columns)
  const rows = bottom(rects)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x + w <= columns; x++) {
      const candidate = { x, y, w, h: size.h }
      if (!rects.some((rect) => overlaps(rect, candidate))) return { x, y }
    }
  }
  return { x: 0, y: rows }
}

/** What `normalize` had to change in a stored layout so it can be shown. */
export const Repair = UiSchema.TaggedEnum({
  /** The item broke its limits or stuck out of the grid. */
  Clamped: { id: Schema.String, from: Rect, to: Rect },
  /** The item overlapped another and moved down. */
  Displaced: { id: Schema.String, from: Rect, to: Rect },
  /** A second item used the same id. It was kept under a new one. */
  Renamed: { id: Schema.String, to: Schema.String }
})
export type Repair = typeof Repair.Type

/** Places items in reading order, each at the first free row at or below its own: how a stored layout loads. */
const settle = <P extends Placement>(items: ReadonlyArray<P>): ReadonlyArray<P> => {
  const placed: Array<P> = []
  const settled = new Map<string, P>()
  for (const item of [...items].sort(byReadingOrder)) {
    let rect = rectOf(item)
    let blocker = placed.find((other) => overlaps(rect, other))
    while (blocker !== undefined) {
      rect = { ...rect, y: blocker.y + blocker.h }
      blocker = placed.find((other) => overlaps(rect, other))
    }
    const next = withRect(item, rect)
    placed.push(next)
    settled.set(item.id, next)
  }
  return settledOrSame(items, items.map((item) => settled.get(item.id) ?? item))
}

/**
 * Makes a layout from outside (storage, an older version, another client)
 * valid: unique ids, every item within its limits and the columns, no
 * overlaps. Returns the layout and every repair it made, so the caller can
 * show or log them instead of the layout silently changing.
 */
export const normalize = <P extends Placement>(
  items: ReadonlyArray<P>,
  options: GridOptions<P>
): { readonly items: ReadonlyArray<P>; readonly repairs: ReadonlyArray<Repair> } => {
  const repairs: Array<Repair> = []
  const used = new Set(items.map((item) => item.id))
  const seen = new Set<string>()
  const unique = items.map((item) => {
    if (!seen.has(item.id)) {
      seen.add(item.id)
      return item
    }
    let n = 1
    while (used.has(`${item.id}_${n}`)) n++
    const id = `${item.id}_${n}`
    used.add(id)
    seen.add(id)
    repairs.push(Repair.Renamed({ id: item.id, to: id }))
    return { ...item, id }
  })
  const clamped = unique.map((item) => {
    const rect = clampRect(item, options.limitsOf(item), options.columns)
    if (!sameRect(item, rect)) repairs.push(Repair.Clamped({ id: item.id, from: rectOf(item), to: rect }))
    return withRect(item, rect)
  })
  const settled = settle(clamped)
  settled.forEach((item, i) => {
    const before = clamped[i]!
    if (item !== before) repairs.push(Repair.Displaced({ id: item.id, from: rectOf(before), to: rectOf(item) }))
  })
  return { items: repairs.length === 0 ? items : settled, repairs }
}
