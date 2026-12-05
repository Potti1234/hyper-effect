import { Effect, Queue, Schema as S, Stream } from 'effect'
import { Mount, UiSchema, type View } from 'effect/ui'
import { Html, HtmlKeyboard } from 'effect/ui/html'

import { ChartEvent, type ChartProps, ChartProps as Props } from './chart-contract'
import {
  type Layout,
  areDates,
  areaPath,
  barPath,
  formatValue,
  layout,
  linePath,
  nearestIndex,
  tickEvery,
  xLabel,
  xOf,
  xTitle,
  yOf,
} from './chart-geometry'

/* The chart island: an Effect UI component in the browser. The page sends
   the data as props; everything a reader does to look at it (the x under
   the pointer or the arrow keys, the tooltip, hiding a series, the table
   view) stays here. A click goes out as an event only when the page asked
   for clicks.

   Colours come from --series-1 … --series-8 (styles.css), in the order the
   series were given, so a hidden series never repaints the others. */

// MODEL

export const Model = S.Struct({
  /** The plot's width in pixels, measured. */
  width: S.Number,
  /** The x position shown in the tooltip. */
  active: S.NullOr(S.Number),
  /** Series the reader hid, by id. */
  hidden: S.Array(S.String),
  table: S.Boolean,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = UiSchema.TaggedEnum({
  MeasuredPlot: { width: S.Number },
  MovedPointer: { x: S.Number, y: S.Number },
  LeftPlot: {},
  ClickedPlot: { x: S.Number, y: S.Number },
  PressedKey: { key: S.String },
  ClickedLegend: { id: S.String },
  ClickedTable: {},
})
export type Message = typeof Message.Type

type PlotMessage =
  | ReturnType<typeof Message.MeasuredPlot>
  | ReturnType<typeof Message.MovedPointer>
  | ReturnType<typeof Message.LeftPlot>
  | ReturnType<typeof Message.ClickedPlot>

/** The plot's width, and the pointer over it (relative to the plot). */
const TrackPlot = Mount.makeStream('TrackChartPlot', {}, (element: HTMLElement) =>
  Stream.callback<PlotMessage>(queue =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const at = (event: PointerEvent | MouseEvent) => {
            const box = element.getBoundingClientRect()
            return { x: event.clientX - box.left, y: event.clientY - box.top }
          }
          const observer = new ResizeObserver(entries => {
            const width = entries[0]?.contentRect.width ?? 0
            if (width > 0) Queue.offerUnsafe(queue, Message.MeasuredPlot({ width: Math.round(width) }))
          })
          observer.observe(element)
          const move = (event: PointerEvent) => Queue.offerUnsafe(queue, Message.MovedPointer(at(event)))
          const leave = () => Queue.offerUnsafe(queue, Message.LeftPlot())
          const click = (event: MouseEvent) => Queue.offerUnsafe(queue, Message.ClickedPlot(at(event)))
          element.addEventListener('pointermove', move)
          element.addEventListener('pointerleave', leave)
          element.addEventListener('click', click)
          return () => {
            observer.disconnect()
            element.removeEventListener('pointermove', move)
            element.removeEventListener('pointerleave', leave)
            element.removeEventListener('click', click)
          }
        }),
        stop => Effect.sync(stop),
      )
      return yield* Effect.never
    }),
  ),
)

// DERIVED

/** The series shown, each with its colour slot (its place in the props). */
const shown = (props: ChartProps, model: Model) =>
  props.series.flatMap((series, slot) => (model.hidden.includes(series.id) ? [] : [{ series, slot }]))

const format = (props: ChartProps) => (value: number) => formatValue(value, props.decimals, props.unit)

const layoutOf = (props: ChartProps, model: Model): Layout =>
  layout({
    kind: props.kind,
    series: shown(props, model).map(each => each.series),
    length: props.x.length,
    stacked: props.stacked,
    width: model.width,
    height: props.height,
    format: value => formatValue(value, props.decimals, ''),
    integer: props.decimals === 0,
  })

