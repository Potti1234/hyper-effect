/**
 * Editing a dashboard: the working copy, its undo history and the gesture in
 * progress, as pure functions over a Schema value.
 *
 * Each function returns the same value when nothing changes, so the
 * component can skip work (and persistence) with `===`.
 *
 * A gesture is one step in the history however many cells it crosses: the
 * layout from before it is recorded when it is dropped, not on every
 * preview. A cancelled gesture puts the layout back as it was.
 *
 * The session also keeps the layouts the grid had at more columns
 * (`GridEngine.ColumnCache`), so going back to more columns restores them.
 * Every step carries its change over to them. Undo and redo forget them:
 * they described a history that is no longer the current one.
 */
import { Schema } from "effect"
import * as GridEngine from "../grid/GridEngine"
import { Rect, sameRect } from "../grid/Geometry"
import { GestureMode } from "../grid/TrackGrid"
import { BlockItem, DashboardLayout, sameLayout } from "./Layout"

export const Gesture = Schema.Struct({
  id: Schema.String,
  mode: GestureMode,
  /** The items when the gesture started. Every preview is computed from these. */
  origin: Schema.Array(BlockItem),
  /** Where the item would land now. */
  target: Rect
})
export type Gesture = typeof Gesture.Type

/** Consecutive changes that count as one step: typing the name, nudging with keys. */
export const Coalescing = Schema.NullOr(Schema.String)

export const Editing = Schema.Struct({
  draft: DashboardLayout,
  past: Schema.Array(DashboardLayout),
  future: Schema.Array(DashboardLayout),
  coalescing: Coalescing,
  gesture: Schema.NullOr(Gesture),
  columnCache: GridEngine.ColumnCache
})
export type Editing = typeof Editing.Type

/** How many steps undo goes back at most. */
export const historyLimit = 100

export const start = (layout: DashboardLayout): Editing => ({
  draft: layout,
  past: [],
  future: [],
  coalescing: null,
  gesture: null,
  columnCache: []
})

const tracked = (editing: Editing, before: DashboardLayout, after: DashboardLayout): GridEngine.ColumnCache =>
  GridEngine.trackColumnCache(editing.columnCache, before.items, after.items, after.columns)

/**
 * `next` as a step of its own: the current layout goes on the undo stack.
 * A step that changes the columns passes the cache `GridEngine.changeColumns`
 * made; any other step carries its change over to the cache.
 */
export const step = (
  editing: Editing,
  next: DashboardLayout,
  coalesce: string | null = null,
  columnCache?: GridEngine.ColumnCache
): Editing => {
  if (next === editing.draft || editing.gesture !== null) return editing
  const cache = columnCache ?? tracked(editing, editing.draft, next)
  if (coalesce !== null && editing.coalescing === coalesce) {
    return { ...editing, draft: next, future: [], columnCache: cache }
  }
  return {
    ...editing,
    draft: next,
    past: [...editing.past, editing.draft].slice(-historyLimit),
    future: [],
    coalescing: coalesce,
    columnCache: cache
  }
}

/** Ends coalescing, so the next change is a step of its own. */
export const settle = (editing: Editing): Editing =>
  editing.coalescing === null ? editing : { ...editing, coalescing: null }

export const canUndo = (editing: Editing): boolean => editing.past.length > 0 && editing.gesture === null
export const canRedo = (editing: Editing): boolean => editing.future.length > 0 && editing.gesture === null

export const undo = (editing: Editing): Editing => {
  const previous = editing.past.at(-1)
  if (previous === undefined || editing.gesture !== null) return editing
  return {
    ...editing,
    draft: previous,
    past: editing.past.slice(0, -1),
    future: [editing.draft, ...editing.future],
    coalescing: null,
    columnCache: []
  }
}

export const redo = (editing: Editing): Editing => {
  const [next, ...rest] = editing.future
  if (next === undefined || editing.gesture !== null) return editing
  return {
    ...editing,
    draft: next,
    past: [...editing.past, editing.draft],
    future: rest,
    coalescing: null,
    columnCache: []
  }
}

export const beginGesture = (editing: Editing, id: string, mode: GestureMode): Editing => {
  const item = editing.draft.items.find((candidate) => candidate.id === id)
  if (item === undefined || editing.gesture !== null) return editing
  return {
    ...settle(editing),
    gesture: { id, mode, origin: editing.draft.items, target: { x: item.x, y: item.y, w: item.w, h: item.h } }
  }
}

/**
 * Shows the layout `arrange` makes. It gets the layout when the gesture
 * started and the current preview: gridstack's rules work step by step from
 * the preview, and pushed items float back toward the start.
 */
export const previewGesture = (
  editing: Editing,
  arrange: (origin: ReadonlyArray<BlockItem>, current: ReadonlyArray<BlockItem>, gesture: Gesture) => ReadonlyArray<BlockItem>
): Editing => {
  const gesture = editing.gesture
  if (gesture === null) return editing
  const items = arrange(gesture.origin, editing.draft.items, gesture)
  const item = items.find((candidate) => candidate.id === gesture.id)
  if (item === undefined) return editing
  const target = { x: item.x, y: item.y, w: item.w, h: item.h }
  if (items === editing.draft.items && sameRect(target, gesture.target)) return editing
  return {
    ...editing,
    draft: { ...editing.draft, items },
    gesture: sameRect(target, gesture.target) ? gesture : { ...gesture, target }
  }
}

/** Keeps the previewed layout as one step. A drop where it started is no step. */
export const dropGesture = (editing: Editing): Editing => {
  const gesture = editing.gesture
  if (gesture === null) return editing
  const before = { ...editing.draft, items: gesture.origin }
  const done = { ...editing, gesture: null }
  return sameLayout(before, editing.draft)
    ? { ...done, draft: before }
    : {
      ...done,
      past: [...editing.past, before].slice(-historyLimit),
      future: [],
      columnCache: tracked(editing, before, editing.draft)
    }
}

export const cancelGesture = (editing: Editing): Editing => {
  const gesture = editing.gesture
  if (gesture === null) return editing
  return { ...editing, draft: { ...editing.draft, items: gesture.origin }, gesture: null }
}
