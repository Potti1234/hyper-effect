import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { Component } from 'effect/ui'
import { HtmlCommand } from 'effect/ui/html'
import { Story } from 'effect/ui/testing'

import { LoadUrl, ReplaceUrl } from '@hyper-effect/core'
import { nodeOf, openPage, openStream, payloads, postBatch, readUntil, serve } from '@hyper-effect/core/testing'

import { USER_COOKIE_NAME, cookieValue } from '@/app/auth'
import * as Commands from '@/app/commands'
import { type Issue, emptyQuery, queryFromUrl, searchForQuery } from '@/app/domain'
import * as Issues from '@/app/issues/page'
import { SEED_MEMBERS, seed } from '@/app/seed'
import * as Store from '@/app/store'

/* The issue list: update driven by messages (Effect UI's Story, Commands
   resolved by hand), then the page over HTTP as a browser drives it. */

const NOW = Date.UTC(2026, 9, 27, 12)
const seeded = seed(NOW)
const ada = SEED_MEMBERS[0]!
const issue = (identifier: string): Issue => seeded.issues.find(candidate => candidate.identifier === identifier)!

const props: Issues.Props = {
  me: ada,
  scope: { _tag: 'Team', team: 'ENG' },
  query: emptyQuery,
  members: SEED_MEMBERS,
  issues: seeded.issues,
  isCreating: false,
  url: '/team/ENG',
}

const { Message } = Issues
const found = { found: true }
const done = { _tag: 'Done' } as const

