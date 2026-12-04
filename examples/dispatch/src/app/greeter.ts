import { Clock, Effect, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { Badge } from '@/crease/ui/badge'
import { Button } from '@/crease/ui/button'
import { Card } from '@/crease/ui/card'
import { Input } from '@/crease/ui/input'

/* The spike's demo page: a counter, a form whose save takes a while, a
   server clock. An ordinary Effect UI component (Model, Message, update,
   view, Command, Subscription) built from crease components; only the
   runtime underneath is hyper-effect's. */

const Idle = S.TaggedStruct('Idle', {})
const Saving = S.TaggedStruct('Saving', { name: S.String })

const Model = S.Struct({
  count: S.Number,
  name: S.String,
  greetings: S.Array(S.String),
  saveState: S.Union([Idle, Saving]),
  serverTime: S.String,
})

const Message = UiSchema.TaggedEnum({
  ClickedIncrement: {},
  ClickedDecrement: {},
  ChangedName: { name: S.String },
  SubmittedGreeting: {},
  SucceededSaveGreeting: { greeting: S.String },
  TickedClock: { time: S.String },
})

const SaveGreeting = Command.make('SaveGreeting', { args: { name: S.String } }, ({ name }) =>
  Effect.sleep('400 millis').pipe(Effect.as(Message.SucceededSaveGreeting({ greeting: `Hello, ${name}!` }))),
)

const clock = Subscription.make(
  'clock',
  Stream.tick('1 second').pipe(
    Stream.mapEffect(() => Clock.currentTimeMillis),
    Stream.map(millis => Message.TickedClock({ time: new Date(millis).toISOString().slice(11, 19) })),
  ),
)

export const Greeter = Html.component({
  name: 'Greeter',
  model: Model,
  message: Message,
}).make({
  init: () => ({ count: 0, name: '', greetings: [], saveState: Idle.make({}), serverTime: '--:--:--' }),
  update: {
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
  },
  subscriptions: () => [clock],
  head: $ => [Head.title(`hyper-effect (${$.model.count})`)],
  view: (h, model) => {
    const isSaving = model.saveState._tag === 'Saving'
    return h.main.class('mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-6').children(
      Card(h, {
        children: card => [
          card.header({
            children: [
              card.title({ children: ['hyper-effect spike'] }),
              card.description({
                children: ['Effect UI component, crease components, renderer on the server, Datastar in the browser.'],
              }),
            ],
          }),
          card.content({
            className: 'grid gap-6',
            children: [
              h.div.class('flex items-center gap-3').children(
                Button(h, { variant: 'outline', size: 'icon', onPress: Message.ClickedDecrement() })
                  .attr('aria-label', 'Decrement')
                  .children('-'),
                h.span.class('min-w-12 text-center text-2xl font-semibold tabular-nums').children(String(model.count)),
                Button(h, { variant: 'outline', size: 'icon', onPress: Message.ClickedIncrement() })
                  .attr('aria-label', 'Increment')
                  .children('+'),
              ),
              h.form
                .class('grid gap-3')
                .on('submit', Message.SubmittedGreeting(), { preventDefault: true })
                .children(
                  Input(h, {
                    id: 'name',
                    label: 'Your name',
                    description: 'Sent to the server as you type.',
                    element: h.input.attr('placeholder', 'Ada'),
                    props: { value: model.name },
                    onUpdate: ({ value }) => Message.ChangedName({ name: value }),
                  }),
                  Button(h, {
                    type: 'submit',
                    isLoading: isSaving,
                    disabled: model.name.trim() === '',
                  }).children(isSaving ? 'Saving...' : 'Save greeting'),
                ),
              model.greetings.length === 0
                ? h.p.class('text-sm text-muted-foreground').children('No greetings yet.')
                : h.ul.class('grid gap-1 text-sm').children(model.greetings.map(greeting => h.li.key(greeting).children(greeting))),
            ],
          }),
          card.footer({
            className: 'justify-between text-sm text-muted-foreground',
            children: ['Server time', Badge(h, { variant: 'secondary', children: [model.serverTime] })],
          }),
        ],
      }),
    )
  },
})

export const page = Hyper.page({
  name: 'greeter',
  component: Greeter,
  props: () => Effect.succeed({}),
})
