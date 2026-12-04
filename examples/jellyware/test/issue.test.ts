import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Stream } from 'effect'
import { Component } from 'effect/ui'
import { HtmlCommand } from 'effect/ui/html'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator, Story } from 'effect/ui/testing'

import { LoadUrl } from '@hyper-effect/core'
import { nodeOf, openPage, openStream, payloads, postBatch, readUntil, serve } from '@hyper-effect/core/testing'
import { Contributions, type SlotCard } from '@hyper-effect/jellyware'

import { USER_COOKIE_NAME, cookieValue } from '@/app/auth'
import * as Commands from '@/app/commands'
import * as IssuePage from '@/app/issue/page'
import { SEED_MEMBERS, seed } from '@/app/seed'
import * as Store from '@/app/store'

/* The issue page: inline edits, properties, comments and what happens when
   someone else deletes the issue, and the cards extensions add. Effect UI's Story drives update with
   messages and resolves Commands by hand; a scene drives the view; the page
   over HTTP runs with the app's Commands and store. */

const NOW = Date.UTC(2026, 9, 27, 12)
const seeded = seed(NOW)
const ada = SEED_MEMBERS[0]!
const target = seeded.issues.find(issue => issue.identifier === 'ENG-13')!

const props: IssuePage.Props = {
  me: ada,
  extensionNav: [],
  extensionCards: [],
  identifier: target.identifier,
  issue: target,
  members: SEED_MEMBERS,
  comments: seeded.comments.filter(comment => comment.issueId === target.id),
  activity: seeded.activity.filter(entry => entry.issueId === target.id),
  counts: { my: 0, ENG: 0, DES: 0 },
}

const { Message } = IssuePage
const found = { found: true }

describe('issue: update (Story)', () => {
  it.effect('saves a title edit and keeps the draft until it is saved', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(IssuePage.IssuePage, props)
      s.send(Message.ChangedTitle({ title: '   ' })).send(Message.SubmittedTitle())
      assert.strictEqual(s.model.titleError, 'Give the issue a title.')
      s.send(Message.ChangedTitle({ title: ' Memory leak in the gateway ' }))
        .send(Message.SubmittedTitle())
        .expectExact(Commands.UpdateIssues.make({ changes: [{ id: target.id, patch: { title: 'Memory leak in the gateway' } }], actorId: 'ada' }))
      // Until the save is done the field keeps what was typed (no flash of the old title).
      assert.strictEqual(s.model.titleDraft, ' Memory leak in the gateway ')
      s.resolve(Commands.UpdateIssues, { _tag: 'Done' })
      assert.isNull(s.model.titleDraft)
    }).pipe(Effect.scoped),
  )

  it.effect('does not save an unchanged title (blur without edits)', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(IssuePage.IssuePage, props)
      s.send(Message.SubmittedTitle()).send(Message.ChangedTitle({ title: target.title })).send(Message.SubmittedTitle()).expectNone()
      assert.isNull(s.model.titleDraft)
    }).pipe(Effect.scoped),
  )

  it.effect('posts a comment, refusing an empty one', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(IssuePage.IssuePage, props)
      s.send(Message.SubmittedComment())
      assert.strictEqual(s.model.commentError, 'Write something first.')
      s.send(Message.ChangedComment({ text: 'Looks good to me.' }))
        .send(Message.SubmittedComment())
        .expectExact(Commands.PostComment.make({ issueId: target.id, body: 'Looks good to me.', authorId: 'ada' }))
        .resolve(Commands.PostComment, { _tag: 'Done' })
      assert.strictEqual(s.model.comment, '')
      assert.isFalse(s.model.isPosting)
    }).pipe(Effect.scoped),
  )

  it.effect('changes properties through the picker and refuses made-up values', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(IssuePage.IssuePage, props)
      s.send(Message.ClickedOpenPicker({ field: 'assignee', anchor: '--anchor-detail-assignee' }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.ClickedPickerItem({ value: 'mallory' }))
        .expectNone()
        .send(Message.ClickedPickerItem({ value: 'none' }))
        .expectExact(Commands.UpdateIssues.make({ changes: [{ id: target.id, patch: { assigneeId: null } }], actorId: 'ada' }))
      assert.isNull(s.model.picker)
      s.resolve(Commands.UpdateIssues, { _tag: 'Done' })
        // A field this page has no picker for.
        .send(Message.ClickedOpenPicker({ field: 'command', anchor: null }))
        .expectNone()
      assert.isNull(s.model.picker)
    }).pipe(Effect.scoped),
  )

  it.effect('shows that the issue was deleted by someone else', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(IssuePage.IssuePage, props)
      s.send(Message.ClickedOpenPicker({ field: 'status', anchor: null }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.GotIssue({ issue: null, members: SEED_MEMBERS, comments: [], activity: [], counts: { my: 0, ENG: 0, DES: 0 } }))
      assert.isNull(s.model.issue)
      assert.isNull(s.model.picker)
    }).pipe(Effect.scoped),
  )

  it.effect('goes back to the list with Escape, closing the picker first', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(IssuePage.IssuePage, props)
      s.send(Message.PressedShortcut({ shortcut: 'status' }))
        .resolve(HtmlCommand.Focus, found)
        .send(Message.PressedShortcut({ shortcut: 'escape' }))
        .expectNone()
      assert.isNull(s.model.picker)
      s.send(Message.PressedShortcut({ shortcut: 'escape' }))
        .expectExact(LoadUrl.make({ url: '/team/ENG' }))
        .resolve(LoadUrl, Component.noop)
    }).pipe(Effect.scoped),
  )
})

