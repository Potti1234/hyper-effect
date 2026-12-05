import { Effect, Option, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { memoizeLast } from '@hyper-effect/core'
import { Button } from '@/crease/ui/button'
import { Card } from '@/crease/ui/card'
import { Empty } from '@/crease/ui/empty'
import { Input } from '@/crease/ui/input'
import { ToggleGroup } from '@/crease/ui/toggle-group'

import { requireUser } from './auth'
import {
  Activity,
  Incident,
  Location,
  NewIncident,
  Severity,
  fieldErrors,
  formatTime,
  severityLabel,
} from './domain'
import { header, onDuty, sectionTitle, severityBadge, statusBadge } from './layout'
import * as Levers from './levers'
import { IncidentMap, MapEvent, Viewport, focusOn, MUNICH } from './map'
import { ChangeStatus, ReportIncident } from './commands'
import { type DispatchState, IncidentStore } from './store'

/* The dispatch board. Everything here runs on the server: the list, the
   filter (the kit's toggle group), the search, the report form with Schema
   validation, live updates from other dispatchers, presence, and the map's
   markers and viewport. In the browser, the crease map mount runs MapLibre
   and reports clicks and moves. */

// MODEL

const Filter = S.Literals(['all', 'open', 'assigned', 'resolved'])
type Filter = typeof Filter.Type

const Draft = S.Struct({
  title: S.String,
  severity: Severity,
  location: S.NullOr(Location),
})
type Draft = typeof Draft.Type

const Idle = S.TaggedStruct('Idle', {})
const Reporting = S.TaggedStruct('Reporting', {})

const Model = S.Struct({
  version: S.String,
  incidents: S.Array(Incident),
  activity: S.Array(Activity),
  online: S.Array(S.String),
  filter: Filter,
  query: S.String,
  selectedId: S.NullOr(S.String),
  draft: Draft,
  draftErrors: S.Record(S.String, S.String),
  reportState: S.Union([Idle, Reporting]),
  viewport: Viewport,
})
type Model = typeof Model.Type

const Props = S.Struct({
  me: S.String,
  version: S.String,
  incidents: S.Array(Incident),
  activity: S.Array(Activity),
})
type Props = typeof Props.Type

// MESSAGE

const Message = UiSchema.TaggedEnum({
  ChangedQuery: { query: S.String },
  ClickedIncident: { id: S.String },
  ClickedTakeIncident: { id: S.String },
  ClickedResolveIncident: { id: S.String },
  ClickedReopenIncident: { id: S.String },
  ChangedDraftTitle: { title: S.String },
  SelectedDraftSeverity: { severity: Severity },
  SubmittedDraft: {},
  ClickedDiscardDraft: {},
  ToggledFilter: { value: S.Array(S.String) },
  GotMapEvent: { event: MapEvent },
  ChangedDispatch: {
    version: S.String,
    incidents: S.Array(Incident),
    activity: S.Array(Activity),
  },
  ChangedOnline: { online: S.Array(S.String) },
  SucceededReportIncident: { id: S.String },
})

// SUBSCRIPTION

// Every board session subscribes to the same feeds: build each Message once
// per change and share it (see `memoizeLast`).
const changedDispatch = Levers.memoizeMessages
  ? memoizeLast((state: DispatchState) => Message.ChangedDispatch(state))
  : (state: DispatchState) => Message.ChangedDispatch(state)
const changedOnline = Levers.memoizeMessages
  ? memoizeLast((online: ReadonlyArray<string>) => Message.ChangedOnline({ online }))
  : (online: ReadonlyArray<string>) => Message.ChangedOnline({ online })

const dispatch = Subscription.make(
  'dispatch',
  Stream.unwrap(
    Effect.gen(function* () {
      const store = yield* IncidentStore
      return store.changes.pipe(Stream.map(changedDispatch))
    }),
  ),
)

const presence = (me: string) => Subscription.make('presence', me, me => onDuty(me).pipe(Stream.map(changedOnline)))

// HELPERS

const emptyDraft: Draft = { title: '', severity: 'medium', location: null }

const decodeDraft = S.decodeUnknownExit(NewIncident)

const isFilter = S.is(Filter)

const visibleIncidents = (model: Model): ReadonlyArray<Incident> => {
  const query = model.query.trim().toLowerCase()
  return model.incidents.filter(
    incident =>
      (model.filter === 'all' || incident.status === model.filter) &&
      (query === '' || incident.title.toLowerCase().includes(query) || incident.id.toLowerCase().includes(query)),
  )
}

const selectedIncident = (model: Model): Incident | undefined =>
  model.incidents.find(incident => incident.id === model.selectedId)

/** Selects an incident and moves the map to it. */
const select = (model: Model, id: string | null): Model => {
  const incident = model.incidents.find(candidate => candidate.id === id)
  return {
    ...model,
    selectedId: id,
    viewport: incident === undefined || id === model.selectedId ? model.viewport : focusOn(incident.location, model.viewport),
  }
}

// COMPONENT

const FILTERS: ReadonlyArray<Readonly<{ value: Filter; label: string }>> = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'resolved', label: 'Resolved' },
]

