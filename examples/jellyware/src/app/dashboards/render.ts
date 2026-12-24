import { Option } from 'effect'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { DescribedRenderContext } from '@/dashboard/Block'
import { Skeleton } from '@/crease/ui/skeleton'

import { chart } from '../widgets/chart'
import { type BlockContent, type BlockTone, decodeContent } from './blocks'

/* Draws every described block from its content, on the server. The shapes
   are the app's (`BlockContent`); a chart is the app's chart island, so its
   tooltips and legend run in the browser. Each case a block can be in has
   its own view: no content yet, content the app cannot read, a failure the
   block reported, and an empty list or table. */

const toneClass: Readonly<Record<BlockTone, string>> = {
  neutral: 'text-foreground',
  info: 'text-sky-600 dark:text-sky-400',
  success: 'text-emerald-600 dark:text-emerald-400',
  warning: 'text-amber-600 dark:text-amber-400',
  danger: 'text-red-600 dark:text-red-400',
}

/** The grid's cells are square and follow the page's width; a chart's
 *  height is in pixels, so it is sized for a common width and the block
 *  clips what is left over. */
const chartHeight = (rows: number) => Math.max(72, rows * 170 - 64)

const note = <M>(h: Html.H<M>, text: string, tone: 'muted' | 'error' = 'muted') =>
  h.p
    .class('flex h-full items-center justify-center px-2 text-center text-xs text-pretty', tone === 'error' ? 'text-destructive' : 'text-muted-foreground')
    .attr('role', tone === 'error' ? 'alert' : 'status')
    .children(text)

const loading = <M>(h: Html.H<M>) =>
  h.div
    .class('flex h-full flex-col justify-center gap-2')
    .attrs({ 'aria-busy': 'true', 'aria-label': 'Loading' })
    .children(Skeleton(h, { className: 'h-6 w-1/3' }), Skeleton(h, { className: 'h-3 w-2/3' }), Skeleton(h, { className: 'h-3 w-1/2' }))

const drawContent = <M>(h: Html.H<M>, content: BlockContent, context: DescribedRenderContext): View.Input<M> => {
  switch (content._tag) {
    case 'Stat':
      return h.div.class('flex h-full flex-col justify-center gap-1').children(
        h.p.class('text-3xl font-semibold tracking-tight tabular-nums', toneClass[content.tone]).children(content.value),
        h.p.class('text-sm text-foreground').children(content.label),
        content.detail !== null && h.p.class('text-xs text-muted-foreground').children(content.detail),
      )
    case 'List':
      return content.items.length === 0
        ? note(h, content.empty)
        : h.ul.class('-mx-1 flex h-full flex-col overflow-y-auto').children(
            content.items.map((item, index) => {
              const body = [
                h.span.class('min-w-0 flex-1 truncate text-sm').children(item.label),
                item.detail !== null && h.span.class('shrink-0 text-xs text-muted-foreground tabular-nums').children(item.detail),
              ]
              return h.li
                .key(`${index}:${item.label}`)
                .children(
                  item.href === null || context.editing
                    ? h.div.class('flex items-center gap-2 rounded px-1 py-1').children(...body)
                    : h.a
                        .attr('href', item.href)
                        .class('flex items-center gap-2 rounded px-1 py-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50')
                        .children(...body),
                )
            }),
          )
    case 'Table':
      return content.rows.length === 0
        ? note(h, content.empty)
        : h.div.class('h-full overflow-auto').children(
            h.table.class('w-full text-sm').children(
              h.thead.children(
                h.tr.children(content.columns.map(column => h.th.class('pb-1 text-start text-xs font-medium text-muted-foreground').children(column))),
              ),
              h.tbody.children(
                content.rows.map((row, index) =>
                  h.tr.key(String(index)).class('border-t').children(row.map(cell => h.td.class('py-1 pe-2 tabular-nums').children(cell))),
                ),
              ),
            ),
          )
    case 'Chart':
      return chart(
        {
          // A block's id is unique on the page; the preview's is not, but a
          // catalog shows each type once.
          id: `block-${context.id}`,
          kind: content.kind,
          label: content.label,
          x: content.x,
          series: content.series,
          stacked: content.stacked,
          unit: content.unit,
          height: chartHeight(context.size.h),
        },
        h,
      )
    case 'Text':
      return h.p.class('text-sm text-pretty whitespace-pre-line').children(content.text)
    case 'Failed':
      return note(h, content.message, 'error')
  }
}

export const renderBlock = <M>(h: Html.H<M>, context: DescribedRenderContext): View.Input<M> => {
  if (context.content === undefined) return loading(h)
  return Option.match(decodeContent(context.content), {
    onNone: () => note(h, 'This block sent content the dashboard cannot show.', 'error'),
    onSome: content => drawContent(h, content, context),
  })
}