describe('issue: the view (HtmlScene)', () => {
  it.effect('Mod+Enter in the comment box posts the comment', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(IssuePage.IssuePage, props)
      const box = HtmlLocator.label('Comment')
      s.type(box, 'Ship it.')
        .keydown(box, 'Enter', { ctrl: true })
        .expectExact(Commands.PostComment.make({ issueId: target.id, body: 'Ship it.', authorId: 'ada' }))
        .resolve(Commands.PostComment, { _tag: 'Done' })
        .expect(box)
        .toHaveValue('')
    }).pipe(Effect.scoped),
  )
})

describe('issue: the page over HTTP', () => {
  const cookie = `${USER_COOKIE_NAME}=${cookieValue('Ada')}`
  const services = Commands.layer.pipe(Layer.provideMerge(Layer.merge(Store.layer, Contributions.layer)))
  const served = () => serve(IssuePage.page, { path: '/issue/:identifier' }, undefined, services)

  it('answers 404 for an unknown issue', async () => {
    const server = served()
    try {
      const response = await server.handler(new Request('http://localhost/issue/ENG-999', { headers: { cookie } }))
      assert.strictEqual(response.status, 404)
    } finally {
      await server.dispose()
    }
  })

  it('renders the issue with its comments and activity', async () => {
    const server = served()
    try {
      const page = await openPage(server.handler, '/issue/eng-13', cookie)
      assert.include(page.html, 'Memory leak in the realtime gateway')
      assert.include(page.html, 'Confirmed on staging')
      assert.include(page.html, 'changed status from Todo to In Progress')
      assert.include(page.html, 'id="property-status"')
    } finally {
      await server.dispose()
    }
  })

  it('posts a comment typed into the box', async () => {
    const server = served()
    try {
      const page = await openPage(server.handler, '/issue/ENG-13', cookie)
      const posted = await postBatch(server.handler, page, 1, [
        { n: nodeOf(page.html, /id="comment-input"/), e: 'input', p: payloads.input('Deployed the fix to staging.') },
        { n: nodeOf(page.html, /id="comment-form"/), e: 'submit', p: payloads.submit() },
      ])
      assert.strictEqual(posted.status, 204)
      const stream = await readUntil(await openStream(server.handler, page), 'Deployed the fix to staging.')
      assert.include(stream, 'Deployed the fix to staging.')
    } finally {
      await server.dispose()
    }
  })
})

describe('issue: cards from extensions', () => {
  const card: SlotCard = {
    id: 'related',
    content: {
      title: 'Related',
      items: [
        { label: 'Crash on save', detail: 'ENG-2', href: '/issue/ENG-2' },
        { label: 'Elsewhere', detail: null, href: 'https://example.com' },
      ],
      actions: [{ label: 'Mark urgent', command: 'related.mark-urgent', args: { issueId: target.id } }],
      note: null,
    },
  }

  it.effect('runs only an action the page shows, and shows its answer', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(IssuePage.IssuePage, { ...props, extensionCards: [card] })
      s.send(Message.ClickedCardAction({ cardId: 'related', index: 3 }))
        .send(Message.ClickedCardAction({ cardId: 'forged', index: 0 }))
        .expectNone()
        .send(Message.ClickedCardAction({ cardId: 'related', index: 0 }))
        .expectExact(Commands.RunExtensionCommand.make({ command: 'related.mark-urgent', args: { issueId: target.id }, memberId: 'ada' }))
        .resolve(Commands.RunExtensionCommand, 'Marked ENG-13 urgent.')
      assert.strictEqual(s.model.notice, 'Marked ENG-13 urgent.')
      s.expectExact(Commands.Expire.make({ seq: 1 })).resolve(Commands.Expire, 1)
      assert.isNull(s.model.notice)
    }).pipe(Effect.scoped),
  )

  it.effect('a click on a card button runs its action (HtmlScene)', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(IssuePage.IssuePage, { ...props, extensionCards: [card] })
      s.click(HtmlLocator.role('button', { name: 'Mark urgent' }))
        .expectExact(Commands.RunExtensionCommand.make({ command: 'related.mark-urgent', args: { issueId: target.id }, memberId: 'ada' }))
        .resolve(Commands.RunExtensionCommand, 'Marked ENG-13 urgent.')
        .expect(Locator.text('Marked ENG-13 urgent.'))
        .toExist()
        .resolve(Commands.Expire, 1)
        .expect(Locator.text('Marked ENG-13 urgent.'))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it('renders the cards an extension adds to the slot, and links only to app paths', async () => {
    const withCard = Layer.effectDiscard(
      Contributions.use(contributions =>
        contributions.slot({ slot: 'issue.sidebar', id: 'related', content: () => Stream.succeed(card.content) }),
      ),
    ).pipe(Layer.provideMerge(Contributions.layer))
    const services = Commands.layer.pipe(Layer.provideMerge(Layer.merge(Store.layer, withCard)))
    const server = serve(IssuePage.page, { path: '/issue/:identifier' }, undefined, services)
    try {
      const page = await openPage(server.handler, '/issue/ENG-13', `${USER_COOKIE_NAME}=${cookieValue('Ada')}`)
      assert.include(page.html, 'id="card-related"')
      assert.include(page.html, 'href="/issue/ENG-2"')
      assert.notInclude(page.html, 'href="https://example.com"')
      assert.include(page.html, 'id="card-related-action-0"')
    } finally {
      await server.dispose()
    }
  })
})
