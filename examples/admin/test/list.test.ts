import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator, Story } from 'effect/ui/testing'

import { ReplaceUrl } from '@hyper-effect/core'

import type { Product, Query } from '@/app/catalog/domain'
import { defaultQuery } from '@/app/catalog/domain'
import { LoadPage } from '@/app/products/commands'
import * as List from '@/app/products/list'

/* The list page's update and view with Effect UI's Story and HtmlScene:
   a page is an ordinary Effect UI component. */

const product = (index: number, overrides: Partial<Product> = {}): Product => ({
  id: `P${index}`,
  sku: `TLS-${1000 + index}`,
  name: `Hammer ${index}`,
  category: 'Tools',
  price: 1000 + index,
  stock: index,
  status: 'active',
  description: '',
  image: null,
  updatedAt: 0,
  updatedBy: 'seed',
  revision: 1,
  ...overrides,
})

const editor = { name: 'ada', role: 'editor' } as const
const viewer = { name: 'grace', role: 'viewer' } as const

type Props = Component.Props<typeof List.ProductList>
type Message = Component.Message<typeof List.ProductList>

const page = { items: [product(1), product(2)], total: 45 }
const props = (query: Query = defaultQuery, overrides: Partial<Props> = {}): Props => ({
  user: editor,
  query,
  page,
  ...overrides,
})

// The page's Messages are not exported; these are their plain values.
const Message = {
  ChangedSearch: (search: string): Message => ({ _tag: 'ChangedSearch', search }),
  ClickedSort: (column: Query['sort']): Message => ({ _tag: 'ClickedSort', column }),
  GotPage: (query: Query, page: Props['page']): Message => ({ _tag: 'GotPage', query, page }),
}

const pager = Locator.inside(Locator.attr('id', 'pager'), Locator.attr('aria-live', 'polite'))
const newProduct = HtmlLocator.role('link', { name: 'New product' })

describe('product list: update (Story)', () => {
  it.effect('searching starts at page 1, loads, and mirrors the query into the URL', () =>
    Effect.gen(function* () {
      const searched = { ...defaultQuery, search: 'hammer' }
      const s = yield* Story.make(List.ProductList, props({ ...defaultQuery, page: 3 }))
      s.send(Message.ChangedSearch('hammer'))
      assert.deepStrictEqual(s.model.query, searched)
      assert.isTrue(s.model.isLoading)
      s.expectExact(LoadPage.make({ query: searched }), ReplaceUrl.make({ url: '/products?q=hammer' }))
        .resolve(ReplaceUrl, Component.noop)
        .resolve(LoadPage, { query: searched, page: { items: [product(9)], total: 1 } })
      assert.isFalse(s.model.isLoading)
      assert.deepStrictEqual(
        s.model.page.items.map(item => item.id),
        ['P9'],
      )
    }).pipe(Effect.scoped),
  )

  it.effect('ignores a page that answers an older query', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(List.ProductList, props({ ...defaultQuery, search: 'new' }))
      s.given(model => ({ ...model, isLoading: true })).send(
        Message.GotPage({ ...defaultQuery, search: 'old' }, { items: [], total: 0 }),
      )
      assert.strictEqual(s.model.page.total, 45)
      assert.isTrue(s.model.isLoading)
    }).pipe(Effect.scoped),
  )

  it.effect('sorting the same column flips the direction', () =>
    Effect.gen(function* () {
      const sorted = { ...defaultQuery, sort: 'price', descending: true } as const
      const s = yield* Story.make(List.ProductList, props({ ...defaultQuery, sort: 'price', descending: false }))
      s.send(Message.ClickedSort('price'))
      assert.isTrue(s.model.query.descending)
      s.expectHas(LoadPage.make({ query: sorted }))
        .resolve(ReplaceUrl, Component.noop)
        .resolve(LoadPage, { query: sorted, page })
    }).pipe(Effect.scoped),
  )
})

describe('product list: view (HtmlScene)', () => {
  it.effect('renders rows, pages and the create link for editors', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(List.ProductList, props())
      s.expect(Locator.attr('id', 'product-P1'))
        .toHaveText(/Hammer 1/)
        .expect(pager)
        .toHaveText('1–20 of 45 products')
        .expect(newProduct)
        .toExist()
    }).pipe(Effect.scoped),
  )

  it.effect('hides the create link from viewers', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(List.ProductList, props(defaultQuery, { user: viewer }))
      s.expect(newProduct).toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect('pages with the pagination buttons', () =>
    Effect.gen(function* () {
      const second = { ...defaultQuery, page: 2 }
      const s = yield* HtmlScene.make(List.ProductList, props())
      s.click(HtmlLocator.role('button', { name: 'Go to page 2' }))
        .expectHas(LoadPage)
        .expectHas(ReplaceUrl)
        .resolve(ReplaceUrl, Component.noop)
        .resolve(LoadPage, { query: second, page: { items: [product(21)], total: 45 } })
        .expect(Locator.attr('id', 'product-P21'))
        .toExist()
        .expect(pager)
        .toHaveText('21–40 of 45 products')
    }).pipe(Effect.scoped),
  )
})
