/**
 * What a dashboard is, as it is stored: a name, a number of columns and the
 * blocks with their place and configuration. A block's configuration is
 * plain JSON here; its block definition decodes it with its own Schema, so
 * the layout stays readable when a block type is unknown or outdated.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Placement } from "../grid/Geometry"

export const BlockItem = Schema.Struct({
  ...Placement.fields,
  type: Schema.String,
  /** The version of the block's configuration format, for migrations. */
  configVersion: Schema.Int,
  config: Schema.Json
})
export type BlockItem = typeof BlockItem.Type

export const DashboardLayout = Schema.Struct({
  name: Schema.String,
  columns: Schema.Int,
  items: Schema.Array(BlockItem)
})
export type DashboardLayout = typeof DashboardLayout.Type

export const AccessLevel = Schema.Literals(["owner", "editor", "viewer"])
export type AccessLevel = typeof AccessLevel.Type

export const canEdit = (access: AccessLevel): boolean => access !== "viewer"

/** A saved dashboard. `revision` grows with every save and guards against lost updates. */
export const DashboardDocument = Schema.Struct({
  id: Schema.String,
  revision: Schema.Int,
  access: AccessLevel,
  layout: DashboardLayout
})
export type DashboardDocument = typeof DashboardDocument.Type

export const DashboardSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  access: AccessLevel
})
export type DashboardSummary = typeof DashboardSummary.Type

/** An unsaved edit kept between visits, and the revision it started from. */
export const CachedDraft = Schema.Struct({
  layout: DashboardLayout,
  baseRevision: Schema.Int
})
export type CachedDraft = typeof CachedDraft.Type

export interface DashboardLimits {
  readonly minColumns: number
  readonly maxColumns: number
  readonly maxItems: number
  readonly maxNameLength: number
}

export const defaultLimits: DashboardLimits = {
  minColumns: 4,
  maxColumns: 8,
  maxItems: 100,
  maxNameLength: 100
}

/** Why a layout can't be saved as it is. */
export const LayoutProblem = UiSchema.TaggedEnum({
  EmptyName: {},
  NameTooLong: { max: Schema.Int },
  TooManyBlocks: { max: Schema.Int },
  ColumnsOutOfRange: { min: Schema.Int, max: Schema.Int }
})
export type LayoutProblem = typeof LayoutProblem.Type

export const layoutProblems = (layout: DashboardLayout, limits: DashboardLimits): ReadonlyArray<LayoutProblem> => {
  const problems: Array<LayoutProblem> = []
  const name = layout.name.trim()
  if (name === "") problems.push(LayoutProblem.EmptyName())
  if (name.length > limits.maxNameLength) problems.push(LayoutProblem.NameTooLong({ max: limits.maxNameLength }))
  if (layout.items.length > limits.maxItems) problems.push(LayoutProblem.TooManyBlocks({ max: limits.maxItems }))
  if (layout.columns < limits.minColumns || layout.columns > limits.maxColumns) {
    problems.push(LayoutProblem.ColumnsOutOfRange({ min: limits.minColumns, max: limits.maxColumns }))
  }
  return problems
}

export const describeProblem = LayoutProblem.match({
  EmptyName: () => "Give the dashboard a name.",
  NameTooLong: ({ max }) => `The name can be at most ${max} characters long.`,
  TooManyBlocks: ({ max }) => `A dashboard holds at most ${max} blocks.`,
  ColumnsOutOfRange: ({ min, max }) => `A dashboard has between ${min} and ${max} columns.`
})

/** Whether two layouts would save the same. */
export const sameLayout = (a: DashboardLayout, b: DashboardLayout): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b)
