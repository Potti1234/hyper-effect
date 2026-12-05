import { Schema as S } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Map, MapMessage } from '@/crease/ui/map'
import { MapControls } from '@/crease/ui/map-controls'
import { MapMarker } from '@/crease/ui/map-marker'

import { MapEvent, MapProps, type Place, type PlaceTone, fitPlaces } from './map-contract'

/* The map island: crease's MapLibre map in an Effect UI component in the
   browser. Panning, zooming and the tooltips stay here; a click on a place,
   or on the map when the page picks locations, goes out as an event. The
   view fits every place unless the page names a center, and fits again
   when the set of places changes; a new selection is panned into view. */

// MODEL

const Viewport = S.Struct({
  center: S.Tuple([S.Number, S.Number]),
  zoom: S.Number,
  bearing: S.Number,
  pitch: S.Number,
})
type Viewport = typeof Viewport.Type

export const Model = S.Struct({
  viewport: Viewport,
  /** What the viewport was last set from: the places, the center and the
   *  selection it followed. */
  placesKey: S.String,
  centerKey: S.String,
  selectedId: S.NullOr(S.String),
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = UiSchema.TaggedEnum({
  GotMapMessage: { message: MapMessage },
  ClickedPlace: { id: S.String },
})
export type Message = typeof Message.Type

/** The first view: the page's, or one that fits the places. */
const viewportOf = (props: MapProps): Viewport => {
  const fitted = fitPlaces(props.places, 720, props.height)
  return {
    center: props.center === null ? [fitted.center[0], fitted.center[1]] : [props.center[0], props.center[1]],
    zoom: props.zoom ?? (props.center === null ? fitted.zoom : 12),
    bearing: 0,
    pitch: 0,
  }
}

const placesKey = (props: MapProps) => props.places.map(place => place.id).join(',')
const centerKey = (props: MapProps) => props.center?.join() ?? ''

/** The viewport for these props: the one the reader moved to, unless the
 *  places or the center changed (look at them all again) or the selection
 *  did (bring it into view). */
const viewportFor = (props: MapProps, model: Model): Viewport => {
  if (placesKey(props) !== model.placesKey || centerKey(props) !== model.centerKey) return viewportOf(props)
  if (props.selectedId === model.selectedId) return model.viewport
  const selected = props.places.find(place => place.id === props.selectedId)
  return selected === undefined ? model.viewport : { ...model.viewport, center: [selected.longitude, selected.latitude] }
}

// VIEW

const TONE: Readonly<Record<PlaceTone, string>> = {
  neutral: 'bg-zinc-600 text-white',
  info: 'bg-blue-600 text-white',
  success: 'bg-emerald-600 text-white',
  warning: 'bg-amber-500 text-white',
  danger: 'bg-red-600 text-white',
}

const placeView = (h: Html.H<Message>, place: Place, selected: boolean, clickable: boolean) =>
  MapMarker(h, {
    id: place.id,
    longitude: place.longitude,
    latitude: place.latitude,
    ariaLabel: [place.title, ...place.details].join('. '),
    ...(clickable ? { onPress: Message.ClickedPlace({ id: place.id }) } : {}),
    className: 'group',
    children: [
      h.span
        .attrs({ 'data-place': place.id, 'aria-hidden': 'true' })
        .class(
          'flex items-center justify-center rounded-full font-semibold shadow-md ring-2 ring-background transition-transform',
          place.badge === '' ? 'size-3.5' : 'h-6 min-w-6 px-1.5 text-[10.5px]',
          TONE[place.tone],
          selected && 'scale-125 ring-4 ring-primary',
        )
        .children(place.badge),
      // The tooltip: on hover and on keyboard focus.
      h.span
        .attr('role', 'tooltip')
        .class(
          'pointer-events-none absolute bottom-full z-30 mb-1.5 hidden min-w-32 max-w-64 rounded-md border bg-popover px-2.5 py-1.5 text-left text-[12px] whitespace-normal text-popover-foreground shadow-md group-hover:block group-focus-visible:block',
        )
        .children(
          h.span.class('block font-semibold').children(place.title),
          ...place.details.map(detail => h.span.class('block text-muted-foreground').children(detail)),
        ),
    ],
  })

// COMPONENT

export const PlaceMap = Html.component({
  name: 'PlaceMap',
  props: MapProps,
  model: Model,
  message: Message,
  events: MapEvent,
}).make({
  init: $ => ({
    viewport: viewportOf($.props),
    placesKey: placesKey($.props),
    centerKey: centerKey($.props),
    selectedId: $.props.selectedId,
  }),
  update: ($, message) => {
    const props = $.props
    // Props the viewport hasn't followed yet are followed first.
    const model: Model = {
      viewport: viewportFor(props, $.model),
      placesKey: placesKey(props),
      centerKey: centerKey(props),
      selectedId: props.selectedId,
    }
    return Message.match(message, {
      GotMapMessage: ({ message: mapMessage }) => {
        switch (mapMessage._tag) {
          case 'MapViewportChanged':
            return $.set({
              ...model,
              viewport: { center: mapMessage.center, zoom: mapMessage.zoom, bearing: mapMessage.bearing, pitch: mapMessage.pitch },
            })
          case 'MapClicked':
            return props.pickable
              ? $.set(model).emit(MapEvent.members[1].make({ longitude: mapMessage.longitude, latitude: mapMessage.latitude }))
              : $.set(model)
          default:
            return $.set(model)
        }
      },
      ClickedPlace: ({ id }) => (props.clickable ? $.set(model).emit(MapEvent.members[0].make({ id })) : $.set(model)),
    })
  },
  view: (h, model) => {
    const props = h.props
    return h.div
      .class('w-full')
      .style({ height: `${props.height}px` })
      .children(
        Map(h, {
          key: 'map',
          ariaLabel: props.label,
          viewport: viewportFor(props, model),
          cooperativeGestures: false,
          className: 'h-full min-h-0 rounded-lg border',
          toMessage: message => Message.GotMapMessage({ message }),
          children: [
            ...props.places.map(place => placeView(h, place, place.id === props.selectedId, props.clickable)),
            MapControls(h, { position: 'top-right', showCompass: false }),
          ],
        }),
      )
  },
})
