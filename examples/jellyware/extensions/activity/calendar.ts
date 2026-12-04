import { Schema as S } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CalendarEvent, CalendarProps, type Day } from './contract.ts'

/* The calendar: a week per column, a day per cell, darker the more changed
   that day. The hovered or focused day shows a tooltip; a click reports
   the day to the page. It runs in the browser, in a sandboxed frame
   (calendar.island.ts starts it there): an Effect UI component whose props
   are the contract's Props (new ones come whenever the page renders) and
   whose events are its Event. */

// MODEL

export const Model = S.Struct({
  /** The day under the pointer or the keyboard. */
  active: S.NullOr(S.Number),
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = UiSchema.TaggedEnum({
  HoveredDay: { index: S.Number },
  LeftCalendar: {},
  ClickedDay: { index: S.Number },
  PressedKey: { key: S.String },
})
export type Message = typeof Message.Type

// DERIVED

/** The active day, when the props still have it. */
const activeOf = (props: CalendarProps, model: Model): number | null =>
  model.active !== null && model.active < props.days.length ? model.active : null

// VIEW HELPERS

/** One blue, light to dark (the sequential ramp of the app's charts). */
const STEPS = ['bg-muted', 'bg-[#b7d3f6]', 'bg-[#6da7ec]', 'bg-[#2a78d6]', 'bg-[#184f95]'] as const

/** The step of a day: none, then quartiles of the busiest day. */
export const stepOf = (changes: number, busiest: number): number =>
  changes === 0 || busiest === 0 ? 0 : Math.min(4, 1 + Math.floor(((changes - 1) / busiest) * 4))

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', '']

const label = (date: string) => {
  const [year = '', month = '1', day = '1'] = date.split('-')
  return `${MONTHS[Number(month) - 1]} ${Number(day)}, ${year}`
}

const tooltip = (h: Html.H<Message>, day: Day, index: number) => {
  const week = Math.floor(index / 7)
  return h.div
    .attrs({ role: 'status', 'data-calendar-tooltip': '' })
    .class(
      'pointer-events-none absolute z-10 rounded-md border bg-popover px-2.5 py-1.5 text-[12px] whitespace-nowrap text-popover-foreground shadow-md',
    )
    .style({ left: `${Math.max(0, 32 + week * 16 - 40)}px`, top: '0px' })
    .children(
      h.div.class('text-[11px] text-muted-foreground').children(label(day.date)),
      h.div.children(h.span.class('font-semibold tabular-nums').children(String(day.changes)), ` change${day.changes === 1 ? '' : 's'}`),
      day.done === 0 ? undefined : h.div.children(h.span.class('font-semibold tabular-nums').children(String(day.done)), ' done'),
    )
}

const KEYS: ReadonlyArray<string> = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' ', 'Escape']

const keyOf = (payload: Html.KeyPayload): Message | undefined =>
  KEYS.includes(payload.key) ? Message.PressedKey({ key: payload.key }) : undefined

// COMPONENT

export const CalendarGrid = Html.component({
  name: 'Calendar',
  props: CalendarProps,
  model: Model,
  message: Message,
  events: CalendarEvent,
}).make({
  init: () => ({ active: null }),
  update: ($, message) => {
    const props = $.props
    const model = $.model
    const active = activeOf(props, model)
    const clicked = (index: number) => {
      const day = props.days[index]
      return day === undefined ? model : $.evolve({ active: index }).emit(CalendarEvent.members[0].make({ date: day.date }))
    }
    return Message.match(message, {
      HoveredDay: ({ index }) => $.evolve({ active: index }),
      LeftCalendar: () => $.evolve({ active: null }),
      ClickedDay: ({ index }) => clicked(index),
      // Left and right move a week, up and down a day.
      PressedKey: ({ key }) => {
        const last = props.days.length - 1
        if (last < 0) return model
        if (key === 'Enter' || key === ' ') return active === null ? model : clicked(active)
        if (key === 'Escape') return $.evolve({ active: null })
        const step = key === 'ArrowRight' ? 7 : key === 'ArrowLeft' ? -7 : key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0
        const from = active ?? last
        return $.evolve({ active: Math.min(last, Math.max(0, from + step)) })
      },
    })
  },
  view: (h, model) => {
    const props = h.props
    const days = props.days
    const busiest = Math.max(0, ...days.map(day => day.changes))
    const weeks = Math.ceil(days.length / 7)
    const activeIndex = activeOf(props, model)
    const active = activeIndex === null ? undefined : days[activeIndex]
    return h.div
      .class('relative select-none px-1 pt-14 pb-1 font-sans')
      .children(
        active === undefined || activeIndex === null ? undefined : tooltip(h, active, activeIndex),
        h.div
          .attrs({ role: 'grid', 'aria-label': 'Activity per day. Arrow keys move, Enter lists a day.', tabindex: '0' })
          .on('keydown', keyOf, { preventDefault: true })
          .on('pointerleave', Message.LeftCalendar())
          .class('flex gap-[3px] rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50')
          .children(
            h.div
              .class('mr-1 grid grid-rows-7 gap-[3px] text-[10px] leading-[13px] text-muted-foreground')
              .children(WEEKDAYS.map(name => h.span.class('h-[13px]').children(name))),
            ...Array.from({ length: weeks }, (_, week) =>
              h.div.class('grid grid-rows-7 gap-[3px]').children(
                days.slice(week * 7, week * 7 + 7).map((day, offset) => {
                  const index = week * 7 + offset
                  return h.button
                    .attrs({
                      type: 'button',
                      tabindex: '-1',
                      'data-date': day.date,
                      'aria-label': `${label(day.date)}: ${day.changes} changes, ${day.done} done`,
                    })
                    .on('pointerenter', Message.HoveredDay({ index }))
                    .on('click', Message.ClickedDay({ index }))
                    .class(
                      'size-[13px] rounded-[3px] transition-shadow',
                      STEPS[stepOf(day.changes, busiest)] ?? STEPS[0],
                      props.selected === day.date && 'ring-2 ring-foreground ring-offset-1 ring-offset-background',
                      activeIndex === index && 'ring-2 ring-primary/70',
                    )
                }),
              ),
            ),
          ),
        h.div
          .class('mt-2 flex items-center justify-end gap-1 text-[10.5px] text-muted-foreground')
          .children(['Less', ...STEPS.map(step => h.span.class(`size-[11px] rounded-[2px] ${step}`)), 'More']),
      )
  },
})
