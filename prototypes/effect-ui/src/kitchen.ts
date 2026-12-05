/* A second page with the kit components most likely to need the browser:
   menus, combobox typing, hover and focus popups, tabs, form controls,
   a slider dragged with the pointer, a date picker. Values the components
   report are echoed in the page so a test can read them. */
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Accordion } from './ui/accordion'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Combobox } from './ui/combobox'
import { DatePicker } from './ui/date-picker'
import { DropdownMenu } from './ui/dropdown-menu'
import { NumberInput } from './ui/number-input'
import { Popover } from './ui/popover'
import { RadioGroup } from './ui/radio-group'
import { Slider } from './ui/slider'
import { Switch } from './ui/switch'
import { Tabs } from './ui/tabs'
import { Textarea } from './ui/textarea'
import { Tooltip } from './ui/tooltip'

const Message = UiSchema.TaggedEnum({
  Reported: { what: Schema.String, value: Schema.String },
  /** Any controlled component's event: keeps value, checked and open per key. */
  Emitted: { key: Schema.String, event: Schema.String },
  TypedText: { value: Schema.String },
  PressedEnter: {},
})

const FRAMEWORKS = ['Effect', 'Elm', 'Foldkit', 'Datastar', 'Phoenix LiveView', 'Hotwire'].map(label => ({
  value: label,
  label,
}))

const report = (what: string, value: unknown) => Message.Reported({ what, value: JSON.stringify(value) ?? 'undefined' })
const emitted = (key: string) => (event: unknown) => Message.Emitted({ key, event: JSON.stringify(event) })
const TODAY = '2026-12-04'

