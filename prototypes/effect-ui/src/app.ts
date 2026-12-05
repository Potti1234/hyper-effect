/* The demo page. Shared state (a counter, a picked fruit, a list of notes)
   comes in as props, the same for every open tab, and changes go out as
   events the server applies to the shared state. The dialog and the draft
   note are this session's own. */
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Button } from './ui/button'
import { Dialog } from './ui/dialog'
import { Select } from './ui/select'

export const Shared = Schema.Struct({
  count: Schema.Number,
  fruit: Schema.String,
  notes: Schema.Array(Schema.String),
  tabs: Schema.Number,
})
export type Shared = typeof Shared.Type

const Message = UiSchema.TaggedEnum({
  ClickedIncrement: {},
  PickedFruit: { value: Schema.String },
  SetDialogOpen: { open: Schema.Boolean },
  TypedNote: { value: Schema.String },
  SubmittedNote: {},
})

export const AppEvents = UiSchema.TaggedEnum({
  Incremented: {},
  ChoseFruit: { value: Schema.String },
  AddedNote: { text: Schema.String },
})
export type AppEvents = typeof AppEvents.Type

const FRUITS = ['Apple', 'Banana', 'Cherry', 'Dragon fruit', 'Elderberry'].map(label => ({
  value: label,
  label,
}))

export const App = Html.component({
  name: 'App',
  props: Shared,
  model: Schema.Struct({ dialogOpen: Schema.Boolean, draft: Schema.String }),
  message: Message,
  events: AppEvents,
}).make({
  init: () => ({ dialogOpen: false, draft: '' }),
  update: {
    ClickedIncrement: $ => $.emit(AppEvents.Incremented()),
    PickedFruit: ($, { value }) => $.emit(AppEvents.ChoseFruit({ value })),
    SetDialogOpen: ($, { open }) => $.evolve({ dialogOpen: open }),
    TypedNote: ($, { value }) => $.evolve({ draft: value }),
    SubmittedNote: $ =>
      $.model.draft.trim() === ''
        ? $.model
        : $.evolve({ draft: '', dialogOpen: false }).emit(AppEvents.AddedNote({ text: $.model.draft.trim() })),
  },
  view: (h, model) =>
    h.main.class('page').children(
      h.h1('Effect UI on hyper-effect: prototype'),
      h.p.class('hint').children(`${h.props.tabs} tab(s) open. Open this page twice: the counter, the fruit and the notes are shared.`),
      h.section.class('card').children(
        h.h2('Counter'),
        h.p.attr('data-testid', 'count').children(`Count: ${h.props.count}`),
        Button(h, { onPress: Message.ClickedIncrement() }).children('Increment'),
      ),
      h.section.class('card').children(
        h.h2('Select (crease, Effect UI kit)'),
        Select(h, {
          key: 'fruit',
          label: 'Fruit',
          props: { id: 'fruit', items: FRUITS, value: h.props.fruit, modal: false },
          onEmit: event =>
            event._tag === 'Picked' && typeof event.value === 'string'
              ? Message.PickedFruit({ value: event.value })
              : undefined,
        }),
        h.p.attr('data-testid', 'fruit').children(`Picked: ${h.props.fruit}`),
      ),
      h.section.class('card').children(
        h.h2('Dialog (crease, Effect UI kit)'),
        Dialog(h, {
          key: 'note',
          title: 'Add a note',
          description: 'The note is shared with every tab. The draft is this tab’s own.',
          trigger: Button(h, { variant: 'outline' }).children('Add a note'),
          props: { open: model.dialogOpen },
          onEmit: event =>
            event._tag === 'Opened'
              ? Message.SetDialogOpen({ open: true })
              : Message.SetDialogOpen({ open: false }),
          content: h.form
            .class('note-form')
            .on('submit', Message.SubmittedNote(), { preventDefault: true })
            .children(
              h.input
                .attrs({ 'aria-label': 'Note', name: 'note', autocomplete: 'off', placeholder: 'Write something' })
                .value(model.draft)
                .on('input', ({ value }) => Message.TypedNote({ value })),
              Button(h, { element: h.button.attr('type', 'submit') }).children('Save'),
            ),
        }),
        h.ul.attr('data-testid', 'notes').children(h.props.notes.map((note, index) => h.li.key(String(index)).children(note))),
      ),
    ),
})
