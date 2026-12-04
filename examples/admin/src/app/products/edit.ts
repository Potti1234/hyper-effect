import { Effect, Schema as S, Stream } from 'effect'
import { Command, Head, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import * as Hyper from '@hyper-effect/core'
import { LoadUrl, PageNotFound } from '@hyper-effect/core'
import { Alert } from '@/crease/ui/alert'
import { Button } from '@/crease/ui/button'
import { Card } from '@/crease/ui/card'
import { Input } from '@/crease/ui/input'
import { NativeSelect } from '@/crease/ui/native-select'
import { Textarea } from '@/crease/ui/textarea'

import { User, canEdit, requireUser } from '../auth'
import {
  Categories,
  Draft,
  ImageRef,
  Product,
  Statuses,
  draftOf,
  emptyDraft,
  statusLabel,
  validateDraft,
} from '../catalog/domain'
import { MAX_IMAGE_BYTES } from '../catalog/images'
import { Catalog } from '../catalog/store'
import { formatDate, header, linkButton } from '../layout'
import { DeleteProduct, LoadCurrent, SaveProduct, StoreImage } from './commands'

/* One product: create (`/products/new`) or edit (`/products/:id`).
   - The form is validated with a Schema on save; errors sit next to fields.
   - The image is uploaded as soon as it is chosen or dropped: the file reaches
     `update` as a web `File`, a Command stores it, the Model keeps a reference.
   - Saving checks the revision the editor started from. When someone else
     saved in between, nothing is overwritten: the editor sees a conflict and
     decides. Changes by others also show up live while editing.
   - Viewers see the form read-only; `update` checks the role again. */

// MODEL

const Idle = S.TaggedStruct('Idle', {})
const Uploading = S.TaggedStruct('Uploading', {})
const Saving = S.TaggedStruct('Saving', {})
const Saved = S.TaggedStruct('Saved', { at: S.Number })
const Failed = S.TaggedStruct('Failed', { reason: S.String })

const Model = S.Struct({
  /** Null while creating. */
  product: S.NullOr(Product),
  draft: Draft,
  errors: S.Record(S.String, S.String),
  image: S.NullOr(ImageRef),
  imageState: S.Union([Idle, Uploading, Failed]),
  saveState: S.Union([Idle, Saving, Saved, Failed]),
  /** A newer version someone else saved while this one was being edited. */
  conflict: S.NullOr(Product),
  isConfirmingDelete: S.Boolean,
})
type Model = typeof Model.Type

const Props = S.Struct({ user: User, product: S.NullOr(Product) })

// MESSAGE

const Field = S.Literals(['sku', 'name', 'category', 'price', 'stock', 'status', 'description'])
type Field = typeof Field.Type

const Message = UiSchema.TaggedEnum({
  ChangedField: { field: Field, value: S.String },
  ChoseImage: { files: S.Array(S.instanceOf(File)) },
  StoredImage: { image: ImageRef },
  RejectedImage: { reason: S.String },
  ClickedRemoveImage: {},
  ClickedSave: {},
  SavedProduct: { product: Product, isNew: S.Boolean },
  FailedSave: { field: S.String, reason: S.String },
  FoundConflict: { current: Product },
  ClickedTakeTheirs: {},
  ClickedDelete: {},
  ClickedCancelDelete: {},
  ClickedConfirmDelete: {},
  DeletedProduct: {},
  ChangedCatalog: {},
  GotCurrent: { current: S.NullOr(Product) },
})

// SUBSCRIPTION

const catalogChanges = Subscription.make(
  'catalog',
  Stream.unwrap(
    Effect.gen(function* () {
      const catalog = yield* Catalog
      return catalog.changes.pipe(Stream.drop(1), Stream.map(() => Message.ChangedCatalog()))
    }),
  ),
)

// COMPONENT

export const ProductEdit = Html.component({
  name: 'ProductEdit',
  props: Props,
  model: Model,
  message: Message,
}).make({
  init: $ => ({
    product: $.props.product,
    draft: $.props.product === null ? emptyDraft : draftOf($.props.product),
    errors: {},
    image: $.props.product?.image ?? null,
    imageState: Idle.make({}),
    saveState: Idle.make({}),
    conflict: null,
    isConfirmingDelete: false,
  }),
  // Viewers may look, not change: every write is checked here, whatever the
  // page shows.
  update: {
    ChangedField: ($, { field, value }) => {
      if (!canEdit($.props.user)) return $.model
      const { [field]: _, ...errors } = $.model.errors
      return $.evolve({
        draft: { ...$.model.draft, [field]: value },
        errors,
        saveState: $.model.saveState._tag === 'Saved' ? Idle.make({}) : $.model.saveState,
      })
    },
    ChoseImage: ($, { files }) => {
      if (!canEdit($.props.user)) return $.model
      const file = files[0]
      if (file === undefined) return $.model
      if (files.length > 1) return $.evolve({ imageState: Failed.make({ reason: 'Choose one image.' }) })
      if (file.size > MAX_IMAGE_BYTES) return $.evolve({ imageState: Failed.make({ reason: 'Images can be at most 2 MB.' }) })
      return $.evolve({ imageState: Uploading.make({}) }).run(
        StoreImage.make({ file }).pipe(
          Command.map(result =>
            result._tag === 'Stored'
              ? Message.StoredImage({ image: result.image })
              : Message.RejectedImage({ reason: result.reason }),
          ),
        ),
      )
    },
    StoredImage: ($, { image }) => $.evolve({ image, imageState: Idle.make({}) }),
    RejectedImage: ($, { reason }) => $.evolve({ imageState: Failed.make({ reason }) }),
    ClickedRemoveImage: $ => (canEdit($.props.user) ? $.evolve({ image: null }) : $.model),
    ClickedSave: $ => {
      const model = $.model
      if (!canEdit($.props.user) || model.saveState._tag === 'Saving') return model
      const validated = validateDraft(model.draft)
      if (validated._tag === 'Invalid') return $.evolve({ errors: validated.errors, saveState: Idle.make({}) })
      return $.evolve({ errors: {}, saveState: Saving.make({}) }).run(
        SaveProduct.make({
          id: model.product?.id ?? null,
          revision: model.product?.revision ?? 0,
          draft: model.draft,
          image: model.image,
          by: $.props.user.name,
        }).pipe(
          Command.map(result =>
            result._tag === 'Saved'
              ? Message.SavedProduct({ product: result.product, isNew: result.isNew })
              : result._tag === 'Conflict'
                ? Message.FoundConflict({ current: result.current })
                : Message.FailedSave({ field: result.field, reason: result.reason }),
          ),
        ),
      )
    },
    SavedProduct: ($, { product, isNew }) =>
      isNew
        ? $.evolve({ product, saveState: Saved.make({ at: product.updatedAt }) }).run(
            LoadUrl.make({ url: `/products/${product.id}` }),
          )
        : $.evolve({
            product,
            draft: draftOf(product),
            image: product.image,
            conflict: null,
            saveState: Saved.make({ at: product.updatedAt }),
          }),
    FailedSave: ($, { field, reason }) =>
      $.evolve({
        errors: field === '' ? $.model.errors : { ...$.model.errors, [field]: reason },
        saveState: Failed.make({ reason }),
      }),
    FoundConflict: ($, { current }) => $.evolve({ conflict: current, saveState: Idle.make({}) }),
    // Drop the local edits and continue from the saved version.
    ClickedTakeTheirs: $ => {
      const conflict = $.model.conflict
      return conflict === null
        ? $.model
        : $.evolve({ product: conflict, draft: draftOf(conflict), image: conflict.image, conflict: null, errors: {} })
    },
    ClickedDelete: $ => (canEdit($.props.user) ? $.evolve({ isConfirmingDelete: true }) : $.model),
    ClickedCancelDelete: $ => $.evolve({ isConfirmingDelete: false }),
    ClickedConfirmDelete: $ => {
      const product = $.model.product
      if (!canEdit($.props.user) || product === null) return $.model
      return $.run(DeleteProduct.make({ id: product.id }).pipe(Command.map(() => Message.DeletedProduct())))
    },
    DeletedProduct: $ => $.run(LoadUrl.make({ url: '/products' })),
    ChangedCatalog: $ => {
      const product = $.model.product
      if (product === null || $.model.saveState._tag === 'Saving') return $.model
      return $.run(LoadCurrent.make({ id: product.id }).pipe(Command.map(current => Message.GotCurrent({ current }))))
    },
    // Someone else saved (or deleted) this product meanwhile.
    GotCurrent: ($, { current }) => {
      const product = $.model.product
      if (product === null || $.model.saveState._tag === 'Saving') return $.model
      if (current === null) return $.evolve({ saveState: Failed.make({ reason: 'Someone deleted this product.' }) })
      return current.revision === product.revision ? $.model : $.evolve({ conflict: current })
    },
  },
  subscriptions: () => [catalogChanges],
  head: $ => [Head.title(`${$.model.product === null ? 'New product' : $.model.product.name} · Catalog`)],
  view: (h, model) => {
    const user = h.props.user
    const editable = canEdit(user)

    const textField = (
      field: Field,
      config: Readonly<{ label: string; placeholder?: string; inputMode?: 'decimal' | 'numeric' }>,
    ) => {
      const error = model.errors[field]
      return Input(h, {
        id: field,
        label: config.label,
        readOnly: !editable,
        ...(error === undefined ? {} : { description: error, invalid: true }),
        element: h.input.attrs({ placeholder: config.placeholder, inputmode: config.inputMode }),
        props: { value: model.draft[field] },
        onUpdate: ({ value }) => Message.ChangedField({ field, value }),
      }).key(field)
    }

    const selectField = (
      field: 'category' | 'status',
      label: string,
      options: ReadonlyArray<Readonly<{ value: string; label: string }>>,
    ) => {
      const error = model.errors[field]
      return NativeSelect(h, {
        id: field,
        label,
        value: model.draft[field],
        options,
        ...(error === undefined ? {} : { description: error, invalid: true }),
        ...(editable ? { onChange: value => Message.ChangedField({ field, value }) } : {}),
        element: h.select.attrs({ disabled: editable ? undefined : '' }),
      }).key(field)
    }

    const imagePanel = h.div
      .attr('id', 'image-panel')
      .class('grid gap-3')
      .children(
        h.span.class('text-sm font-medium').children('Image'),
        model.image === null
          ? h.div
              .class('flex aspect-square items-center justify-center rounded-lg border bg-muted/40 text-sm text-muted-foreground')
              .children('No image')
          : h.img
              .key(`image-${model.image.id}`)
              .attrs({ src: `/images/${model.image.id}`, alt: model.image.name })
              .class('aspect-square w-full rounded-lg border object-cover'),
        editable
          ? h.label
              .attrs({ id: 'image-drop', for: 'image-file' })
              .class(
                'flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed px-3 py-4 text-center text-sm text-muted-foreground hover:bg-muted/50',
                model.imageState._tag === 'Uploading' && 'opacity-60',
              )
              .dropTarget({ accepts: ['Files'], dropEffect: 'copy' })
              .on('drop', ({ files }) => Message.ChoseImage({ files }))
              .children(
                model.imageState._tag === 'Uploading' ? 'Uploading…' : 'Drop an image here, or click to choose one',
                h.span.class('text-xs').children('PNG, JPEG, GIF or WebP, up to 2 MB'),
              )
          : undefined,
        editable
          ? h.input
              .attrs({ id: 'image-file', type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp' })
              .class('sr-only')
              .on('change', ({ files }) => Message.ChoseImage({ files }))
          : undefined,
        editable && model.image !== null
          ? Button(h, { variant: 'outline', size: 'sm', onPress: Message.ClickedRemoveImage() }).children('Remove image')
          : undefined,
        model.imageState._tag === 'Failed'
          ? h.p.attr('role', 'alert').class('text-sm text-destructive').children(model.imageState.reason)
          : undefined,
      )

    const conflict = model.conflict
    const conflictNotice = h.div
      .attr('id', 'conflict')
      .children(
        conflict === null
          ? undefined
          : Alert(h, {
              announcement: 'alert',
              severity: 'warning',
              title: `${conflict.updatedBy} saved this product at ${formatDate(conflict.updatedAt)}`,
              description: [
                'Saving now would overwrite their changes, so it is refused. Take their version to continue from it.',
                h.div
                  .class('mt-2')
                  .children(Button(h, { size: 'sm', onPress: Message.ClickedTakeTheirs() }).children('Take their version')),
              ],
            }),
      )

    const saveState = model.saveState
    const status = saveState._tag === 'Saved' ? `Saved ${formatDate(saveState.at)}` : saveState._tag === 'Failed' ? saveState.reason : ''
    const isSaving = saveState._tag === 'Saving'
    const actions = h.div
      .attr('id', 'actions')
      .class('flex flex-wrap items-center justify-between gap-3')
      .children(
        h.div
          .class('flex items-center gap-2')
          .children(
            editable
              ? Button(h, { type: 'submit', isLoading: isSaving })
                  .key('save')
                  .children(isSaving ? 'Saving…' : model.product === null ? 'Create product' : 'Save changes')
              : undefined,
            linkButton(h, { href: '/products', label: 'Back to list', variant: editable ? 'ghost' : 'outline' }),
          ),
        h.span
          .attr('aria-live', 'polite')
          .class('text-sm', saveState._tag === 'Failed' ? 'text-destructive' : 'text-muted-foreground')
          .children(status),
        editable && model.product !== null
          ? model.isConfirmingDelete
            ? h.div
                .key('confirm-delete')
                .class('flex items-center gap-2 text-sm')
                .children(
                  'Delete this product?',
                  Button(h, { variant: 'destructive', size: 'sm', onPress: Message.ClickedConfirmDelete() }).children('Delete'),
                  Button(h, { variant: 'ghost', size: 'sm', onPress: Message.ClickedCancelDelete() }).children('Keep'),
                )
            : Button(h, { variant: 'ghost', size: 'sm', onPress: Message.ClickedDelete() }).key('delete').children('Delete…')
          : undefined,
      )

    const descriptionError = model.errors['description']
    const form = h.form
      .attr('id', 'product-form')
      .class('grid gap-4')
      .on('submit', Message.ClickedSave(), { preventDefault: true })
      .children(
        h.div
          .class('grid gap-4 sm:grid-cols-2')
          .children(
            textField('name', { label: 'Name', placeholder: 'Steel hammer' }),
            textField('sku', { label: 'SKU', placeholder: 'TLS-0042' }),
            selectField('category', 'Category', [
              { value: '', label: 'Choose…' },
              ...Categories.map(value => ({ value, label: value })),
            ]),
            selectField('status', 'Status', Statuses.map(value => ({ value, label: statusLabel[value] }))),
            textField('price', { label: 'Price (EUR)', placeholder: '12.50', inputMode: 'decimal' }),
            textField('stock', { label: 'Stock', inputMode: 'numeric' }),
          ),
        Textarea(h, {
          id: 'description',
          label: 'Description',
          value: model.draft.description,
          readOnly: !editable,
          element: h.textarea.attr('rows', '4'),
          ...(descriptionError === undefined ? {} : { description: descriptionError, invalid: true }),
          onInput: value => Message.ChangedField({ field: 'description', value }),
        }),
        actions,
      )

    const product = model.product
    return h.div.class('flex min-h-screen flex-col bg-muted/30').children(
      header(h, user),
      h.main
        .class('mx-auto grid w-full max-w-5xl gap-4 p-4 sm:p-6')
        .children(
          h.div
            .class('flex flex-wrap items-baseline justify-between gap-2')
            .children(
              h.h1.class('text-2xl font-semibold tracking-tight').children(product === null ? 'New product' : product.name),
              product === null
                ? undefined
                : h.span
                    .class('text-sm text-muted-foreground')
                    .children(
                      `${product.id} · revision ${product.revision} · ${formatDate(product.updatedAt)} by ${product.updatedBy}`,
                    ),
            ),
          conflictNotice,
          h.div
            .class('grid gap-4 md:grid-cols-[1fr_260px]')
            .children(
              Card(h, { id: 'product-card', className: 'px-(--card-spacing)', children: [form] }),
              Card(h, { className: 'px-(--card-spacing)', children: [imagePanel] }),
            ),
        ),
    )
  },
})

// PAGE

export const page = Hyper.page({
  name: 'product',
  component: ProductEdit,
  props: request =>
    Effect.gen(function* () {
      const user = yield* requireUser(request)
      const id = request.params['id'] ?? ''
      if (id === 'new') {
        // Viewers cannot create; the list does not offer it either.
        if (!canEdit(user)) return yield* new PageNotFound()
        return { user, product: null }
      }
      const catalog = yield* Catalog
      const product = yield* catalog.find(id).pipe(Effect.mapError(() => new PageNotFound()))
      return { user, product }
    }),
})