describe('issues: update (Story)', () => {
  it.effect('validates and creates an issue, then confirms it', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Issues.IssueList, props)
      s.send(Message.ClickedCreate({ status: 'in_progress' })).resolve(HtmlCommand.Focus, found)
      assert.strictEqual(s.model.draft?.status, 'in_progress')
      assert.strictEqual(s.model.draft?.team, 'ENG')
      s.send(Message.ChangedDraftTitle({ title: '   ' })).send(Message.SubmittedDraft()).resolve(HtmlCommand.Focus, found)
      assert.strictEqual(s.model.draft?.errors['title'], 'Give the issue a title.')
      s.send(Message.ChangedDraftTitle({ title: '  Login loops on Safari ' }))
        .send(Message.SubmittedDraft())
        .expectExact(
          Commands.CreateIssue.make({
            input: { team: 'ENG', title: 'Login loops on Safari', description: '', status: 'in_progress', priority: 0, assigneeId: null, labelIds: [] },
            actorId: 'ada',
          }),
        )
      assert.isTrue(s.model.draft?.isSaving)
      s.resolve(Commands.CreateIssue, { _tag: 'Created', id: 'iss_new', identifier: 'ENG-27' })
      assert.isNull(s.model.draft)
      assert.strictEqual(s.model.selectedId, 'iss_new')
      assert.strictEqual(s.model.toast?.text, 'Created ENG-27')
      s.expectExact(Commands.Expire.make({ seq: 1 })).resolve(Commands.Expire, 1)
      assert.isNull(s.model.toast)
    }).pipe(Effect.scoped),
  )

  it.effect('ignores a second submit while saving (double clicks)', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Issues.IssueList, props)
      s.given(model => ({
        ...model,
        draft: { team: 'ENG', title: 'A', description: '', status: 'todo', priority: 0, assigneeId: null, labelIds: [], errors: {}, isSaving: true },
      }))
        .send(Message.SubmittedDraft())
        .expectNone()
    }).pipe(Effect.scoped),
  )

  it.effect('changes a status through the picker, from the keyboard', () =>
    Effect.gen(function* () {
      const target = issue('ENG-1') // In Progress
      const s = yield* Story.make(Issues.IssueList, props)
      s.given(model => ({ ...model, selectedId: target.id }))
        .send(Message.PressedShortcut({ shortcut: 'status' }))
        .resolve(HtmlCommand.Focus, found)
      assert.strictEqual(s.model.picker?.field, 'status')
      // It starts on the current value, as Linear does: In Progress is the third status.
      assert.strictEqual(s.model.picker?.active, 2)
      s.send(Message.PressedPickerKey({ key: 'ArrowDown' }))
        .resolve(HtmlCommand.ScrollIntoView, found)
        .send(Message.PressedPickerKey({ key: 'Enter' }))
        .expectExact(Commands.UpdateIssues.make({ changes: [{ id: target.id, patch: { status: 'in_review' } }], actorId: 'ada' }))
        .resolve(Commands.UpdateIssues, done)
      assert.isNull(s.model.picker)
    }).pipe(Effect.scoped),
  )

  it.effect('filters the picker by what is typed and picks with a number key', () =>
    Effect.gen(function* () {
      const target = issue('ENG-2')
      const s = yield* Story.make(Issues.IssueList, props)
      s.send(Message.ClickedOpenPicker({ field: 'priority', target: 'issues', issueId: target.id, anchor: '--a' }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.PressedPickerKey({ key: '4' }))
        .expectExact(Commands.UpdateIssues.make({ changes: [{ id: target.id, patch: { priority: 4 } }], actorId: 'ada' }))
        .resolve(Commands.UpdateIssues, done)
        .send(Message.ClickedOpenPicker({ field: 'assignee', target: 'issues', issueId: target.id, anchor: null }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.ChangedPickerQuery({ query: 'grace' }))
        .send(Message.PressedPickerKey({ key: 'Enter' }))
        .expectExact(Commands.UpdateIssues.make({ changes: [{ id: target.id, patch: { assigneeId: 'grace' } }], actorId: 'ada' }))
        .resolve(Commands.UpdateIssues, done)
    }).pipe(Effect.scoped),
  )

  it.effect('keeps the label picker open and toggles labels', () =>
    Effect.gen(function* () {
      const target = issue('ENG-1') // has `bug`
      const s = yield* Story.make(Issues.IssueList, props)
      s.send(Message.ClickedOpenPicker({ field: 'labels', target: 'issues', issueId: target.id, anchor: null }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.ClickedPickerItem({ value: 'bug' }))
        .expectExact(Commands.UpdateIssues.make({ changes: [{ id: target.id, patch: { labelIds: [] } }], actorId: 'ada' }))
        .resolve(Commands.UpdateIssues, done)
      assert.strictEqual(s.model.picker?.field, 'labels')
    }).pipe(Effect.scoped),
  )

  it.effect('refuses what the browser makes up', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Issues.IssueList, props)
      // An issue that does not exist.
      s.send(Message.ClickedOpenPicker({ field: 'status', target: 'issues', issueId: 'nope', anchor: null })).expectNone()
      assert.isTrue(s.model.picker === null)
      // A value the open picker does not offer.
      s.send(Message.ClickedOpenPicker({ field: 'assignee', target: 'issues', issueId: issue('ENG-3').id, anchor: null }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.ClickedPickerItem({ value: 'mallory' }))
      assert.strictEqual(s.model.picker?.field, 'assignee')
      // A picker item with no picker open.
      s.send(Message.ClickedClosePicker()).send(Message.ClickedPickerItem({ value: 'done' })).expectNone()
    }).pipe(Effect.scoped),
  )

  it.effect('mirrors filters into the address bar', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Issues.IssueList, props)
      s.send(Message.ClickedOpenPicker({ field: 'filter', target: 'filter', issueId: null, anchor: '--anchor-filter' }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.ClickedPickerItem({ value: 'status:todo' }))
        .expectExact(ReplaceUrl.make({ url: '/team/ENG?status=todo' }))
        .resolve(ReplaceUrl, Component.noop)
        .send(Message.ClickedPickerItem({ value: 'label:bug' }))
        .expectExact(ReplaceUrl.make({ url: '/team/ENG?status=todo&label=bug' }))
        .resolve(ReplaceUrl, Component.noop)
      assert.deepStrictEqual(s.model.query.status, ['todo'])
      assert.deepStrictEqual(s.model.query.label, ['bug'])
      assert.isTrue(Issues.visibleIssues(s.model).every(item => item.status === 'todo' && item.labelIds.includes('bug')))
      s.send(Message.ClickedClearFilters())
        .expectExact(ReplaceUrl.make({ url: '/team/ENG' }))
        .resolve(ReplaceUrl, Component.noop)
    }).pipe(Effect.scoped),
  )

  it.effect('walks the list with j/k in screen order and opens with Enter', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Issues.IssueList, props)
      const order = Issues.navigationOrder(s.model)
      const press = (shortcut: 'down' | 'up' | 'open') => Message.PressedShortcut({ shortcut })
      s.send(press('down'))
        .resolve(HtmlCommand.ScrollIntoView, found)
        .send(press('down'))
        .resolve(HtmlCommand.ScrollIntoView, found)
      assert.strictEqual(s.model.selectedId, order[1]!.id)
      s.send(press('up'))
        .resolve(HtmlCommand.ScrollIntoView, found)
        .send(press('open'))
        .expectExact(LoadUrl.make({ url: `/issue/${order[0]!.identifier}` }))
        .resolve(LoadUrl, Component.noop)
      // Started work comes first, as in Linear.
      assert.strictEqual(order[0]!.status, 'in_review')
    }).pipe(Effect.scoped),
  )

  it.effect('takes the row the page already moved the selection to', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Issues.IssueList, props)
      const order = Issues.navigationOrder(s.model)
      // The list's Mount moved data-selected; no ScrollIntoView, the page scrolled.
      s.send(Message.MovedSelection({ elementId: `row-${order[2]!.identifier}` })).expectNone()
      assert.strictEqual(s.model.selectedId, order[2]!.id)
      s.send(Message.MovedSelection({ elementId: 'row-GONE-1' }))
      assert.strictEqual(s.model.selectedId, order[2]!.id)
    }).pipe(Effect.scoped),
  )

  it.effect('moves to another scope within the session', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Issues.IssueList, props)
      s.given(model => ({ ...model, selectedId: model.issues[0]!.id })).send(
        Message.ChangedUrl({ scope: { _tag: 'Mine' }, query: queryFromUrl(new URL('http://localhost/my-issues?q=crash')) }),
      )
      assert.deepStrictEqual(s.model.scope, { _tag: 'Mine' })
      assert.strictEqual(s.model.query.search, 'crash')
      assert.isNull(s.model.selectedId)
    }).pipe(Effect.scoped),
  )

  it.effect('runs palette commands', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Issues.IssueList, props)
      s.send(Message.PressedShortcut({ shortcut: 'palette' }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.ChangedPickerQuery({ query: 'board' }))
        .send(Message.PressedPickerKey({ key: 'Enter' }))
        .expectExact(ReplaceUrl.make({ url: '/team/ENG?view=board' }))
        .resolve(ReplaceUrl, Component.noop)
      assert.strictEqual(s.model.query.layout, 'board')
      assert.isNull(s.model.picker)
    }).pipe(Effect.scoped),
  )
})

