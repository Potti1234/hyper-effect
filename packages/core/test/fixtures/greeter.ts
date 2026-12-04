import { Clock, Effect, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { page as makePage } from '../../src/page'
import { type Handler, nodeOf, openStream, type Page, payloads, readUntil } from '../../src/testing'

/* Test fixture: the greeter spike with plain elements instead of crease
   components, so core's tests depend on nothing but Effect UI. Same Model,
   Messages, Command and Subscription as examples/dispatch/src/app/greeter.ts.

   What the tests rely on: the title `hyper-effect (<count>)`, the buttons
   labelled Increment and Decrement, the input `#name` in the form
   `#greeting`, the button text `Save greeting`, the 400 ms save and the
   clock. */

// MODEL

const Idle = S.TaggedStruct('Idle', {})
const Saving = S.TaggedStruct('Saving', { name: S.String })

export const Model = S.Struct({
  count: S.Number,
  name: S.String,
  greetings: S.Array(S.String),
  saveState: S.Union([Idle, Saving]),
  serverTime: S.String,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = UiSchema.TaggedEnum({
  ClickedIncrement: {},
  ClickedDecrement: {},
  ChangedName: { name: S.String },
  SubmittedGreeting: {},
  SucceededSaveGreeting: { greeting: S.String },
  TickedClock: { time: S.String },
})
export type Message = typeof Message.Type

// COMMAND

export const SaveGreeting = Command.make('SaveGreeting', { args: { name: S.String } }, ({ name }) =>
  Effect.sleep('400 millis').pipe(Effect.as(Message.SucceededSaveGreeting({ greeting: `Hello, ${name}!` }))),
)

// SUBSCRIPTION

const clock = Subscription.make(
  'clock',
  Stream.tick('1 second').pipe(
    Stream.mapEffect(() => Clock.currentTimeMillis),
    Stream.map(millis => Message.TickedClock({ time: new Date(millis).toISOString().slice(11, 19) })),
  ),
)

// COMPONENT

export const initial: Model = { count: 0, name: '', greetings: [], saveState: Idle.make({}), serverTime: '--:--:--' }

export const definition = Html.component({
  name: 'Greeter',
  model: Model,
  message: Message,
})

export const update = definition.update({
  ClickedIncrement: $ => $.evolve({ count: $.model.count + 1 }),
  ClickedDecrement: $ => $.evolve({ count: $.model.count - 1 }),
  ChangedName: ($, { name }) => $.evolve({ name }),
  SubmittedGreeting: $ => {
    const name = $.model.name.trim()
    if (name === '' || $.model.saveState._tag === 'Saving') return $.model
    return $.evolve({ saveState: Saving.make({ name }) }).run(SaveGreeting.make({ name }))
  },
  SucceededSaveGreeting: ($, { greeting }) =>
    $.evolve({ name: '', greetings: [greeting, ...$.model.greetings], saveState: Idle.make({}) }),
  TickedClock: ($, { time }) => $.evolve({ serverTime: time }),
})

export const view = definition.view((h, model) => {
  const isSaving = model.saveState._tag === 'Saving'
  return h.main.children(
    h.button.attr('aria-label', 'Decrement').on('click', Message.ClickedDecrement()).children('-'),
    h.span.attr('id', 'count').children(String(model.count)),
    h.button.attr('aria-label', 'Increment').on('click', Message.ClickedIncrement()).children('+'),
    h.form
      .attr('id', 'greeting')
      .on('submit', Message.SubmittedGreeting(), { preventDefault: true })
      .children(
        h.label.attr('for', 'name').children('Your name'),
        h.input
          .attr('id', 'name')
          .attr('type', 'text')
          .attr('placeholder', 'Ada')
          .value(model.name)
          .on('input', ({ value }) => Message.ChangedName({ name: value })),
        h.button
          .attr('type', 'submit')
          .disabled(model.name.trim() === '' || isSaving)
          .children(isSaving ? 'Saving...' : 'Save greeting'),
      ),
    h.ul.attr('id', 'greetings').children(model.greetings.map(greeting => h.li.key(greeting).children(greeting))),
    h.p.children('Server time ', model.serverTime),
  )
})

export const Greeter = definition.make({
  init: () => initial,
  update,
  subscriptions: () => [clock],
  head: $ => [Head.title(`hyper-effect (${$.model.count})`)],
  view,
})

export const page = makePage({
  name: 'greeter',
  component: Greeter,
  props: () => Effect.succeed({}),
})

/** The page under another name, so tests sharing a store stay apart. */
export const named = (name: string) => ({ ...page, name })

// WHAT A BROWSER POSTS

/** The `data-eui-n` of the greeter's elements in a rendered page. */
export const nodes = (html: string) => ({
  increment: nodeOf(html, /aria-label="Increment"/),
  decrement: nodeOf(html, /aria-label="Decrement"/),
  name: nodeOf(html, /id="name"/),
  form: nodeOf(html, /id="greeting"/),
})

/** Batch `i`: one click on Increment. `html` is a page of the session (node
 *  ids are the same for every greeter session). */
export const increment = (html: string, i: number) => ({
  i,
  b: [{ n: nodes(html).increment, e: 'click', p: payloads.click }],
})

/** The count in the title the stream sends first (the whole page). */
export const countOn = async (handler: Handler, page: Pick<Page, 'program' | 'sessionId' | 'cookie'>) => {
  const text = await readUntil(await openStream(handler, page), 'data: title')
  const count = text.match(/hyper-effect \((\d+)\)/)?.[1]
  return count === undefined ? undefined : Number(count)
}
