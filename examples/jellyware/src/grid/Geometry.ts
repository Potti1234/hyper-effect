/**
 * The geometry of a grid layout: cells, sizes, rectangles and the size
 * limits of an item. Everything here is a Schema, so it can live in a
 * component's Model and be decoded from storage.
 */
import { Schema } from "effect"

const Coordinate = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Span = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

export const Cell = Schema.Struct({ x: Coordinate, y: Coordinate })
export type Cell = typeof Cell.Type

export const Size = Schema.Struct({ w: Span, h: Span })
export type Size = typeof Size.Type

export const Rect = Schema.Struct({ ...Cell.fields, ...Size.fields })
export type Rect = typeof Rect.Type

/** A rectangle that belongs to an item of the layout. */
export const Placement = Schema.Struct({ id: Schema.String, ...Rect.fields })
export type Placement = typeof Placement.Type

/** How small and how large an item may be, in cells. */
export const SizeLimits = Schema.Struct({ minW: Span, minH: Span, maxW: Span, maxH: Span })
export type SizeLimits = typeof SizeLimits.Type

export const unlimited: SizeLimits = {
  minW: 1,
  minH: 1,
  maxW: Number.MAX_SAFE_INTEGER,
  maxH: Number.MAX_SAFE_INTEGER
}

export const rectOf = ({ x, y, w, h }: Rect): Rect => ({ x, y, w, h })

export const sameRect = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

export const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The number of rows the rectangles take: down to the bottom of the lowest. */
export const bottom = (rects: ReadonlyArray<Rect>): number =>
  rects.reduce((rows, rect) => Math.max(rows, rect.y + rect.h), 0)

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

/**
 * The nearest rectangle that respects the limits and fits into `columns`,
 * as gridstack's `nodeBoundFix` does: the size is clamped to the limits and
 * the columns first. An item that then sticks out on the right moves left
 * when it is being placed, and gets narrower when it is being resized, so a
 * resize never moves the item's left edge.
 */
export const clampRect = (
  rect: Rect,
  limits: SizeLimits,
  columns: number,
  mode: "place" | "resize" = "place"
): Rect => {
  const maxW = Math.max(1, Math.min(limits.maxW, columns))
  const w = clamp(Math.round(rect.w), Math.min(limits.minW, maxW), maxW)
  const h = clamp(Math.round(rect.h), limits.minH, Math.max(limits.minH, limits.maxH))
  const x = Math.max(0, Math.round(rect.x))
  const y = Math.max(0, Math.round(rect.y))
  if (x + w <= columns) return { x, y, w, h }
  return mode === "resize" && x < columns
    ? { x, y, w: columns - x, h }
    : { x: columns - w, y, w, h }
}

/** Reading order: top to bottom, then left to right. */
export const byReadingOrder = (a: Rect, b: Rect): number => a.y - b.y || a.x - b.x