const SEVERITIES: ReadonlyArray<Severity> = ['low', 'medium', 'high']

export const Board = Html.component({
  name: 'Board',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({
    version: $.props.version,
    incidents: $.props.incidents,
    activity: $.props.activity,
    online: [],
    filter: 'all',
    query: '',
    selectedId: null,
    draft: emptyDraft,
    draftErrors: {},
    reportState: Idle.make({}),
    viewport: MUNICH,
  }),
  update: {
    ChangedQuery: ($, { query }) => $.evolve({ query }),
    ClickedIncident: ($, { id }) => $.set(select($.model, $.model.selectedId === id ? null : id)),
    ClickedTakeIncident: ($, { id }) => $.run(ChangeStatus.make({ id, status: 'assigned', by: $.props.me }).pipe(Command.asNoop)),
    ClickedResolveIncident: ($, { id }) => $.run(ChangeStatus.make({ id, status: 'resolved', by: $.props.me }).pipe(Command.asNoop)),
    ClickedReopenIncident: ($, { id }) => $.run(ChangeStatus.make({ id, status: 'open', by: $.props.me }).pipe(Command.asNoop)),
    ChangedDraftTitle: ($, { title }) => $.evolve({ draft: { ...$.model.draft, title } }),
    SelectedDraftSeverity: ($, { severity }) => $.evolve({ draft: { ...$.model.draft, severity } }),
    SubmittedDraft: $ => {
      const model = $.model
      if (model.reportState._tag === 'Reporting') return model
      const draft = { ...model.draft, title: model.draft.title.trim() }
      const decoded = decodeDraft(draft, { errors: 'all' })
      if (decoded._tag === 'Failure') {
        const errors = Option.match(
          Option.filter(
            Option.fromNullishOr(decoded.cause.reasons.find(reason => reason._tag === 'Fail')?.error),
            S.isSchemaError,
          ),
          {
            onNone: () => ({ '': 'Check the form.' }),
            onSome: error => fieldErrors(error.issue),
          },
        )
        return $.evolve({ draftErrors: errors })
      }
      const { location, ...rest } = decoded.value
      if (location === null) return model
      return $.evolve({ draftErrors: {}, reportState: Reporting.make({}) }).run(
        ReportIncident.make({ ...rest, location, by: $.props.me }).pipe(
          Command.map(id => Message.SucceededReportIncident({ id })),
        ),
      )
    },
    ClickedDiscardDraft: $ => $.evolve({ draft: emptyDraft, draftErrors: {} }),
    ToggledFilter: ($, { value }) => {
      // Pressing the pressed filter releases it: keep the filter as it is.
      const [next] = value
      return next !== undefined && isFilter(next) ? $.evolve({ filter: next }) : $.model
    },
    GotMapEvent: ($, { event }) =>
      MapEvent.match(event, {
        SelectedMarker: ({ id }) => $.set(select($.model, id)),
        PickedLocation: ({ longitude, latitude }) =>
          $.evolve({
            draft: { ...$.model.draft, location: { longitude, latitude } },
            draftErrors: { ...$.model.draftErrors, location: '' },
          }),
        MovedMap: ({ viewport }) => $.evolve({ viewport }),
        Ignored: () => $.model,
      }),
    ChangedDispatch: ($, { version, incidents, activity }) => $.evolve({ version, incidents, activity }),
    ChangedOnline: ($, { online }) => $.evolve({ online }),
    SucceededReportIncident: ($, { id }) =>
      $.set({
        ...select($.model, id),
        draft: emptyDraft,
        draftErrors: {},
        reportState: Idle.make({}),
        filter: $.model.filter === 'all' || $.model.filter === 'open' ? $.model.filter : 'all',
      }),
  },
  subscriptions: $ => [dispatch, presence($.props.me)],
  head: $ => {
    const open = $.model.incidents.filter(incident => incident.status === 'open').length
    return [Head.title(open === 0 ? 'Dispatch' : `(${open}) Dispatch`)]
  },
  view: (h, model) => {
    const me = h.props.me
    const incidents = visibleIncidents(model)

    const incidentRow = (incident: Incident) => {
      const isSelected = incident.id === model.selectedId
      return h.li
        .key(incident.id)
        .attr('id', `incident-${incident.id}`)
        .children(
          h.button
            .attrs({ type: 'button', id: `row-${incident.id}`, 'aria-pressed': isSelected ? 'true' : 'false' })
            .class(
              'grid w-full gap-1.5 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted',
              isSelected && 'border-primary bg-muted ring-1 ring-primary',
              incident.status === 'resolved' && 'opacity-60',
            )
            .on('click', Message.ClickedIncident({ id: incident.id }))
            .children(
              h.div.class('flex items-center justify-between gap-2').children(
                h.span.class('font-mono text-xs text-muted-foreground').children(incident.id),
                h.span.class('flex gap-1').children(severityBadge(h, incident.severity), statusBadge(h, incident.status)),
              ),
              h.span.class('font-medium leading-snug').children(incident.title),
              h.span
                .class('text-xs text-muted-foreground')
                .children(
                  `Reported ${formatTime(incident.createdAt)}` +
                    (incident.assignee === null ? '' : ` · ${incident.assignee}`) +
                    (incident.comments.length === 0 ? '' : ` · ${incident.comments.length} comments`),
                ),
            ),
        )
    }

    const incidentList = Card(h, {
      className: 'min-h-0',
      children: card => [
        card.header({
          children: [
            sectionTitle(
              h,
              'Incidents',
              h.span.attr('id', 'incident-count').class('text-xs text-muted-foreground').children(`${incidents.length} shown`),
            ),
          ],
        }),
        card.content({
          className: 'grid gap-3',
          children: [
            h.div.attr('id', 'incident-controls').class('grid gap-3').children(
              ToggleGroup(h, {
                key: 'status-filter',
                ariaLabel: 'Filter by status',
                variant: 'outline',
                size: 'sm',
                props: { value: [model.filter], items: FILTERS.map(({ value }) => ({ value })) },
                renderItem: value => ({ children: [FILTERS.find(filter => filter.value === value)?.label ?? value] }),
                onEmit: { Toggled: ({ value }) => Message.ToggledFilter({ value }) },
              }),
              Input(h, {
                id: 'search',
                element: h.input.attrs({ placeholder: 'Search title or id', 'aria-label': 'Search incidents' }),
                props: { value: model.query },
                onUpdate: ({ value }) => Message.ChangedQuery({ query: value }),
              }),
            ),
            h.div.attr('id', 'incident-rows').children(
              incidents.length === 0
                ? Empty(h, { title: 'Nothing here', description: 'No incident matches the filter.' })
                : h.ul.class('grid gap-2').attr('aria-label', 'Incidents').children(incidents.map(incidentRow)),
            ),
          ],
        }),
      ],
    })

    const selected = selectedIncident(model)
    const selectionPanel =
      selected === undefined
        ? Card(h, {
            id: 'selection',
            children: card => [
              card.content({
                children: [h.p.class('text-sm text-muted-foreground').children('Select an incident in the list or on the map.')],
              }),
            ],
          })
        : Card(h, {
            id: 'selection',
            children: card => [
              card.header({
                children: [
                  sectionTitle(
                    h,
                    selected.id,
                    h.span.class('flex gap-1').children(severityBadge(h, selected.severity), statusBadge(h, selected.status)),
                  ),
                  h.p.class('text-base font-medium').children(selected.title),
                ],
              }),
              card.content({
                className: 'grid gap-3 text-sm',
                children: [
                  h.p
                    .class('text-muted-foreground')
                    .children(
                      (selected.assignee === null ? 'Unassigned' : `Assigned to ${selected.assignee}`) +
                        ` · ${selected.location.latitude.toFixed(4)}, ${selected.location.longitude.toFixed(4)}`,
                    ),
                  h.div.class('flex flex-wrap items-center gap-2').children(
                    selected.status === 'open'
                      ? Button(h, { size: 'sm', onPress: Message.ClickedTakeIncident({ id: selected.id }) })
                          .key('take')
                          .children('Take it')
                      : undefined,
                    selected.status !== 'resolved'
                      ? Button(h, { size: 'sm', variant: 'outline', onPress: Message.ClickedResolveIncident({ id: selected.id }) })
                          .key('resolve')
                          .children('Resolve')
                      : Button(h, { size: 'sm', variant: 'outline', onPress: Message.ClickedReopenIncident({ id: selected.id }) })
                          .key('reopen')
                          .children('Reopen'),
                    h.a
                      .key('details')
                      .attr('href', `/incidents/${selected.id}`)
                      .class('ml-auto text-sm font-medium underline-offset-4 hover:underline')
                      .children('Open details →'),
                  ),
                ],
              }),
            ],
          })

    const errors = model.draftErrors
    const isReporting = model.reportState._tag === 'Reporting'
    const locationError = errors['location'] ?? ''
    const titleError = errors['title'] ?? ''
    const reportForm = Card(h, {
      id: 'report',
      children: card => [
        card.header({ children: [sectionTitle(h, 'Report an incident')] }),
        card.content({
          children: [
            h.form
            .class('grid gap-3')
            .on('submit', Message.SubmittedDraft(), { preventDefault: true })
            .children(
              Input(h, {
                id: 'draft-title',
                label: 'What happened?',
                description: titleError === '' ? 'Validated by the NewIncident Schema on the server.' : titleError,
                invalid: titleError !== '',
                element: h.input.attr('placeholder', 'Pothole on Ludwigstraße'),
                props: { value: model.draft.title },
                onUpdate: ({ value }) => Message.ChangedDraftTitle({ title: value }),
              }),
              h.div.class('grid gap-2').children(
                h.span.class('text-sm font-medium').children('Severity'),
                h.div
                  .class('flex gap-2')
                  .attrs({ role: 'group', 'aria-label': 'Severity' })
                  .children(
                    SEVERITIES.map(severity =>
                      Button(h, {
                        size: 'sm',
                        variant: model.draft.severity === severity ? 'default' : 'outline',
                        onPress: Message.SelectedDraftSeverity({ severity }),
                      })
                        .key(severity)
                        .children(severityLabel[severity]),
                    ),
                  ),
              ),
              h.p
                .class('text-sm', locationError === '' ? 'text-muted-foreground' : 'text-destructive')
                .children(
                  model.draft.location === null
                    ? locationError === ''
                      ? 'Location: click the map to place it.'
                      : locationError
                    : `Location: ${model.draft.location.latitude.toFixed(4)}, ${model.draft.location.longitude.toFixed(4)}`,
                ),
              h.div.class('flex gap-2').children(
                Button(h, { type: 'submit', isLoading: isReporting }).children(isReporting ? 'Reporting...' : 'Report'),
                Button(h, { variant: 'ghost', onPress: Message.ClickedDiscardDraft() }).children('Discard'),
              ),
            ),
          ],
        }),
      ],
    })

    const activityFeed = Card(h, {
      id: 'activity',
      children: card => [
        card.header({ children: [sectionTitle(h, 'Activity')] }),
        card.content({
          children: [
            h.ol
            .class('grid gap-1.5 text-sm')
            .attr('aria-label', 'Activity')
            .children(
              model.activity.slice(0, 8).map(item =>
                h.li
                  .key(String(item.id))
                  .class('flex gap-2')
                  .children(
                    h.span.class('font-mono text-xs leading-5 text-muted-foreground').children(formatTime(item.at)),
                    h.span.children(item.text),
                  ),
              ),
            ),
          ],
        }),
      ],
    })

    return h.div.class('flex min-h-screen flex-col bg-muted/30').children(
      header(h, { me, online: model.online }),
      h.main.class('grid flex-1 gap-4 p-4 sm:p-6 lg:grid-cols-[minmax(320px,400px)_1fr]').children(
        incidentList,
        h.div.class('grid content-start gap-4').children(
          IncidentMap(h, {
            id: 'board-map',
            className: 'block h-[420px]',
            markers: incidents,
            selectedId: model.selectedId,
            draft: model.draft.location,
            viewport: model.viewport,
            mode: 'pick',
            toMessage: event => Message.GotMapEvent({ event }),
          }),
          h.div.class('grid gap-4 xl:grid-cols-2').children(selectionPanel, reportForm),
          activityFeed,
        ),
      ),
    )
  },
})

// PAGE

export const page = Hyper.page({
  name: 'board',
  component: Board,
  props: request =>
    Effect.gen(function* () {
      const me = yield* requireUser(request)
      const store = yield* IncidentStore
      const state = yield* store.current
      return { me, ...state }
    }),
})