/** The active x, when the props still have it. */
const activeOf = (props: ChartProps, model: Model): number | null =>
  model.active !== null && model.active < props.x.length ? model.active : null

/** The series of the bar under a point of the plot; null outside bars. */
const barAt = (props: ChartProps, model: Model, geometry: Layout, index: number, x: number, y: number): string | null => {
  const visible = shown(props, model)
  if (props.kind !== 'bar' || visible.length === 0) return null
  if (!props.stacked) {
    const inner = geometry.band * 0.72
    const start = geometry.band * index + (geometry.band - inner) / 2
    const at = Math.floor(((x - start) / inner) * visible.length)
    return visible[at]?.series.id ?? null
  }
  const hit = visible.findIndex((_, at) => {
    const segment = geometry.segments[at]?.[index]
    if (segment === undefined || segment.value === null) return false
    const a = yOf(geometry, segment.base)
    const b = yOf(geometry, segment.top)
    return y >= Math.min(a, b) - 2 && y <= Math.max(a, b) + 2
  })
  return visible[hit]?.series.id ?? null
}

const KEYS = ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape', 'Enter'] as const

// VIEW HELPERS

const color = (slot: number) => `var(--series-${(slot % 8) + 1})`

/** A short stroke in a series' colour: the key of a line (and of every
 *  tooltip row). */
const lineKey = (h: Html.H<Message>, slot: number) =>
  h.span.class('inline-block h-0.5 w-3 shrink-0 rounded-full').style({ background: color(slot) })

/** A small square: the key of a bar or an area in the legend. */
const boxKey = (h: Html.H<Message>, slot: number) =>
  h.span.class('inline-block size-2.5 shrink-0 rounded-[2px]').style({ background: color(slot) })

const legend = (h: Html.H<Message>, props: ChartProps, model: Model) =>
  props.series.length < 2
    ? []
    : props.series.map((series, slot) => {
        const off = model.hidden.includes(series.id)
        return h.button
          .attrs({
            type: 'button',
            'data-series': series.id,
            'aria-pressed': off ? 'false' : 'true',
            title: off ? `Show ${series.label}` : `Hide ${series.label}`,
          })
          .class(
            'inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-[11.5px] text-muted-foreground hover:bg-accent hover:text-foreground',
            off && 'opacity-45 line-through',
          )
          .on('click', Message.ClickedLegend({ id: series.id }))
          .children(props.kind === 'line' ? lineKey(h, slot) : boxKey(h, slot), series.label)
      })

const header = (h: Html.H<Message>, props: ChartProps, model: Model) =>
  h.div
    .class('flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1')
    .children(
      ...legend(h, props, model),
      h.span.class('flex-1'),
      h.button
        .attrs({ type: 'button', 'data-chart-table': '', 'aria-pressed': model.table ? 'true' : 'false' })
        .class('rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground')
        .on('click', Message.ClickedTable())
        .children(model.table ? 'Chart' : 'Table'),
    )

const tableView = (h: Html.H<Message>, props: ChartProps) => {
  const dates = areDates(props.x)
  const value = (number: number | null) => (number === null ? '–' : format(props)(number))
  return h.div
    .class('overflow-auto rounded-md border')
    .style({ maxHeight: `${props.height}px` })
    .children(
      h.table
        .class('w-full text-[12px] tabular-nums')
        .children(
          h.caption.class('sr-only').children(props.label),
          h.thead
            .class('sticky top-0 bg-muted text-muted-foreground')
            .children(
              h.tr.children(
                h.th.attr('scope', 'col').class('px-2 py-1 text-left font-medium'),
                ...props.series.map(series => h.th.attr('scope', 'col').class('px-2 py-1 text-right font-medium').children(series.label)),
              ),
            ),
          h.tbody.children(
            ...props.x.map((x, index) =>
              h.tr
                .class('border-t')
                .children(
                  h.th.attr('scope', 'row').class('px-2 py-1 text-left font-normal text-muted-foreground').children(xTitle(x, dates)),
                  ...props.series.map(series => h.td.class('px-2 py-1 text-right').children(value(series.values[index] ?? null))),
                ),
            ),
          ),
        ),
    )
}

