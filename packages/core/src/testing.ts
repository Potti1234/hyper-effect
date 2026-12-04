import { Context, Effect, Layer } from 'effect'
import { HttpRouter, HttpServer } from 'effect/http'
import { KeyValueStore } from 'effect/persistence'

import type { Page as HyperPage, PageServices } from './page.ts'
import * as Hyper from './server.ts'

/* Helpers for driving `Hyper.layer` through a web handler, the way a browser
   would: a page GET sets the visitor cookie, and session requests carry it
   plus Datastar's request header. */

export const token = (value: unknown) =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

export type Handler = (request: Request) => Promise<Response>

export const makeStore = () =>
  KeyValueStore.layerMemory.pipe(Layer.build, Effect.scoped, Effect.runSync)

/** Serves `served` as a web handler. `services` provides what the page
 *  needs, less what every session provides itself: stores and clients, such
 *  as the app's own layers or test doubles. */
export const serve = <Props, R = never, Events = unknown>(
  served: HyperPage<Props, R, Events>,
  options: Hyper.Options<R> = {},
  store = makeStore(),
  services: Layer.Layer<PageServices<R>> = Layer.empty as unknown as Layer.Layer<PageServices<R>>,
) =>
  HttpRouter.toWebHandler(
    Hyper.layer(served, options).pipe(
      Layer.provide(HttpServer.layerServices),
      Layer.provide(Layer.succeedContext(store)),
      // TypeScript can't follow `Exclude` through a generic `R`.
      Layer.provide(services as unknown as Layer.Layer<R>),
    ),
  )

export type Page = Readonly<{
  response: Response
  html: string
  sessionId: string
  program: string
  cookie: string
}>

export const openPage = async (handler: Handler, path = '/', cookie?: string): Promise<Page> => {
  const response = await handler(
    new Request(`http://localhost${path}`, cookie === undefined ? {} : { headers: { cookie } }),
  )
  const html = await response.text()
  const match = html.match(/\/_hyper\/([a-z-]+)\/s\/([0-9a-z.-]+)\/stream/)
  const setCookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  return {
    response,
    html,
    program: match?.[1] ?? '',
    sessionId: match?.[2] ?? '',
    // The cookies passed in (an app's sign-in, a known visitor) plus the
    // visitor cookie a first visit gets.
    cookie: [cookie, setCookie].filter(part => part !== undefined && part !== '').join('; '),
  }
}

export const postEvent = (
  handler: Handler,
  page: Pick<Page, 'program' | 'sessionId' | 'cookie'>,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
) =>
  handler(
    new Request(`http://localhost/_hyper/${page.program}/s/${page.sessionId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'datastar-request': 'true',
        cookie: page.cookie,
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )

export const openStream = (
  handler: Handler,
  page: Pick<Page, 'program' | 'sessionId' | 'cookie'>,
  headers: Readonly<Record<string, string>> = {},
) =>
  handler(
    new Request(`http://localhost/_hyper/${page.program}/s/${page.sessionId}/stream?u=%2F`, {
      headers: { 'datastar-request': 'true', cookie: page.cookie, ...headers },
    }),
  )

export const readUntil = async (response: Response, needle: string): Promise<string> => {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes(needle)) {
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  await reader.cancel()
  return text
}

/** Waits until the session's snapshot is in `store` (written with each
 *  change by default; a quiet second after the last change with
 *  `durableEvents: false`). */
export const waitForSnapshot = async (
  store: Context.Context<KeyValueStore.KeyValueStore>,
  page: Pick<Page, 'program' | 'sessionId'>,
  timeoutMillis = 5000,
): Promise<void> => {
  const keyValues = Context.get(store, KeyValueStore.KeyValueStore)
  const key = `hyper/${page.program}/${page.sessionId}`
  const deadline = Date.now() + timeoutMillis
  while (Date.now() < deadline) {
    if ((await Effect.runPromise(keyValues.get(key))) !== undefined) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`No snapshot for ${key} after ${timeoutMillis} ms`)
}

/** A batch of events as the client posts it: `i` numbers it (from 1, one
 *  more per batch), `b` holds element events (`{n, e, p}`: the element's
 *  `data-eui-n`, the event, its payload), mount results (`{m, r}`) and
 *  listener events (`{l, p}`). */
export const postBatch = (
  handler: Handler,
  page: Pick<Page, 'program' | 'sessionId' | 'cookie'>,
  i: number,
  b: ReadonlyArray<unknown>,
  headers: Readonly<Record<string, string>> = {},
) => postEvent(handler, page, { i, b }, headers)

/** The `data-eui-n` of the first element whose opening tag matches
 *  `pattern` (a test of its attributes, such as `/id="save"/`). An element
 *  with handlers always carries one. */
export const nodeOf = (html: string, pattern: RegExp): number => {
  for (const tag of html.match(/<[a-z][^>]*>/g) ?? []) {
    if (!pattern.test(tag)) continue
    const n = tag.match(/data-eui-n="(\d+)"/)?.[1]
    if (n !== undefined) return Number(n)
  }
  throw new Error(`No element with data-eui-n matches ${pattern}`)
}

/** Effect UI's plain payloads, for posting events by hand. */
export const payloads = {
  click: { button: 0, x: 0, y: 0, shift: false, ctrl: false, alt: false, meta: false, pointerId: 1, pointerType: 'mouse' },
  input: (value: string) => ({ value, composing: false, inputType: 'insertText', selectionStart: value.length, selectionEnd: value.length, checked: false, files: [] }),
  key: (key: string, modifiers: Partial<Record<'shift' | 'ctrl' | 'alt' | 'meta', boolean>> = {}) => ({
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    shift: false,
    ctrl: false,
    alt: false,
    meta: false,
    ...modifiers,
    composing: false,
    repeat: false,
    editable: false,
    selectionStart: null,
    selectionEnd: null,
  }),
  submit: (fields: Readonly<Record<string, string>> = {}) => ({ fields, entries: Object.entries(fields) }),
} as const
