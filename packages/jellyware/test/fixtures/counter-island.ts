import { Schema as S } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineIsland, runIsland } from '@hyper-effect/jellyware/island'

/* An extension's island as an agent writes one: the contract, an Effect UI
   component whose props are the contract's Props and whose events are its
   Event, and `runIsland` at the top level. islands.test.ts copies it into an
   extension's folder and bundles it. */

export const Count = defineIsland({
  name: 'count',
  Props: S.Struct({ start: S.Number }),
  Event: S.TaggedStruct('Clicked', { count: S.Number }),
})

const Message = UiSchema.TaggedEnum({ ClickedPlus: {} })

export const Counter = Html.component({
  name: 'Counter',
  props: Count.Props,
  model: S.Struct({ count: S.Number }),
  message: Message,
  events: Count.Event,
}).make({
  init: $ => ({ count: $.props.start }),
  update: $ => $.set({ count: $.model.count + 1 }).emit({ _tag: 'Clicked', count: $.model.count + 1 }),
  view: (h, model) => h.button.on('click', Message.ClickedPlus()).children(String(model.count)),
})

runIsland(Count, Counter)