const axes = (h: Html.H<Message>, props: ChartProps, geometry: Layout): ReadonlyArray<View.Content<Message>> => {
  const dates = areDates(props.x)
  const labels = props.x.map(x => xLabel(x, dates))
  const every = tickEvery(geometry.plotWidth, labels)
  const length = props.x.length
  return [
    ...geometry.yTicks.map(tick =>
      h.g.children(
        h.line
          .attrs({
            x1: '0',
            x2: String(geometry.plotWidth),
            y1: String(yOf(geometry, tick)),
            y2: String(yOf(geometry, tick)),
            'stroke-width': '1',
          })
          .class(tick === 0 ? 'stroke-muted-foreground/50' : 'stroke-border'),
        h.svgText
          .attrs({ x: '-8', y: String(yOf(geometry, tick)), 'text-anchor': 'end', 'dominant-baseline': 'middle' })
          .class('fill-muted-foreground text-[11px] tabular-nums')
          .children(formatValue(tick, props.decimals, '')),
      ),
    ),
    ...labels.flatMap((label, index) =>
      index % every !== 0
        ? []
        : [
            h.svgText
              .attrs({
                x: String(xOf(geometry, props.kind, index, length)),
                y: String(geometry.plotHeight + 16),
                'text-anchor': props.kind !== 'bar' && index === 0 ? 'start' : props.kind !== 'bar' && index === length - 1 ? 'end' : 'middle',
              })
              .class('fill-muted-foreground text-[11px]')
              .children(label),
          ],
    ),
  ]
}

const marks = (h: Html.H<Message>, props: ChartProps, model: Model, geometry: Layout): ReadonlyArray<View.Content<Message>> => {
  const visible = shown(props, model)
  const length = props.x.length
  const active = activeOf(props, model)
  const zero = yOf(geometry, Math.max(geometry.yMin, Math.min(0, geometry.yMax)))
  if (props.kind === 'bar') {
    const inner = geometry.band * 0.72
    const groups = props.stacked ? 1 : Math.max(1, visible.length)
    const width = Math.max(1, (inner - (groups - 1) * 2) / groups)
    // The topmost segment of a stack is the one with the rounded end.
    const topmost = (index: number) => visible.reduce((last, _, at) => ((geometry.segments[at]?.[index]?.value ?? 0) === 0 ? last : at), -1)
    return visible.flatMap(({ series, slot }, at) =>
      Array.from({ length }, (_, index) => {
        const segment = geometry.segments[at]?.[index]
        if (segment === undefined || segment.value === null || segment.value === 0) return []
        const left = geometry.band * index + (geometry.band - inner) / 2 + (props.stacked ? 0 : at * (width + 2))
        const y0 = yOf(geometry, segment.base)
        const y1 = yOf(geometry, segment.top)
        // A 2px gap between stacked segments.
        const gap = props.stacked && segment.base !== 0 ? (y1 < y0 ? -2 : 2) : 0
        const dimmed = active !== null && active !== index
        return [
          h.path
            .attrs({ d: barPath(left, width, y0 + gap, y1, !props.stacked || topmost(index) === at), 'data-bar': `${series.id}:${index}` })
            .style({ fill: color(slot), opacity: dimmed ? '0.55' : '1', transition: 'opacity 120ms' }),
        ]
      }).flat(),
    )
  }
  return visible.flatMap(({ series, slot }, at) => {
    const segments = geometry.segments[at] ?? []
    const points = segments.map((segment, index) =>
      segment.value === null ? null : ([xOf(geometry, props.kind, index, length), yOf(geometry, segment.top)] as const),
    )
    const area =
      props.kind === 'area'
        ? [
            h.path
              .attr(
                'd',
                areaPath(
                  segments.map((segment, index) =>
                    segment.value === null
                      ? null
                      : ([xOf(geometry, 'area', index, length), yOf(geometry, segment.top), props.stacked ? yOf(geometry, segment.base) : zero] as const),
                  ),
                ),
              )
              .style({ fill: color(slot), opacity: props.stacked ? '0.85' : '0.16' }),
          ]
        : []
    // A lone point between gaps has no line: a dot shows it.
    const lone = points.flatMap((point, index) =>
      point !== null && points[index - 1] == null && points[index + 1] == null
        ? [h.circle.attrs({ cx: String(point[0]), cy: String(point[1]), r: '2.5' }).style({ fill: color(slot) })]
        : [],
    )
    return [
      ...area,
      h.path
        .attrs({
          d: linePath(points),
          'data-line': series.id,
          fill: 'none',
          'stroke-width': '2',
          'stroke-linejoin': 'round',
          'stroke-linecap': 'round',
        })
        .style({ stroke: props.kind === 'area' && props.stacked ? 'var(--background)' : color(slot) }),
      ...lone,
    ]
  })
}

