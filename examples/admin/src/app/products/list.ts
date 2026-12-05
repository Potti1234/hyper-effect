import { Effect, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { ReplaceUrl } from '@hyper-effect/core'
import { Empty } from '@/crease/ui/empty'
import { Input } from '@/crease/ui/input'
import { NativeSelect } from '@/crease/ui/native-select'
import { Pagination } from '@/crease/ui/pagination'
import { Table } from '@/crease/ui/table'

import { User, canEdit, requireUser } from '../auth'
import {
  Categories,
  PAGE_SIZE,
  Page,
  type Product,
  Query,
  SortColumn,
  Statuses,
  formatPrice,
  queryFromUrl,
  statusLabel,
  urlForQuery,
} from '../catalog/domain'
import { Catalog } from '../catalog/store'
import { formatDate, header, linkButton, statusBadge } from '../layout'
import { LoadPage } from './commands'

/* The product list: search, filters, sorting and pagination, all in-page.
   The query lives in the Model and is mirrored into the address bar
   (`ReplaceUrl`), so a list can be shared and reloaded; the page's props
   read it back from the URL. Changes other admins make show up live. */

// MODEL

const Model = S.Struct({
  /** The query the user asked for: the toolbar shows it. */
  query: Query,
  /** The page on screen, and the query it answers: the table, sort arrows
   *  and pager show these, so they never disagree while a page loads. */
  page: Page,
  shownQuery: Query,
  isLoading: S.Boolean,
})
type Model = typeof Model.Type

const Props = S.Struct({ user: User, query: Query, page: Page })

// MESSAGE

const Message = UiSchema.TaggedEnum({
  ChangedSearch: { search: S.String },
  ChangedCategory: { category: S.String },
  ChangedStatus: { status: S.String },
  ClickedSort: { column: SortColumn },
  ClickedPage: { page: S.Number },
  GotPage: { query: Query, page: Page },
  ChangedCatalog: {},
})

// SUBSCRIPTION

const catalogChanges = Subscription.make(
  'catalog',
  Stream.unwrap(
    Effect.gen(function* () {
      const catalog = yield* Catalog
      // The first value is the current state, which the page has.
      return catalog.changes.pipe(Stream.drop(1), Stream.map(() => Message.ChangedCatalog()))
    }),
  ),
)

// COMPONENT

const sameQuery = (a: Query, b: Query): boolean =>
  a.search === b.search &&
  a.category === b.category &&
  a.status === b.status &&
  a.sort === b.sort &&
  a.descending === b.descending &&
  a.page === b.page

const loadPage = (query: Query) =>
  LoadPage.make({ query }).pipe(Command.map(({ query, page }) => Message.GotPage({ query, page })))

/** Loads the page a query asks for and puts the query in the address bar. */
const forQuery = (query: Query) => [loadPage(query), ReplaceUrl.make({ url: urlForQuery(query) })] as const

const COLUMNS:ReadonlyArray<Readonly<{ column: SortColumn | null; label: string; className?: string }>> = [
  { column: 'name', label: 'Name' },
  { column: 'sku', label: 'SKU' },
  { column: null, label: 'Category' },
  { column: 'price', label: 'Price', className: 'text-right' },
  { column: 'stock', label: 'Stock', className: 'text-right' },
  { column: null, label: 'Status' },
  { column: 'updatedAt', label: 'Updated' },
]

export const ProductList = Html.component({
  name: 'ProductList',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({ query: $.props.query, page: $.props.page, shownQuery: $.props.query, isLoading: false }),
  update: {
    ChangedSearch: ($, { search }) => {
      const query = { ...$.model.query, search, page: 1 }
      return $.evolve({ query, isLoading: true }).run(...forQuery(query))
    },
    ChangedCategory: ($, { category }) => {
      const query = { ...$.model.query, category, page: 1 }
      return $.evolve({ query, isLoading: true }).run(...forQuery(query))
    },
    ChangedStatus: ($, { status }) => {
      const query = { ...$.model.query, status, page: 1 }
      return $.evolve({ query, isLoading: true }).run(...forQuery(query))
    },
    ClickedSort: ($, { column }) => {
      const query = {
        ...$.model.query,
        sort: column,
        // The same column flips; a new one starts ascending, except dates.
        descending: column === $.model.query.sort ? !$.model.query.descending : column === 'updatedAt',
        page: 1,
      }
      return $.evolve({ query, isLoading: true }).run(...forQuery(query))
    },
    ClickedPage: ($, { page }) => {
      const query = { ...$.model.query, page }
      return $.evolve({ query, isLoading: true }).run(...forQuery(query))
    },
    // Only the answer to the current query counts; older ones arrive late.
    GotPage: ($, { query, page }) =>
      sameQuery(query, $.model.query) ? $.evolve({ page, shownQuery: query, isLoading: false }) : $.model,
    ChangedCatalog: $ => $.run(loadPage($.model.query)),
  },
  subscriptions: () => [catalogChanges],
  head: $ => [
    Head.title($.model.query.page > 1 ? `Products, page ${$.model.query.page} · Catalog` : 'Products · Catalog'),
  ],
  view: (h, model) => {
    const user = h.props.user
    const toolbar = h.div
      .attr('id', 'toolbar')
      .class('flex flex-wrap items-end gap-3')
      .children(
        h.div.class('min-w-56 flex-1').children(
          Input(h, {
            id: 'search',
            label: 'Search',
            element: h.input.attr('placeholder', 'Name or SKU'),
            props: { value: model.query.search },
            onUpdate: ({ value }) => Message.ChangedSearch({ search: value }),
          }),
        ),
        NativeSelect(h, {
          id: 'category',
          label: 'Category',
          value: model.query.category,
          onChange: category => Message.ChangedCategory({ category }),
          options: [{ value: '', label: 'All categories' }, ...Categories.map(value => ({ value, label: value }))],
        }),
        NativeSelect(h, {
          id: 'status',
          label: 'Status',
          value: model.query.status,
          onChange: status => Message.ChangedStatus({ status }),
          options: [{ value: '', label: 'Any status' }, ...Statuses.map(value => ({ value, label: statusLabel[value] }))],
        }),
        canEdit(user) ? linkButton(h, { href: '/products/new', label: 'New product' }) : undefined,
      )

    const productRow = (product: Product) =>
      h.tr
        .key(product.id)
        .attrs({ id: `product-${product.id}`, 'data-slot': 'table-row' })
        .class('border-b transition-colors hover:bg-muted/50')
        .children(
          h.td.class('p-2 align-middle whitespace-nowrap').children(
            h.a.attr('href', `/products/${product.id}`).class('font-medium hover:underline').children(product.name),
          ),
          h.td.class('p-2 align-middle whitespace-nowrap font-mono text-xs').children(product.sku),
          h.td.class('p-2 align-middle whitespace-nowrap').children(product.category),
          h.td.class('p-2 align-middle whitespace-nowrap text-right tabular-nums').children(formatPrice(product.price)),
          h.td
            .class('p-2 align-middle whitespace-nowrap text-right tabular-nums', product.stock === 0 && 'text-destructive')
            .children(String(product.stock)),
          h.td.class('p-2 align-middle whitespace-nowrap').children(statusBadge(h, product.status)),
          h.td
            .class('p-2 align-middle whitespace-nowrap text-xs text-muted-foreground')
            .children(`${formatDate(product.updatedAt)} · ${product.updatedBy}`),
        )

    const results = h.div
      .attr('id', 'results')
      .class(model.isLoading && 'opacity-60')
      .children(
        model.page.items.length === 0
          ? Empty(h, { title: 'No products', description: 'Nothing matches these filters.' })
          : Table(h, {
              children: table => [
                table.header({
                  children: [
                    table.row({
                      children: COLUMNS.map(column => {
                        const sorted = column.column !== null && column.column === model.shownQuery.sort
                        const sortColumn = column.column
                        return table
                          .head({
                            ...(column.className === undefined ? {} : { className: column.className }),
                            children: [
                              sortColumn === null
                                ? column.label
                                : h.button
                                    .attrs({ type: 'button', 'aria-label': `Sort by ${column.label.toLowerCase()}` })
                                    .class('inline-flex items-center gap-1 hover:underline')
                                    .on('click', Message.ClickedSort({ column: sortColumn }))
                                    .children(column.label + (sorted ? (model.shownQuery.descending ? ' ↓' : ' ↑') : '')),
                            ],
                          })
                          .key(column.label)
                      }),
                    }),
                  ],
                }),
                table.body({ children: model.page.items.map(productRow) }),
              ],
            }),
      )

    const { total } = model.page
    const first = total === 0 ? 0 : (model.shownQuery.page - 1) * PAGE_SIZE + 1
    const last = Math.min(total, model.shownQuery.page * PAGE_SIZE)
    const pager = h.div
      .attr('id', 'pager')
      .class('flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground')
      .children(
        h.span.attr('aria-live', 'polite').children(`${first}–${last} of ${total} products`),
        total > PAGE_SIZE
          ? Pagination(h, {
              page: model.shownQuery.page,
              totalPages: Math.ceil(total / PAGE_SIZE),
              pageLabel: page => `Go to page ${page}`,
              className: 'w-auto',
              navigation: { kind: 'action', onNavigate: page => Message.ClickedPage({ page }) },
            })
          : undefined,
      )

    return h.div.class('flex min-h-screen flex-col bg-muted/30').children(
      header(h, user),
      h.main
        .class('mx-auto grid w-full max-w-6xl gap-4 p-4 sm:p-6')
        .children(
          h.h1.class('text-2xl font-semibold tracking-tight').children('Products'),
          toolbar,
          h.div.class('rounded-xl border bg-card p-2').children(results),
          pager,
        ),
    )
  },
})

// PAGE

export const page = Hyper.page({
  name: 'products',
  component: ProductList,
  props: request =>
    Effect.gen(function* () {
      const user = yield* requireUser(request)
      const query = queryFromUrl(request.url)
      const catalog = yield* Catalog
      const page = yield* catalog.page(query)
      return { user, query, page }
    }),
})
