import { Effect, Layer, Schema as S, SchemaIssue, Stream } from 'effect'
import { Command, Component, Head, Subscription, UiSchema } from 'effect/ui'
import { Html, HtmlCommand, HtmlSubscription } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { memoizeLast } from '@hyper-effect/core'

import { Button } from '@/crease/ui/button'
import { Card } from '@/crease/ui/card'
import { Input } from '@/crease/ui/input'

import { requireUser } from '../auth'
import { Task, Tasks } from './store'

/* The task list: an Effect UI component whose renderer runs on the server.

   - Model, Message, update and view are plain Effect UI; the browser only
     receives patches and posts events.
   - Every page shows the shared list live, through a Subscription on the
     store's change feed.
   - Rows are keyed: a change to one task sends one row. */

// MODEL

export const Filter = S.Literals(['all', 'open', 'done'])
export type Filter = typeof Filter.Type

export const Model = S.Struct({
  tasks: S.Array(Task),
  filter: Filter,
  /** What the user is typing. */
  draft: S.String,
  draftError: S.NullOr(S.String),
  isAdding: S.Boolean,
  /** The last change that failed, such as a task someone else deleted. */
  notice: S.NullOr(S.String),
})
export type Model = typeof Model.Type

export const Props = S.Struct({ user: S.String, tasks: S.Array(Task) })

// MESSAGE

export const Message = UiSchema.TaggedEnum({
  ChangedDraft: { title: S.String },
  SubmittedDraft: {},
  ClickedToggle: { id: S.String },
  ClickedRemove: { id: S.String },
  ClickedFilter: { filter: Filter },
  ClickedDismissNotice: {},
  PressedNewTask: {},
  CompletedFocus: {},
  GotTasks: { tasks: S.Array(Task) },
  SucceededAdd: {},
  CompletedChange: {},
  FailedChange: { reason: S.String },
})
export type Message = typeof Message.Type

// VALIDATION

const MAX_TITLE = 120

export const Title = S.String.pipe(
  S.check(
    S.isMinLength(1, { message: 'Describe the task.' }),
    S.isMaxLength(MAX_TITLE, { message: `At most ${MAX_TITLE} characters.` }),
  ),
)
const decodeTitle = S.decodeUnknownExit(Title)
const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1()

/** The trimmed title, or the message of the first check it fails. */
export const validateTitle = (draft: string): Readonly<{ title: string } | { error: string }> => {
  const decoded = decodeTitle(draft.trim())
  if (decoded._tag === 'Success') return { title: decoded.value }
  const error = decoded.cause.reasons.find(reason => reason._tag === 'Fail')?.error
  return {
    error: (S.isSchemaError(error) ? formatIssues(error.issue).issues[0]?.message : undefined) ?? 'Check the title.',
  }
}

// COMMANDS
//
// They use the app's Tasks service, so they are Command.Services: the layer
// below provides their implementation, and the component only issues them.

export class AddTask extends Command.Service<AddTask>()('{{name}}/AddTask', {
  args: { title: S.String, by: S.String },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tasks = yield* Tasks
      return ({ title, by }) => tasks.add(title, by).pipe(Effect.as(Component.noop))
    }),
  )
}

/** Whether a change went through; a task someone else deleted fails. */
const Outcome = S.Union([S.TaggedStruct('Done', {}), S.TaggedStruct('NotFound', {})])

export class ToggleTask extends Command.Service<ToggleTask>()('{{name}}/ToggleTask', {
  args: { id: S.String },
  success: Outcome,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tasks = yield* Tasks
      return ({ id }) =>
        tasks.toggle(id).pipe(
          Effect.as({ _tag: 'Done' } as const),
          Effect.catchTag('TaskNotFound', () => Effect.succeed({ _tag: 'NotFound' } as const)),
        )
    }),
  )
}

export class RemoveTask extends Command.Service<RemoveTask>()('{{name}}/RemoveTask', {
  args: { id: S.String },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tasks = yield* Tasks
      // Removing a task that is gone already is no failure.
      return ({ id }) => tasks.remove(id).pipe(Effect.ignore, Effect.as(Component.noop))
    }),
  )
}