/** The hover layer: a band behind bars, or a hairline with a dot on each
 *  line at the active x. */
const hover = (h: Html.H<Message>, props: ChartProps, model: Model, geometry: Layout): ReadonlyArray<View.Content<Message>> => {
  const index = activeOf(props, model)
  if (index === null) return []
  const x = xOf(geometry, props.kind, index, props.x.length)
  if (props.kind === 'bar') {
    return [
      h.rect
        .attrs({ x: String(geometry.band * index), y: '0', width: String(geometry.band), height: String(geometry.plotHeight) })
        .class('fill-muted/60'),
    ]
  }
  return [
    h.line
      .attrs({ x1: String(x), x2: String(x), y1: '0', y2: String(geometry.plotHeight), 'stroke-width': '1' })
      .class('stroke-muted-foreground/60'),
    ...shown(props, model).flatMap(({ slot }, at) => {
      const segment = geometry.segments[at]?.[index]
      if (segment === undefined || segment.value === null) return []
      return [
        h.circle
          .attrs({ cx: String(x), cy: String(yOf(geometry, segment.top)), r: '4', 'stroke-width': '2' })
          .style({ fill: color(slot), stroke: 'var(--background)' }),
      ]
    }),
  ]
}

const tooltip = (h: Html.H<Message>, props: ChartProps, model: Model, geometry: Layout) => {
  const index = activeOf(props, model)
  if (index === null) return undefined
  const dates = areDates(props.x)
  const x = geometry.margin.left + xOf(geometry, props.kind, index, props.x.length)
  const rows = shown(props, model)
  const total = rows.reduce((sum, { series }) => sum + (series.values[index] ?? 0), 0)
  // Beside the active x, on the side with room.
  const onLeft = x > model.width - 200
  return h.div
    .attrs({ role: 'status', 'data-chart-tooltip': '' })
    .class('pointer-events-none absolute z-10 min-w-36 rounded-md border bg-popover px-2.5 py-2 text-[12px] text-popover-foreground shadow-md')
    .style({ top: `${geometry.margin.top}px`, ...(onLeft ? { right: `${model.width - x + 12}px` } : { left: `${x + 12}px` }) })
    .children(
      h.div.class('mb-1 text-[11px] text-muted-foreground').children(xTitle(props.x[index] ?? '', dates)),
      ...rows.map(({ series, slot }) => {
        const value = series.values[index] ?? null
        return h.div
          .class('flex items-center gap-2')
          .children(
            lineKey(h, slot),
            h.span.class('font-semibold tabular-nums').children(value === null ? '–' : format(props)(value)),
            h.span.class('min-w-0 truncate text-muted-foreground').children(series.label),
          )
      }),
      props.stacked && rows.length > 1
        ? h.div
            .class('mt-1 flex items-center gap-2 border-t pt-1')
            .children(
              h.span.class('w-3'),
              h.span.class('font-semibold tabular-nums').children(format(props)(total)),
              h.span.class('text-muted-foreground').children('Total'),
            )
        : undefined,
    )
}

