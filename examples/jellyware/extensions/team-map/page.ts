import { Effect, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { type PageRequest, page as hyperPage } from '@hyper-effect/core'
import { ExtensionData } from '@hyper-effect/jellyware'

import { Shell, frame, loadShell, shellChanges } from '#app/extensions'
import { Workspace } from '#app/store'
import { map } from '#app/widgets/map'

import { City, cityChanges, citiesOf, moveTo, openIn, placesOf } from './places.ts'

/* Team map: every city the team works in, as a marker with the number of
   people there; its tooltip names them and their open issues. A click on a
   city lists its people with their open issues. "Move my marker" lets the
   member looking pick a new place on the map. */

export const PATH = '/team-map'

export const Props = S.Struct({ shell: Shell, cities: S.Array(City) })
export type Props = typeof Props.Type

export const Model = S.Struct({
  shell: Shell,
  cities: S.Array(City),
  selected: S.NullOr(S.String),
  /** Whether the next click on the map moves the member's marker. */
  moving: S.Boolean,
  notice: S.NullOr(S.String),
})
export type Model = typeof Model.Type

export const Message = UiSchema.TaggedEnum({
  ClickedCity: { name: S.String },
  ClickedMove: {},
  PickedLocation: { longitude: S.Number, latitude: S.Number },
  GotCities: { cities: S.Array(City) },
  GotShell: { shell: Shell },
  FinishedMove: { message: S.String },
})
export type Message = typeof Message.Type

// COMMANDS

/** Moves a member's marker; answers with the line the page shows. It uses
 *  the extension's table, so it is a Command.Service: `commands` implements
 *  it and extension.ts provides it. */
export class Move extends Command.Service<Move>()('jellyware/TeamMap.Move', {
  args: { memberId: S.String, longitude: S.Number, latitude: S.Number },
  success: S.String,
}) {}

export const commands = Move.toLayer(
  Effect.gen(function* () {
    const data = yield* ExtensionData
    return ({ memberId, longitude, latitude }) =>
      moveTo(data, memberId, longitude, latitude).pipe(
        Effect.as('Moved your marker.'),
        Effect.catch(message => Effect.succeed(message)),
      )
  }),
)

const inRange = (longitude: number, latitude: number) =>
  Number.isFinite(longitude) && Number.isFinite(latitude) && Math.abs(longitude) <= 180 && Math.abs(latitude) <= 85

// SUBSCRIPTIONS

const shellUpdates = (memberId: string) =>
  Subscription.make('shell', memberId, memberId => shellChanges(memberId).pipe(Stream.map(shell => Message.GotShell({ shell }))))

const cityUpdates = Subscription.make(
  'cities',
  Stream.unwrap(
    Effect.gen(function* () {
      const data = yield* ExtensionData
      const workspace = yield* Workspace
      return cityChanges(data, workspace).pipe(Stream.map(cities => Message.GotCities({ cities })))
    }),
  ),
)

// VIEW

const tone = (city: City) => (openIn(city) >= 6 ? 'warning' : openIn(city) === 0 ? 'neutral' : 'info')

const cityMap = (h: Html.H<Message>, model: Model) =>
  map(
    {
      id: 'team-map-map',
      label: 'Where the team works',
      height: 420,
      selectedId: model.selected,
      places: model.cities.map(city => ({
        id: city.name,
        longitude: city.longitude,
        latitude: city.latitude,
        badge: String(city.people.length),
        title: city.name,
        details: [...city.people.map(person => `${person.name}: ${person.open.length} open`)],
        tone: tone(city),
      })),
      onClickPlace: name => Message.ClickedCity({ name }),
      ...(model.moving ? { onPick: (location: { longitude: number; latitude: number }) => Message.PickedLocation(location) } : {}),
    },
    h,
  )

const cityDetails = (h: Html.H<Message>, model: Model) => {
  const city = model.cities.find(each => each.name === model.selected)
  return h.section
    .attr('id', 'team-map-city')
    .class('rounded-lg border bg-card p-4')
    .children(
      ...(city === undefined
        ? [h.p.class('text-[13px] text-muted-foreground').children('Click a city on the map to see who works there and on what.')]
        : [
            h.h2
              .class('mb-2 text-[13px] font-semibold')
              .children(`${city.name} · ${city.people.length} ${city.people.length === 1 ? 'person' : 'people'}, ${openIn(city)} open issues`),
            h.ul.class('flex flex-col gap-3').children(
              city.people.map(person =>
                h.li
                  .attr('id', `team-map-person-${person.id}`)
                  .children(
                    h.p.class('text-[13px] font-medium').children(person.name),
                    person.open.length === 0
                      ? h.p.class('text-[12px] text-muted-foreground').children('No open issues.')
                      : h.ul.class('mt-1 flex flex-col').children(
                          person.open.map(issue =>
                            h.li.children(
                              h.a
                                .attr('href', `/issue/${issue.identifier}`)
                                .class('flex gap-2 rounded px-1 py-0.5 text-[12.5px] hover:bg-accent')
                                .children(
                                  h.span.class('w-14 shrink-0 text-muted-foreground tabular-nums').children(issue.identifier),
                                  h.span.class('truncate').children(issue.title),
                                ),
                            ),
                          ),
                        ),
                  ),
              ),
            ),
          ]),
    )
}

const header = (h: Html.H<Message>, model: Model) =>
  h.header
    .attr('id', 'team-map-header')
    .class('flex h-11 shrink-0 items-center gap-3 border-b px-4')
    .children(
      h.h1.class('text-[13px] font-semibold').children('Team map'),
      h.span
        .attrs({ id: 'team-map-notice', 'aria-live': 'polite' })
        .class('flex-1 text-[12px] text-muted-foreground')
        .children(model.notice ?? ''),
      h.button
        .attrs({ id: 'team-map-move', type: 'button', 'aria-pressed': model.moving ? 'true' : 'false' })
        .on('click', Message.ClickedMove())
        .class(
          model.moving
            ? 'rounded-md bg-primary px-2.5 py-1 text-[12px] text-primary-foreground'
            : 'rounded-md border px-2.5 py-1 text-[12px] hover:bg-accent',
        )
        .children(model.moving ? 'Cancel' : 'Move my marker'),
    )

// COMPONENT

export const TeamMapPage = Html.component({
  name: 'TeamMapPage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({ shell: $.props.shell, cities: $.props.cities, selected: null, moving: false, notice: null }),
  update: ($, message) => {
    const model = $.model
    return Message.match(message, {
      // From the map (a browser posts these): only a city it shows, and a
      // location only while moving.
      ClickedCity: ({ name }) =>
        model.cities.some(city => city.name === name) ? $.evolve({ selected: model.selected === name ? null : name }) : model,
      ClickedMove: () => $.evolve({ moving: !model.moving, notice: model.moving ? null : 'Click on the map where you work.' }),
      PickedLocation: ({ longitude, latitude }) =>
        model.moving && inRange(longitude, latitude)
          ? $.evolve({ moving: false, notice: 'Moving…' }).run(
              Move.make({ memberId: model.shell.me.id, longitude, latitude }).pipe(Command.map(message => Message.FinishedMove({ message }))),
            )
          : model,
      GotCities: ({ cities }) =>
        $.evolve({ cities, selected: cities.some(city => city.name === model.selected) ? model.selected : null }),
      GotShell: ({ shell }) => $.evolve({ shell }),
      FinishedMove: ({ message }) => $.evolve({ notice: message }),
    })
  },
  subscriptions: $ => [shellUpdates($.model.shell.me.id), cityUpdates],
  head: () => [Head.title('Team map · Linear')],
  view: (h, model) =>
    frame(
      h,
      model.shell,
      PATH,
      header(h, model),
      h.div
        .class('flex-1 overflow-y-auto p-4')
        .children(
          h.div
            .class('grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]')
            .children(h.div.attr('id', 'team-map-island').children(cityMap(h, model)), cityDetails(h, model)),
        ),
    ),
})

export const page = hyperPage({
  name: 'team-map',
  component: TeamMapPage,
  props: (request: PageRequest) =>
    Effect.gen(function* () {
      const shell = yield* loadShell(request)
      const state = yield* Workspace.use(workspace => workspace.current)
      const rows = yield* ExtensionData.use(data => placesOf(data))
      return { shell, cities: citiesOf(rows, state.members, state.issues) } satisfies Props
    }),
})
