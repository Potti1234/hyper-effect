import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator, Story } from 'effect/ui/testing'

import { type Draft, type Product, draftOf } from '@/app/catalog/domain'
import { LoadCurrent, SaveProduct, StoreImage } from '@/app/products/commands'
import * as Edit from '@/app/products/edit'

/* The edit page's update and view with Effect UI's Story and HtmlScene. */

const product: Product = {
  id: 'P0007',
  sku: 'TLS-1007',
  name: 'Steel hammer',
  category: 'Tools',
  price: 1250,
  stock: 3,
  status: 'active',
  description: '',
  image: null,
  updatedAt: 0,
  updatedBy: 'seed',
  revision: 4,
}

const editor = { name: 'ada', role: 'editor' } as const
const viewer = { name: 'grace', role: 'viewer' } as const

type Message = Component.Message<typeof Edit.ProductEdit>

// The page's Messages are not exported; these are their plain values.
const Message = {
  ChangedField: (field: keyof Draft, value: string): Message => ({ _tag: 'ChangedField', field, value }),
  ChoseImage: (files: ReadonlyArray<File>): Message => ({ _tag: 'ChoseImage', files }),
  ClickedSave: (): Message => ({ _tag: 'ClickedSave' }),
  ClickedTakeTheirs: (): Message => ({ _tag: 'ClickedTakeTheirs' }),
  ClickedConfirmDelete: (): Message => ({ _tag: 'ClickedConfirmDelete' }),
  ChangedCatalog: (): Message => ({ _tag: 'ChangedCatalog' }),
}

const png = (size = 8) => new File([new Uint8Array(size)], 'photo.png', { type: 'image/png' })
const image = { id: 'img-1', name: 'photo.png', type: 'image/png', size: 8 }
const imageFile = Locator.attr('id', 'image-file')

describe('product editor: update (Story)', () => {
  it.effect('lets viewers change nothing, whatever the page sends', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Edit.ProductEdit, { user: viewer, product })
      s.send(Message.ChangedField('name', 'Hacked'))
        .send(Message.ClickedSave())
        .send(Message.ChoseImage([png()]))
        .send(Message.ClickedConfirmDelete())
        .expectNone()
      assert.strictEqual(s.model.draft.name, 'Steel hammer')
    }).pipe(Effect.scoped),
  )

  it.effect('shows Schema errors next to the fields instead of saving', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Edit.ProductEdit, { user: editor, product })
      s.given(model => ({ ...model, draft: { ...draftOf(product), name: ' ', price: '12,50', sku: 'tls-7' } }))
        .send(Message.ClickedSave())
        .expectNone()
      assert.deepStrictEqual(Object.keys(s.model.errors).sort(), ['name', 'price', 'sku'])
      assert.strictEqual(s.model.errors['price'], 'A price like 12.50.')
    }).pipe(Effect.scoped),
  )

  it.effect('saves from the revision it started at, and turns a conflict into a choice', () =>
    Effect.gen(function* () {
      const theirs = { ...product, name: 'Their hammer', revision: 5, updatedBy: 'other' }
      const draft = { ...draftOf(product), name: 'My hammer' }
      const s = yield* Story.make(Edit.ProductEdit, { user: editor, product })
      s.given(model => ({ ...model, draft })).send(Message.ClickedSave())
      assert.strictEqual(s.model.saveState._tag, 'Saving')
      s.expectExact(SaveProduct.make({ id: product.id, revision: 4, draft, image: null, by: 'ada' })).resolve(
        SaveProduct,
        { _tag: 'Conflict', current: theirs },
      )
      assert.strictEqual(s.model.conflict?.revision, 5)
      assert.strictEqual(s.model.draft.name, 'My hammer')
      s.send(Message.ClickedTakeTheirs())
      assert.isNull(s.model.conflict)
      assert.strictEqual(s.model.draft.name, 'Their hammer')
      assert.strictEqual(s.model.product?.revision, 5)
    }).pipe(Effect.scoped),
  )

  it.effect('uploads a chosen image and keeps only the reference', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Edit.ProductEdit, { user: editor, product })
      s.send(Message.ChoseImage([png()]))
      assert.strictEqual(s.model.imageState._tag, 'Uploading')
      s.expectHas(StoreImage).resolve(StoreImage, { _tag: 'Stored', image })
      assert.deepStrictEqual(s.model.image, image)
      assert.strictEqual(s.model.imageState._tag, 'Idle')
    }).pipe(Effect.scoped),
  )

  it.effect('refuses images over 2 MB before uploading them anywhere', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Edit.ProductEdit, { user: editor, product })
      s.send(Message.ChoseImage([png(3 * 1024 * 1024)])).expectNone()
      assert.strictEqual(s.model.imageState._tag, 'Failed')
    }).pipe(Effect.scoped),
  )

  it.effect('notices when someone else saved meanwhile', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(Edit.ProductEdit, { user: editor, product })
      s.send(Message.ChangedCatalog())
        .expectExact(LoadCurrent.make({ id: product.id }))
        .resolve(LoadCurrent, { ...product, revision: 5 })
      assert.strictEqual(s.model.conflict?.revision, 5)
    }).pipe(Effect.scoped),
  )
})

describe('product editor: view (HtmlScene)', () => {
  it.effect('uploads from the file input and shows the image', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Edit.ProductEdit, { user: editor, product })
      s.change(imageFile, { files: [png()] })
        .resolve(StoreImage, { _tag: 'Stored', image })
        .expect(Locator.attr('alt', 'photo.png'))
        .toHaveAttribute('src', '/images/img-1')
    }).pipe(Effect.scoped),
  )

  it.effect('is read-only for viewers', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Edit.ProductEdit, { user: viewer, product })
      s.expect(HtmlLocator.role('button', { name: 'Save changes' }))
        .toBeAbsent()
        .expect(imageFile)
        .toBeAbsent()
        // Foldkit set readOnly as a DOM property; Effect UI renders the attribute.
        .expect(HtmlLocator.label('Name'))
        .toHaveAttribute('readonly')
    }).pipe(Effect.scoped),
  )
})