const plot = (h: Html.H<Message>, props: ChartProps, model: Model) => {
  const geometry = layoutOf(props, model)
  const { margin } = geometry
  const layer = hover(h, props, model, geometry)
  return h.div
    .attrs({ tabindex: '0', role: 'group', 'aria-label': `${props.label}. Arrow keys move between points.` })
    .class('relative w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50', props.clickable && 'cursor-pointer')
    .style({ height: `${props.height}px` })
    .onMount(Mount.map(TrackPlot(), message => message))
    .on('keydown', HtmlKeyboard.shortcuts(KEYS.map(key => ({ key, message: Message.PressedKey({ key }) }))), { preventDefault: true })
    .on('blur', Message.LeftPlot())
    .children(
      h.svg
        .attrs({
          xmlns: 'http://www.w3.org/2000/svg',
          width: String(model.width),
          height: String(props.height),
          viewBox: `0 0 ${model.width} ${props.height}`,
          'aria-hidden': 'true',
        })
        .class('block overflow-visible select-none')
        .children(
          h.g
            .attr('transform', `translate(${margin.left},${margin.top})`)
            .children(
              ...(props.kind === 'bar' ? layer : []),
              ...axes(h, props, geometry),
              ...marks(h, props, model, geometry),
              ...(props.kind === 'bar' ? [] : layer),
            ),
        ),
      tooltip(h, props, model, geometry),
    )
}

// COMPONENT

const clampIndex = (props: ChartProps, index: number) => Math.min(props.x.length - 1, Math.max(0, index))

export const Chart = Html.component({
  name: 'Chart',
  props: Props,
  model: Model,
  message: Message,
  events: ChartEvent,
}).make({
  init: () => ({ width: 640, active: null, hidden: [], table: false }),
  update: ($, message) => {
    const props = $.props
    const model = $.model
    const clicked = (index: number, series: string | null) =>
      $.emit(ChartEvent.members[0].make({ index, x: props.x[index] ?? '', series }))
    return Message.match(message, {
      MeasuredPlot: ({ width }) => (width === model.width ? model : $.evolve({ width })),
      MovedPointer: ({ x }) => {
        const geometry = layoutOf(props, model)
        const active = nearestIndex(geometry, props.kind, props.x.length, x - geometry.margin.left)
        return active === model.active ? model : $.evolve({ active })
      },
      LeftPlot: () => (model.active === null ? model : $.evolve({ active: null })),
      // A tap shows the tooltip; with clicks asked for, it is reported too.
      ClickedPlot: ({ x, y }) => {
        const geometry = layoutOf(props, model)
        const plotX = x - geometry.margin.left
        const index = nearestIndex(geometry, props.kind, props.x.length, plotX)
        if (index === null) return model
        const next = $.evolve({ active: index })
        if (!props.clickable) return next
        const series = barAt(props, model, geometry, index, plotX, y - geometry.margin.top)
        if (props.kind === 'bar' && series === null) return next
        return next.emit(ChartEvent.members[0].make({ index, x: props.x[index] ?? '', series }))
      },
      PressedKey: ({ key }) => {
        const last = props.x.length - 1
        if (last < 0) return model
        const current = activeOf(props, model)
        if (key === 'Enter' && current !== null && props.clickable && props.kind !== 'bar') return clicked(current, null)
        const from = current ?? -1
        const active =
          key === 'ArrowRight'
            ? clampIndex(props, from + 1)
            : key === 'ArrowLeft'
              ? clampIndex(props, from === -1 ? last : from - 1)
              : key === 'Home'
                ? 0
                : key === 'End'
                  ? last
                  : key === 'Escape'
                    ? null
                    : current
        return $.evolve({ active })
      },
      // The last shown series stays.
      ClickedLegend: ({ id }) =>
        model.hidden.includes(id)
          ? $.evolve({ hidden: model.hidden.filter(other => other !== id) })
          : shown(props, model).length <= 1
            ? model
            : $.evolve({ hidden: [...model.hidden, id] }),
      ClickedTable: () => $.evolve({ table: !model.table, active: null }),
    })
  },
  view: (h, model) =>
    h.div
      .attr('data-chart-kind', h.props.kind)
      .class('viz flex w-full flex-col gap-1.5')
      .children(header(h, h.props, model), model.table ? tableView(h, h.props) : plot(h, h.props, model)),
})
