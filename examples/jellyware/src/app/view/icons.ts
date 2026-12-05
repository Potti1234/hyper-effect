import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { type Member, type Priority, type Status, initials, labelById } from '../domain'

/* Linear's own glyphs: status circles and priority bars, drawn as small SVGs
   (lucide has no equivalent), plus avatars and label chips. */

const svg = <Msg>(h: Html.H<Msg>, className: string, label: string | undefined, ...children: ReadonlyArray<View.Content<Msg>>) =>
  h.svg
    .attrs({
      xmlns: 'http://www.w3.org/2000/svg',
      viewBox: '0 0 14 14',
      width: '14',
      height: '14',
      fill: 'none',
      ...(label === undefined ? { 'aria-hidden': 'true' } : { role: 'img', 'aria-label': label }),
    })
    .class('shrink-0', className)
    .children(...children)

const STATUS_COLOR: Readonly<Record<Status, string>> = {
  backlog: '#a0a3ab',
  todo: '#9ca0a8',
  in_progress: '#e5a50a',
  in_review: '#0f9f6e',
  done: '#5e6ad2',
  canceled: '#9ca0a8',
}

export const statusIcon = <Msg>(h: Html.H<Msg>, status: Status, className = '', label?: string) => {
  const color = STATUS_COLOR[status]
  const ring = (dasharray?: string) =>
    h.circle.attrs({ cx: '7', cy: '7', r: '6', stroke: color, 'stroke-width': '1.5', fill: 'none', 'stroke-dasharray': dasharray })
  switch (status) {
    case 'backlog':
      return svg(h, className, label, ring('1.4 1.74'))
    case 'todo':
      return svg(h, className, label, ring())
    case 'in_progress':
      return svg(h, className, label, ring(), h.path.attrs({ d: 'M7 7 L7 3.5 A3.5 3.5 0 0 1 7 10.5 Z', fill: color }))
    case 'in_review':
      return svg(h, className, label, ring(), h.path.attrs({ d: 'M7 7 L7 3.5 A3.5 3.5 0 1 1 3.5 7 Z', fill: color }))
    case 'done':
      return svg(
        h,
        className,
        label,
        h.circle.attrs({ cx: '7', cy: '7', r: '6.5', fill: color }),
        h.path.attrs({
          d: 'M4.3 7.2 L6.2 9 L9.8 5.2',
          stroke: 'white',
          'stroke-width': '1.5',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      )
    case 'canceled':
      return svg(
        h,
        className,
        label,
        h.circle.attrs({ cx: '7', cy: '7', r: '6.5', fill: color }),
        h.path.attrs({ d: 'M5 5 L9 9 M9 5 L5 9', stroke: 'white', 'stroke-width': '1.5', 'stroke-linecap': 'round' }),
      )
  }
}

export const priorityIcon = <Msg>(h: Html.H<Msg>, priority: Priority, className = '', label?: string) => {
  if (priority === 0) {
    const dash = (x: string) =>
      h.rect.attrs({ x, y: '6.25', width: '3', height: '1.5', rx: '0.5', fill: 'currentColor', opacity: '0.6' })
    return svg(h, className, label, dash('1.5'), dash('5.5'), dash('9.5'))
  }
  if (priority === 1) {
    return svg(
      h,
      className,
      label,
      h.rect.attrs({ x: '1', y: '1', width: '12', height: '12', rx: '3', fill: '#f2994a' }),
      h.rect.attrs({ x: '6.25', y: '3.5', width: '1.5', height: '4.5', rx: '0.5', fill: 'white' }),
      h.rect.attrs({ x: '6.25', y: '9.25', width: '1.5', height: '1.5', rx: '0.5', fill: 'white' }),
    )
  }
  const filled = priority === 2 ? 3 : priority === 3 ? 2 : 1
  const bar = (index: number, height: number) =>
    h.rect.attrs({
      x: String(1.5 + index * 4),
      y: String(12.5 - height),
      width: '3',
      height: String(height),
      rx: '0.75',
      fill: 'currentColor',
      opacity: index < filled ? undefined : '0.25',
    })
  return svg(h, className, label, bar(0, 5), bar(1, 8), bar(2, 11))
}

export const avatar = <Msg>(h: Html.H<Msg>, member: Member | undefined, size: 'xs' | 'sm' | 'md' = 'sm', className = '') => {
  const sizeClass = size === 'xs' ? 'size-4 text-[8px]' : size === 'sm' ? 'size-5 text-[9px]' : 'size-6 text-[10px]'
  if (member === undefined) {
    return h.span
      .class(
        'inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/50',
        sizeClass,
        className,
      )
      .attrs({ 'aria-label': 'Unassigned', role: 'img' })
  }
  return h.span
    .attr('data-slot', 'avatar')
    .class(
      'inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold text-white',
      member.color,
      sizeClass,
      className,
    )
    .attrs({ title: member.name, 'aria-label': member.name, role: 'img' })
    .children(initials(member.name))
}

export const labelChip = <Msg>(h: Html.H<Msg>, labelId: string) => {
  const label = labelById(labelId)
  return h.span
    .class('inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium text-muted-foreground')
    .children(h.span.class('size-2 rounded-full', label?.dot ?? 'bg-slate-400'), label?.name ?? labelId)
}

export const labelDot = <Msg>(h: Html.H<Msg>, labelId: string) => {
  const label = labelById(labelId)
  return h.span.class('size-2.5 shrink-0 rounded-full', label?.dot ?? 'bg-slate-400')
}

/** A team's letter on its color. `className` may resize it (`size-4 text-[9px]`):
 *  a `size-*` or `text-[…]` class there replaces the default one (classes are
 *  not merged, so both would compete). */
export const teamBadge = <Msg>(h: Html.H<Msg>, color: string, letter: string, className = '') => {
  const tokens = className.split(/\s+/)
  return h.span
    .class(
      'inline-flex shrink-0 items-center justify-center rounded-[5px] font-semibold text-white',
      !tokens.some(token => token.startsWith('size-')) && 'size-[18px]',
      !tokens.some(token => token.startsWith('text-[')) && 'text-[10px]',
      color,
      className,
    )
    .children(letter)
}
