import { Effect, Layer, Schema as S } from 'effect'
import { Command } from 'effect/ui'

import { Draft, ImageRef, Page, Product, Query, validateDraft } from '../catalog/domain'
import { Images } from '../catalog/images'
import { Catalog } from '../catalog/store'

/* The Commands of the product pages. Each returns its own result; the page
   that issues it maps the result into its Message (`Command.map`). */

/** The page of products a query asks for. */
export class LoadPage extends Command.Service<LoadPage>()('admin/LoadPage', {
  args: { query: Query },
  success: S.Struct({ query: Query, page: Page }),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const catalog = yield* Catalog
      return ({ query }) => catalog.page(query).pipe(Effect.map(page => ({ query, page })))
    }),
  )
}

/** The product as saved now, or null when it was deleted. */
export class LoadCurrent extends Command.Service<LoadCurrent>()('admin/LoadCurrent', {
  args: { id: S.String },
  success: S.NullOr(Product),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const catalog = yield* Catalog
      return ({ id }) => catalog.find(id).pipe(Effect.orElseSucceed(() => null))
    }),
  )
}

export const StoreImageResult = S.Union([
  S.TaggedStruct('Stored', { image: ImageRef }),
  S.TaggedStruct('Rejected', { reason: S.String }),
])

/** Stores an uploaded image, or says why not. */
export class StoreImage extends Command.Service<StoreImage>()('admin/StoreImage', {
  args: { file: S.instanceOf(File) },
  success: StoreImageResult,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const images = yield* Images
      return ({ file }) =>
        images.put(file).pipe(
          Effect.map(image => ({ _tag: 'Stored' as const, image })),
          Effect.catchTag('ImageRejected', ({ reason }) => Effect.succeed({ _tag: 'Rejected' as const, reason })),
        )
    }),
  )
}

export const SaveResult = S.Union([
  S.TaggedStruct('Saved', { product: Product, isNew: S.Boolean }),
  S.TaggedStruct('Failed', { field: S.String, reason: S.String }),
  S.TaggedStruct('Conflict', { current: Product }),
])

/** Creates or updates a product, refusing a save over someone else's. */
export class SaveProduct extends Command.Service<SaveProduct>()('admin/SaveProduct', {
  args: { id: S.NullOr(S.String), revision: S.Number, draft: Draft, image: S.NullOr(ImageRef), by: S.String },
  success: SaveResult,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const catalog = yield* Catalog
      return ({ id, revision, draft, image, by }) => {
        const validated = validateDraft(draft)
        if (validated._tag === 'Invalid') {
          return Effect.succeed({ _tag: 'Failed' as const, field: '', reason: 'Check the form.' })
        }
        const changes = { input: validated.input, image }
        const saved =
          id === null
            ? catalog.create(changes, by).pipe(Effect.map(product => ({ _tag: 'Saved' as const, product, isNew: true })))
            : catalog.update(id, revision, changes, by).pipe(Effect.map(product => ({ _tag: 'Saved' as const, product, isNew: false })))
        return saved.pipe(
          Effect.catchTags({
            SkuTaken: ({ sku }) =>
              Effect.succeed({ _tag: 'Failed' as const, field: 'sku', reason: `${sku} is already used by another product.` }),
            StaleRevision: ({ current }) => Effect.succeed({ _tag: 'Conflict' as const, current }),
            ProductNotFound: () => Effect.succeed({ _tag: 'Failed' as const, field: '', reason: 'This product was deleted.' }),
          }),
        )
      }
    }),
  )
}

export class DeleteProduct extends Command.Service<DeleteProduct>()('admin/DeleteProduct', {
  args: { id: S.String },
  success: S.Void,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const catalog = yield* Catalog
      return ({ id }) => catalog.remove(id).pipe(Effect.ignore)
    }),
  )
}

export const layer = Layer.mergeAll(LoadPage.layer, LoadCurrent.layer, StoreImage.layer, SaveProduct.layer, DeleteProduct.layer)