describe('domain: the query in the URL', () => {
  it('round-trips and ignores what it does not know', () => {
    const query = queryFromUrl(new URL('http://x/team/ENG?status=todo,in_progress,bogus&priority=1,9&label=bug,nope&q=crash&view=board'))
    assert.deepStrictEqual(query.status, ['todo', 'in_progress'])
    assert.deepStrictEqual(query.priority, [1])
    assert.deepStrictEqual(query.label, ['bug'])
    assert.strictEqual(searchForQuery(query), '?q=crash&status=todo,in_progress&priority=1&label=bug&view=board')
  })
})

describe('issues: the page over HTTP', () => {
  const cookie = `${USER_COOKIE_NAME}=${cookieValue('Ada')}`
  const services = Commands.layer.pipe(Layer.provideMerge(Store.layer))
  const served = () => serve(Issues.page, { path: '/team/:team', paths: Issues.paths }, undefined, services)

  it('sends a signed-out visitor to sign in, and answers 404 for an unknown team', async () => {
    const server = served()
    try {
      const response = await server.handler(new Request('http://localhost/team/ENG'))
      assert.strictEqual(response.status, 303)
      assert.strictEqual(response.headers.get('location'), '/login?next=%2Fteam%2FENG')
      const unknown = await server.handler(new Request('http://localhost/team/XYZ', { headers: { cookie } }))
      assert.strictEqual(unknown.status, 404)
    } finally {
      await server.dispose()
    }
  })

  it('renders the grouped list, filtered from the URL', async () => {
    const server = served()
    try {
      const page = await openPage(server.handler, '/team/ENG', cookie)
      assert.include(page.html, 'id="group-in_review"')
      assert.include(page.html, 'Memory leak in the realtime gateway')
      assert.notInclude(page.html, 'Redesign the empty states') // a DES issue
      const filtered = await openPage(server.handler, '/team/ENG?status=done', cookie)
      assert.include(filtered.html, 'id="group-done"')
      assert.notInclude(filtered.html, 'id="group-todo"')
    } finally {
      await server.dispose()
    }
  })

  it('changes a status through clicks and streams the moved row', async () => {
    const server = served()
    try {
      const page = await openPage(server.handler, '/team/ENG', cookie)
      // The status button of ENG-1's row, then the picker's Done.
      const statusButton = nodeOf(page.html, /--anchor-status-ENG-1[;"]/)
      assert.strictEqual((await postBatch(server.handler, page, 1, [{ n: statusButton, e: 'click', p: payloads.click }])).status, 204)
      const opened = await readUntil(await openStream(server.handler, page), 'data-value="done"')
      const doneItem = nodeOf(opened, /data-value="done"/)
      assert.strictEqual((await postBatch(server.handler, page, 2, [{ n: doneItem, e: 'click', p: payloads.click }])).status, 204)
      await readUntil(await openStream(server.handler, page), 'Status: Done')
      // A second page shows the change in the store.
      const other = await openPage(server.handler, '/team/ENG', `${USER_COOKIE_NAME}=${cookieValue('Grace')}`)
      const doneGroup = other.html.slice(other.html.indexOf('id="group-done"'), other.html.indexOf('id="group-canceled"'))
      assert.include(doneGroup, 'id="row-ENG-1"')
    } finally {
      await server.dispose()
    }
  })

  it('creates an issue typed into the dialog', async () => {
    const server = served()
    try {
      const page = await openPage(server.handler, '/team/ENG?new=1', cookie)
      const posted = await postBatch(server.handler, page, 1, [
        { n: nodeOf(page.html, /id="draft-title"/), e: 'input', p: payloads.input('Webhooks drop events under load') },
        { n: nodeOf(page.html, /id="new-issue-dialog"/), e: 'submit', p: payloads.submit() },
      ])
      assert.strictEqual(posted.status, 204)
      const stream = await readUntil(await openStream(server.handler, page), 'Created ENG-27')
      assert.include(stream, 'Webhooks drop events under load')
    } finally {
      await server.dispose()
    }
  })

  it('ignores an event the element does not handle and keeps working', async () => {
    const server = served()
    try {
      const page = await openPage(server.handler, '/team/ENG', cookie)
      // A forged event: a `submit` on a button that only handles `click`,
      // then a real click on New issue. Only the click is applied.
      const create = nodeOf(page.html, /id="new-issue"/)
      await postBatch(server.handler, page, 1, [{ n: create, e: 'submit', p: payloads.submit() }])
      await postBatch(server.handler, page, 2, [{ n: create, e: 'click', p: payloads.click }])
      const stream = await readUntil(await openStream(server.handler, page), 'new-issue-dialog')
      assert.include(stream, 'new-issue-dialog')
    } finally {
      await server.dispose()
    }
  })
})
