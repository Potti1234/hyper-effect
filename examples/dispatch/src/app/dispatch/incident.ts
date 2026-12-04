import { Effect, Option, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { memoizeLast, PageNotFound } from '@hyper-effect/core'
import { Button } from '@/crease/ui/button'
import { Card } from '@/crease/ui/card'
import { Textarea } from '@/crease/ui/textarea'

import { requireUser } from './auth'
import { CommentText, Incident, formatTime } from './domain'
import { header, onDuty, sectionTitle, severityBadge, statusBadge } from './layout'
import * as Levers from './levers'
import { IncidentMap, MapEvent, Viewport, focusOn, MUNICH } from './map'
import { ChangeStatus, PostComment } from './commands'
import { IncidentStore } from './store'

/* One incident: its comment thread (live across every open page), status
   actions, and the map in read-only mode. The page is a second page at its
   own path; its props load the incident and answer 404 for an unknown id. */

// MODEL

const Idle = S.TaggedStruct('Idle', {})
const Posting = S.TaggedStruct('Posting', {})

const Model = S.Struct({
  incident: Incident,
  online: S.Array(S.String),
  comment: S.String,
  commentError: S.NullOr(S.String),
  postState: S.Union([Idle, Posting]),
  viewport: Viewport,
})

const Props = S.Struct({ me: S.String, incident: Incident })

// MESSAGE

const Message = UiSchema.TaggedEnum({
  ChangedComment: { text: S.String },
  SubmittedComment: {},
  ClickedTakeIncident: {},
  ClickedResolveIncident: {},
  ClickedReopenIncident: {},
  GotMapEvent: { event: MapEvent },
  ChangedIncident: { incident: Incident },
  ChangedOnline: { online: S.Array(S.String) },
  SucceededPostComment: {},
})

// SUBSCRIPTION

// Every page of an incident sees the same changes: build each Message once
// and share it (see `memoizeLast`).
const changedIncident = Levers.memoizeMessages
  ? memoizeLast((incident: Incident) => Message.ChangedIncident({ incident }))
  : (incident: Incident) => Message.ChangedIncident({ incident })
const changedOnline = Levers.memoizeMessages
  ? memoizeLast((online: ReadonlyArray<string>) => Message.ChangedOnline({ online }))
  : (online: ReadonlyArray<string>) => Message.ChangedOnline({ online })

const incidentChanges = (id: string) =>
  Subscription.make('incident', id, id =>
    Stream.unwrap(
      Effect.gen(function* () {
        const store = yield* IncidentStore
        return store.changes.pipe(
          Stream.map(state => state.incidents.find(incident => incident.id === id)),
          Stream.filter((incident): incident is Incident => incident !== undefined),
          // The store replaces only the incident that changed.
          Stream.changesWith((previous: Incident, next: Incident) => previous === next),
          Stream.map(changedIncident),
        )
      }),
    ),
  )

const presence = (me: string) => Subscription.make('presence', me, me => onDuty(me).pipe(Stream.map(changedOnline)))

// COMPONENT

const decodeComment = S.decodeUnknownOption(CommentText)

export const IncidentPage = Html.component({
  name: 'IncidentPage',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({
    incident: $.props.incident,
    online: [],
    comment: '',
    commentError: null,
    postState: Idle.make({}),
    viewport: focusOn($.props.incident.location, MUNICH),
  }),
  update: {
    ChangedComment: ($, { text }) => $.evolve({ comment: text, commentError: null }),
    SubmittedComment: $ => {
      if ($.model.postState._tag === 'Posting') return $.model
      return Option.match(decodeComment($.model.comment.trim()), {
        onNone: () => $.evolve({ commentError: 'Write something first.' }),
        onSome: text =>
          $.evolve({ postState: Posting.make({}) }).run(
            PostComment.make({ id: $.model.incident.id, text, by: $.props.me }).pipe(
              Command.map(() => Message.SucceededPostComment()),
            ),
          ),
      })
    },
    ClickedTakeIncident: $ => $.run(ChangeStatus.make({ id: $.model.incident.id, status: 'assigned', by: $.props.me }).pipe(Command.asNoop)),
    ClickedResolveIncident: $ => $.run(ChangeStatus.make({ id: $.model.incident.id, status: 'resolved', by: $.props.me }).pipe(Command.asNoop)),
    ClickedReopenIncident: $ => $.run(ChangeStatus.make({ id: $.model.incident.id, status: 'open', by: $.props.me }).pipe(Command.asNoop)),
    GotMapEvent: ($, { event }) => (event._tag === 'MovedMap' ? $.evolve({ viewport: event.viewport }) : $.model),
    ChangedIncident: ($, { incident }) => $.evolve({ incident }),
    ChangedOnline: ($, { online }) => $.evolve({ online }),
    SucceededPostComment: $ => $.evolve({ comment: '', commentError: null, postState: Idle.make({}) }),
  },
  subscriptions: $ => [incidentChanges($.props.incident.id), presence($.props.me)],
  head: $ => [Head.title(`${$.model.incident.id} · Dispatch`)],
  view: (h, model) => {
    const me = h.props.me
    const { incident } = model

    const comments =
      incident.comments.length === 0
        ? h.p
            .class('text-sm text-muted-foreground')
            .children('No comments yet. Open this page in a second window and watch comments arrive.')
        : h.ol
            .class('grid gap-3')
            .attr('aria-label', 'Comments')
            .children(
              incident.comments.map((comment, index) =>
                h.li
                  .key(String(index))
                  .class('grid gap-1 rounded-lg bg-muted/60 px-3 py-2 text-sm')
                  .children(
                    h.span
                      .class('flex justify-between text-xs text-muted-foreground')
                      .children(h.span.class('font-medium text-foreground').children(comment.author), formatTime(comment.at)),
                    h.p.class('whitespace-pre-wrap').children(comment.text),
                  ),
              ),
            )

    const isPosting = model.postState._tag === 'Posting'
    const commentForm = h.form
      .class('grid gap-3')
      .on('submit', Message.SubmittedComment(), { preventDefault: true })
      .children(
        Textarea(h, {
          id: 'comment',
          label: `Comment as ${me}`,
          value: model.comment,
          element: h.textarea.attrs({ rows: '3', placeholder: 'Crew on site, ETA 10 minutes…' }),
          invalid: model.commentError !== null,
          ...(model.commentError === null ? {} : { description: model.commentError }),
          onInput: text => Message.ChangedComment({ text }),
        }),
        h.div
          .class('flex justify-end')
          .children(
            Button(h, { type: 'submit', isLoading: isPosting }).children(isPosting ? 'Posting...' : 'Post comment'),
          ),
      )

    const details = h.div
      .attr('id', 'incident-details')
      .class('grid gap-2')
      .children(
        h.div
          .class('flex flex-wrap items-center gap-2')
          .children(
            h.span.class('font-mono text-sm text-muted-foreground').children(incident.id),
            severityBadge(h, incident.severity),
            statusBadge(h, incident.status),
          ),
        h.h1.class('text-2xl font-semibold tracking-tight').children(incident.title),
        h.p
          .class('text-sm text-muted-foreground')
          .children(
            `Reported ${formatTime(incident.createdAt)} · ` +
              (incident.assignee === null ? 'Unassigned' : `Assigned to ${incident.assignee}`),
          ),
        h.div
          .class('flex gap-2')
          .children(
            incident.status === 'open'
              ? Button(h, { size: 'sm', onPress: Message.ClickedTakeIncident() }).key('take').children('Take it')
              : undefined,
            incident.status === 'resolved'
              ? Button(h, { size: 'sm', variant: 'outline', onPress: Message.ClickedReopenIncident() })
                  .key('reopen')
                  .children('Reopen')
              : Button(h, { size: 'sm', variant: 'outline', onPress: Message.ClickedResolveIncident() })
                  .key('resolve')
                  .children('Resolve'),
          ),
      )

    const commentsCard = Card(h, {
      id: 'comments',
      children: card => [
        card.header({
          children: [
            sectionTitle(
              h,
              'Comments',
              h.span.class('text-xs text-muted-foreground').children(String(incident.comments.length)),
            ),
          ],
        }),
        card.content({ className: 'grid gap-4', children: [comments, commentForm] }),
      ],
    })

    return h.div.class('flex min-h-screen flex-col bg-muted/30').children(
      header(h, { me, online: model.online }),
      h.main.class('mx-auto grid w-full max-w-5xl gap-4 p-4 sm:p-6 lg:grid-cols-[1fr_340px]').children(
        h.div
          .class('grid content-start gap-4')
          .children(
            h.a.attr('href', '/').class('text-sm text-muted-foreground hover:text-foreground').children('← Board'),
            details,
            commentsCard,
          ),
        IncidentMap(h, {
          id: 'incident-map',
          className: 'block h-[360px] lg:sticky lg:top-6',
          markers: [incident],
          selectedId: incident.id,
          draft: null,
          viewport: model.viewport,
          mode: 'view',
          toMessage: event => Message.GotMapEvent({ event }),
        }),
      ),
    )
  },
})

// PAGE

export const page = Hyper.page({
  name: 'incident',
  component: IncidentPage,
  props: request =>
    Effect.gen(function* () {
      const me = yield* requireUser(request)
      const store = yield* IncidentStore
      const incident = yield* store.find(request.params['id'] ?? '').pipe(Effect.mapError(() => new PageNotFound()))
      return { me, incident }
    }),
})
