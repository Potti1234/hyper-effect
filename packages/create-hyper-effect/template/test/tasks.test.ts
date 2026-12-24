import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { nodeOf, openPage, openStream, payloads, postBatch, readUntil, serve } from '@hyper-effect/core/testing'

import { USER_COOKIE_NAME, cookieValue } from '@/app/auth'
import * as TaskPage from '@/app/tasks/page'
import { Tasks } from '@/app/tasks/store'

/* Two kinds of tests:
   - The component in a scene: Effect UI's HtmlScene clicks and types into
     its view and resolves Commands by hand.
   - The page over HTTP, as a browser drives it: @hyper-effect/core/testing
     serves the page with its services and posts events. */

const props = { user: 'ada', tasks: [] }
const titleInput = HtmlLocator.label('New task')
const addButton = HtmlLocator.role('button', { name: 'Add' })

describe('tasks: the component (HtmlScene)', () => {
  it.effect('refuses an empty title and adds a valid one', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TaskPage.TaskList, props)
      s.type(titleInput, '   ')
        .click(addButton)
        .expect(Locator.text('Describe the task.'))
        .toExist()
        .type(titleInput, '  Water the plants ')
        .click(addButton)
        .expectExact(TaskPage.AddTask.make({ title: 'Water the plants', by: 'ada' }))
        .expect(addButton)
        .toHaveAttribute('aria-busy', 'true')
        .resolve(TaskPage.AddTask, Component.noop)
        .expect(addButton)
        .toHaveAttribute('aria-busy', false)
      // The input's value is a property, not an attribute.
      assert.strictEqual(HtmlLocator.value(s.get(titleInput)), '')
    }).pipe(Effect.scoped),
  )

  it.effect('shows why a change failed', () =>
    Effect.gen(function* () {
      const task = { id: 'gone', title: 'Gone', isDone: false, createdBy: 'bob', createdAt: 0 }
      const s = yield* HtmlScene.make(TaskPage.TaskList, { ...props, tasks: [task] })
      s.click(HtmlLocator.role('button', { name: 'Done: Gone' }))
        .expectExact(TaskPage.ToggleTask.make({ id: 'gone' }))
        .resolve(TaskPage.ToggleTask, { _tag: 'NotFound' })
        .expect(Locator.attr('id', 'notice'))
        .toHaveText(/^That task was just deleted\.\s*Dismiss$/)
    }).pipe(Effect.scoped),
  )
})

describe('tasks: the page over HTTP', () => {
  const cookie = `${USER_COOKIE_NAME}=${cookieValue('ada')}`
  const services = TaskPage.commands.pipe(Layer.provideMerge(Tasks.layer))

  it('sends a signed-out visitor to sign in', async () => {
    const server = serve(TaskPage.page, {}, undefined, services)
    try {
      const response = await server.handler(new Request('http://localhost/'))
      assert.strictEqual(response.status, 303)
      assert.strictEqual(response.headers.get('location'), '/login?next=%2F')
    } finally {
      await server.dispose()
    }
  })

  it('adds a task typed into the form', async () => {
    const server = serve(TaskPage.page, {}, undefined, services)
    try {
      const page = await openPage(server.handler, '/', cookie)
      assert.include(page.html, 'Read the README')
      // What the user types and the submit, in one batch as the client posts
      // them: each names its element by the `data-eui-n` the page carries.
      const input = nodeOf(page.html, /id="task-title"/)
      const form = nodeOf(page.html, /id="new-task"/)
      const posted = await postBatch(server.handler, page, 1, [
        { n: input, e: 'input', p: payloads.input('Water the plants') },
        { n: form, e: 'submit', p: payloads.submit() },
      ])
      assert.strictEqual(posted.status, 204)
      const stream = await readUntil(await openStream(server.handler, page), 'Water the plants')
      assert.include(stream, 'Water the plants')
    } finally {
      await server.dispose()
    }
  })
})