export const commands = Layer.mergeAll(AddTask.layer, ToggleTask.layer, RemoveTask.layer)

// SUBSCRIPTION

// One Message per change of the list, shared by every session (instead of
// each session building its own copy).
const gotTasks = memoizeLast((tasks: ReadonlyArray<Task>) => Message.GotTasks({ tasks }))

const taskChanges = Subscription.make(
  'tasks',
  Stream.unwrap(
    Effect.gen(function* () {
      const tasks = yield* Tasks
      return tasks.changes.pipe(Stream.map(gotTasks))
    }),
  ),
)

// A document shortcut: the browser posts the keydown, the session matches it.
const keys = HtmlSubscription.shortcuts([{ key: 'n', message: Message.PressedNewTask() }])

// VIEW

const TaskTitle = Html.ref('TaskTitle', 'input')

const FILTERS: ReadonlyArray<Readonly<{ value: Filter; label: string }>> = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'done', label: 'Done' },
]

const visibleTasks = (model: Model): ReadonlyArray<Task> =>
  model.filter === 'all' ? model.tasks : model.tasks.filter(task => task.isDone === (model.filter === 'done'))

const openCount = (model: Model): number => model.tasks.filter(task => !task.isDone).length

// COMPONENT

export const TaskList = Html.component({
  name: 'TaskList',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({
    tasks: $.props.tasks,
    filter: 'all',
    draft: '',
    draftError: null,
    isAdding: false,
    notice: null,
  }),
  update: {
    ChangedDraft: ($, { title }) => $.evolve({ draft: title, draftError: null }),
    SubmittedDraft: $ => {
      if ($.model.isAdding) return $.model
      const validated = validateTitle($.model.draft)
      return 'error' in validated
        ? $.evolve({ draftError: validated.error })
        : $.evolve({ isAdding: true }).run(
            AddTask.make({ title: validated.title, by: $.props.user }).pipe(Command.map(() => Message.SucceededAdd())),
          )
    },
    // Clearing the draft in the Model clears the input.
    SucceededAdd: $ => $.evolve({ draft: '', isAdding: false }),
    ClickedToggle: ($, { id }) =>
      $.run(
        ToggleTask.make({ id }).pipe(
          Command.map(outcome =>
            outcome._tag === 'Done' ? Message.CompletedChange() : Message.FailedChange({ reason: 'That task was just deleted.' }),
          ),
        ),
      ),
    ClickedRemove: ($, { id }) => $.run(RemoveTask.make({ id }).pipe(Command.map(() => Message.CompletedChange()))),
    ClickedFilter: ($, { filter }) => $.evolve({ filter }),
    ClickedDismissNotice: $ => $.evolve({ notice: null }),
    PressedNewTask: $ => $.run(HtmlCommand.focus(TaskTitle, () => Message.CompletedFocus())),
    CompletedFocus: $ => $.model,
    GotTasks: ($, { tasks }) => $.evolve({ tasks }),
    CompletedChange: $ => $.model,
    FailedChange: ($, { reason }) => $.evolve({ notice: reason }),
  },
  subscriptions: () => [taskChanges, keys],
  head: $ => {
    const open = openCount($.model)
    return [Head.title(open === 0 ? '{{title}}' : `(${open}) {{title}}`)]
  },
  view: (h, model) => {
    const user = h.props.user

    const header = h.header
      .attr('id', 'page-header')
      .class('flex items-center justify-between gap-3 border-b bg-background px-4 py-3 sm:px-6')
      .children(
        h.span.class('text-base font-semibold').children('{{title}}'),
        h.div.class('flex items-center gap-2 text-sm text-muted-foreground').children(
          h.span.children(user),
          // A plain form post: signing out is a navigation, not an event.
          h.form
            .attrs({ method: 'post', action: '/logout' })
            .children(Button(h, { type: 'submit', variant: 'ghost', size: 'sm' }).children('Sign out')),
        ),
      )

    const newTaskForm = h.form
      .attr('id', 'new-task')
      .class('flex items-start gap-2')
      .on('submit', Message.SubmittedDraft(), { preventDefault: true })
      .children(
        h.div.class('flex-1').children(
          Input(h, {
            id: 'task-title',
            element: h.input.ref(TaskTitle).attrs({ 'aria-label': 'New task', placeholder: 'What needs doing?' }),
            props: { value: model.draft },
            onUpdate: ({ value }) => Message.ChangedDraft({ title: value }),
            ...(model.draftError === null ? {} : { description: model.draftError, invalid: true }),
          }),
        ),
        Button(h, { type: 'submit', isLoading: model.isAdding }).children('Add'),
      )

    const notice = h.div
      .attrs({ id: 'notice', 'aria-live': 'polite' })
      .children(
        model.notice === null
          ? undefined
          : h.div
              .class('flex items-center justify-between gap-2 rounded-md border bg-muted px-3 py-2 text-sm')
              .children(
                model.notice,
                Button(h, { variant: 'ghost', size: 'xs', onPress: Message.ClickedDismissNotice() }).children('Dismiss'),
              ),
      )

    const filters = h.div
      .attr('id', 'filters')
      .class('flex items-center justify-between gap-2 text-sm')
      .children(
        h.div.class('flex gap-1').attrs({ role: 'group', 'aria-label': 'Show' }).children(
          ...FILTERS.map(({ value, label }) =>
            Button(h, {
              variant: model.filter === value ? 'secondary' : 'ghost',
              size: 'sm',
              onPress: Message.ClickedFilter({ filter: value }),
            })
              .key(value)
              .children(label),
          ),
        ),
        h.span
          .class('text-muted-foreground')
          .attr('aria-live', 'polite')
          .children(`${openCount(model)} open of ${model.tasks.length}`),
      )

    const taskRow = (task: Task) =>
      h.li
        .key(task.id)
        .attr('id', `task-${task.id}`)
        .class('flex items-center gap-3 py-2')
        .children(
          h.button
            .attrs({ type: 'button', 'aria-pressed': task.isDone ? 'true' : 'false', 'aria-label': `Done: ${task.title}` })
            .class(
              'flex size-5 shrink-0 items-center justify-center rounded border text-xs',
              task.isDone && 'border-primary bg-primary text-primary-foreground',
            )
            .on('click', Message.ClickedToggle({ id: task.id }))
            .children(task.isDone ? '✓' : ''),
          h.div.class('min-w-0 flex-1').children(
            h.p.class('truncate', task.isDone && 'text-muted-foreground line-through').children(task.title),
            h.p.class('text-xs text-muted-foreground').children(`by ${task.createdBy}`),
          ),
          Button(h, {
            element: h.button.attr('aria-label', `Remove ${task.title}`),
            variant: 'ghost',
            size: 'xs',
            onPress: Message.ClickedRemove({ id: task.id }),
          }).children('Remove'),
        )

    const visible = visibleTasks(model)
    const taskList =
      visible.length === 0
        ? h.p.attr('id', 'task-list').class('py-6 text-center text-sm text-muted-foreground').children('Nothing here.')
        : h.ul.attr('id', 'task-list').class('divide-y').children(...visible.map(taskRow))

    return h.div.class('flex min-h-screen flex-col bg-muted/30').children(
      header,
      h.main.class('mx-auto grid w-full max-w-2xl gap-4 p-4 sm:p-6').children(
        Card(h, {
          children: card => [
            card.header({ children: [card.title({ children: ['Tasks'] })] }),
            card.content({ className: 'grid gap-4', children: [newTaskForm, notice, filters, taskList] }),
          ],
        }),
      ),
    )
  },
})

// PAGE

export const page = Hyper.page({
  name: 'tasks',
  component: TaskList,
  // Runs per page load: authenticate, then load what the page shows.
  props: request =>
    Effect.gen(function* () {
      const user = yield* requireUser(request)
      const tasks = yield* Tasks.use(store => store.current)
      return { user, tasks }
    }),
})
