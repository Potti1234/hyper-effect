import { Schema as S } from 'effect'
import { UiSchema } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Map, MapMessage } from '@/crease/ui/map'
import { MapControls } from '@/crease/ui/map-controls'
import { MapMarker, MapMarkerTooltip } from '@/crease/ui/map-marker'

import type { Incident, Location, Severity } from './domain'

/* The incident map: crease's MapLibre map with a marker per incident and
   the draft pin. MapLibre runs in the browser (the map's mount); markers,
   selection and viewport are the page's Model on the server. What the
   map reports is narrowed to what the pages act on. */

export const Viewport = S.Struct({
  center: S.Tuple([S.Number, S.Number]),
  zoom: S.Number,
  bearing: S.Number,
  pitch: S.Number,
})
export type Viewport = typeof Viewport.Type

export const MUNICH: Viewport = { center: [11.5755, 48.1395], zoom: 12.6, bearing: 0, pitch: 0 }

export const focusOn = (location: Location, viewport: Viewport): Viewport => ({
  ...viewport,
  center: [location.longitude, location.latitude],
  zoom: Math.max(viewport.zoom, 14),
})

export const MapEvent = UiSchema.TaggedEnum({
  SelectedMarker: { id: S.String },
  PickedLocation: { longitude: S.Number, latitude: S.Number },
  MovedMap: { viewport: Viewport },
  Ignored: {},
})
export type MapEvent = typeof MapEvent.Type

// What the mount reports comes from the browser: check it before use.
const isMapMessage = S.is(MapMessage)

const severityClass: Readonly<Record<Severity, string>> = {
  high: 'bg-red-600 text-white',
  medium: 'bg-amber-500 text-white',
  low: 'bg-sky-600 text-white',
}

export type IncidentMapProps<Msg> = Readonly<{
  id: string
  className: string
  markers: ReadonlyArray<Incident>
  selectedId: string | null
  /** Where the incident being reported will go. */
  draft: Location | null
  viewport: Viewport
  /** `pick`: clicking the map picks a location. `view`: read-only. */
  mode: 'pick' | 'view'
  toMessage: (event: MapEvent) => Msg
}>

export const IncidentMap = <Msg>(h: Html.H<Msg>, props: IncidentMapProps<Msg>) => {
  const toEvent = (message: MapMessage): MapEvent => {
    if (!isMapMessage(message)) return MapEvent.Ignored()
    switch (message._tag) {
      case 'MapClicked':
        return props.mode === 'pick'
          ? MapEvent.PickedLocation({ longitude: message.longitude, latitude: message.latitude })
          : MapEvent.Ignored()
      case 'MapViewportChanged':
        return MapEvent.MovedMap({
          viewport: { center: message.center, zoom: message.zoom, bearing: message.bearing, pitch: message.pitch },
        })
      default:
        return MapEvent.Ignored()
    }
  }
  const marker = (incident: Incident) => {
    const isSelected = incident.id === props.selectedId
    return MapMarker(h, {
      id: incident.id,
      longitude: incident.location.longitude,
      latitude: incident.location.latitude,
      ariaLabel: `${incident.id}: ${incident.title}`,
      onPress: props.toMessage(MapEvent.SelectedMarker({ id: incident.id })),
      children: [
        h.span
          .class(
            'flex size-6 items-center justify-center rounded-full text-[10px] font-semibold shadow-md ring-2 ring-background transition-transform',
            severityClass[incident.severity],
            incident.status === 'resolved' && 'opacity-40',
            isSelected && 'size-8 ring-4 ring-primary',
          )
          .attr('aria-hidden', 'true')
          .children(incident.id.slice(-3)),
        MapMarkerTooltip(h, { children: [incident.title] }),
      ],
    })
  }
  const draft =
    props.draft === null
      ? undefined
      : MapMarker(h, {
          id: 'draft',
          longitude: props.draft.longitude,
          latitude: props.draft.latitude,
          ariaLabel: 'New incident location',
          children: [
            h.span
              .class(
                'flex size-7 animate-pulse items-center justify-center rounded-full border-2 border-dashed border-primary bg-background/80 text-sm font-bold text-primary shadow-md',
              )
              .attr('aria-hidden', 'true')
              .children('+'),
          ],
        })
  const { viewport } = props
  return h
    .el('incident-map')
    .attrs({ id: props.id, class: props.className })
    .children(
      Map(h, {
        key: `${props.id}-map`,
        ariaLabel: 'Incident map',
        viewport,
        cooperativeGestures: false,
        className: 'h-full min-h-0 rounded-xl border',
        toMessage: message => props.toMessage(toEvent(message)),
        children: [
          ...props.markers.map(marker),
          draft,
          MapControls(h, { position: 'top-right', showCompass: false }),
          h.div
            .key('readout')
            .class(
              'pointer-events-none absolute bottom-2 left-2 z-20 rounded-md bg-background/90 px-2 py-1 font-mono text-[11px] text-muted-foreground shadow-sm',
            )
            .children(
              `z ${viewport.zoom.toFixed(1)} · ${viewport.center[1].toFixed(4)}, ${viewport.center[0].toFixed(4)}` +
                (props.mode === 'pick' ? ' · click to place' : ''),
            ),
        ],
      }),
    )
}