export const Kitchen = Html.component({
  name: 'Kitchen',
  props: Schema.Struct({}),
  model: Schema.Struct({
    reports: Schema.Record(Schema.String, Schema.String),
    values: Schema.Record(Schema.String, Schema.Json),
    open: Schema.Record(Schema.String, Schema.Boolean),
    text: Schema.String,
    enters: Schema.Number,
  }),
  message: Message,
}).make({
  init: () => ({ reports: {}, values: {}, open: {}, text: '', enters: 0 }),
  update: {
    Reported: ($, { what, value }) => $.evolve({ reports: { ...$.model.reports, [what]: value } }),
    Emitted: ($, { key, event }) => {
      const e = JSON.parse(event) as Record<string, any>
      const reports = { ...$.model.reports, [`${key}:${e._tag}`]: JSON.stringify({ ...e, _tag: undefined }) }
      const values = { ...$.model.values }
      if ('value' in e && e._tag !== 'RequestedOpen' && e._tag !== 'RequestedClose') values[key] = e.value
      if ('checked' in e) values[key] = e.checked
      const open = { ...$.model.open }
      if (e._tag === 'RequestedOpen') open[key] = true
      if (e._tag === 'RequestedClose' || e._tag === 'Picked') open[key] = false
      if (typeof e.open === 'boolean' && e._tag === 'OpenChanged') open[key] = e.open
      return $.evolve({ reports, values, open })
    },
    TypedText: ($, { value }) => $.evolve({ text: value }),
    PressedEnter: $ => $.evolve({ enters: $.model.enters + 1 }),
  },
  view: (h, model) =>
    h.main.class('page').children(
      h.h1('Kit components on the server'),
      h.pre.attr('data-testid', 'reports').children(JSON.stringify(model.reports, null, 1)),
      h.section.class('card').attr('data-testid', 'menu').children(
        h.h2('Dropdown menu'),
        DropdownMenu(h, {
          key: 'menu',
          label: 'Actions',
          trigger: Button(h, { variant: 'outline' }).children('Actions'),
          props: { open: model.open['menu'] ?? false, items: ['Copy', 'Rename', 'Archive', 'Delete'].map(label => ({ value: label, label })) },
          onEmit: emitted('menu'),
        } as never),
      ),
      h.section.class('card').attr('data-testid', 'combobox').children(
        h.h2('Combobox'),
        Combobox(h, {
          key: 'framework',
          label: 'Framework',
          placeholder: 'Search frameworks',
          props: { items: FRAMEWORKS, value: (model.values['combobox'] as string | undefined) ?? null },
          onEmit: emitted('combobox'),
        } as never),
      ),
      h.section.class('card').attr('data-testid', 'popups').children(
        h.h2('Tooltip and popover'),
        Tooltip(h, {
          key: 'tip',
          trigger: h.button.attrs({ type: 'button', 'data-testid': 'tooltip-trigger' }).children('Hover me'),
          content: 'A tooltip from the server',
          props: {},
        } as never),
        Popover(h, {
          key: 'pop',
          trigger: h.button.attrs({ type: 'button', 'data-testid': 'popover-trigger' }).children('Open popover'),
          content: h.p.children('Popover content'),
          props: {},
        } as never),
      ),
      h.section.class('card').attr('data-testid', 'tabs').children(
        h.h2('Tabs and accordion'),
        Tabs(h, {
          ariaLabel: 'Sections',
          props: { value: (model.values['tabs'] as string | undefined) ?? 'one' },
          onEmit: emitted('tabs'),
          tabs: [
            { value: 'one', label: 'One', content: 'First panel' },
            { value: 'two', label: 'Two', content: 'Second panel' },
            { value: 'three', label: 'Three', content: 'Third panel' },
          ],
        } as never),
        Accordion(h, {
          props: { defaultValue: ['a'] },
          items: [
            { value: 'a', trigger: 'Question A', content: 'Answer A' },
            { value: 'b', trigger: 'Question B', content: 'Answer B' },
          ],
        } as never),
      ),
      h.section.class('card').attr('data-testid', 'controls').children(
        h.h2('Form controls'),
        Checkbox(h, {
          id: 'agree',
          label: 'I agree',
          props: { checked: (model.values['checkbox'] as boolean | undefined) ?? false },
          onEmit: emitted('checkbox'),
        } as never),
        Switch(h, {
          id: 'notify',
          label: 'Notify me',
          props: { checked: (model.values['switch'] as boolean | undefined) ?? false },
          onToggle: (event: { checked: boolean }) => emitted('switch')({ _tag: 'Toggled', ...event }),
        } as never),
        RadioGroup(h, {
          id: 'size',
          ariaLabel: 'Size',
          props: { value: (model.values['radio'] as string | undefined) ?? 's' },
          items: [
            { value: 's', label: 'Small' },
            { value: 'm', label: 'Medium' },
            { value: 'l', label: 'Large' },
          ],
          onEmit: emitted('radio'),
        } as never),
        NumberInput(h, {
          id: 'qty',
          label: h.span.children('Quantity'),
          props: { value: (model.values['number'] as number | undefined) ?? 1, min: 0, max: 10 },
          onEmit: emitted('number'),
        } as never),
        Slider(h, {
          label: 'Volume',
          props: { value: (model.values['slider'] as number | undefined) ?? 30, min: 0, max: 100 },
          onEmit: emitted('slider'),
        } as never),
      ),
      h.section.class('card').attr('data-testid', 'text').children(
        h.h2('Textarea: Enter counts, Shift+Enter is a new line'),
        Textarea(h, {
          id: 'text',
          label: 'Crease textarea',
          value: model.text,
          onInput: (value: string) => Message.TypedText({ value }),
        }),
        h.textarea
          .attrs({ 'aria-label': 'Plain textarea', 'data-testid': 'plain-textarea' })
          .value(model.text)
          .on('input', ({ value }) => Message.TypedText({ value }))
          .on('keydown', ({ key, shift }) => (key === 'Enter' && !shift ? Message.PressedEnter() : undefined), {
            preventDefault: true,
          }),
        h.p.attr('data-testid', 'enters').children(`Enters: ${model.enters}`),
      ),
      h.section.class('card').attr('data-testid', 'date').children(
        h.h2('Date picker'),
        DatePicker(h, {
          key: 'date',
          label: 'Due date',
          props: {
            open: model.open['date'] ?? false,
            calendar: { value: (model.values['date'] as string | undefined) ?? null, today: TODAY },
          },
          onEmit: emitted('date'),
        } as never),
      ),
    ),
})
