import { afterAll, assert, describe, it } from '@effect/vitest'
import { Effect, Schema as S } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { page as makePage } from '../src/page'
import { nodeOf, openPage, openStream, type Page, payloads, readUntil, serve } from '../src/testing'

/* Uploads: an input's `change` and a drop target's `drop` carry web Files;
   the client posts their batch as multipart. */

const Model = S.Struct({ names: S.Array(S.String), text: S.String })

const Message = UiSchema.TaggedEnum({
  ChoseFiles: { files: S.Array(S.instanceOf(File)) },
  ReadFile: { text: S.String },
  FailedRead: {},
})

const ReadText = Command.make('ReadText', { args: { file: S.instanceOf(File) } }, ({ file }) =>
  Effect.tryPromise(() => file.text()).pipe(
    Effect.match({
      onSuccess: text => Message.ReadFile({ text }),
      onFailure: () => Message.FailedRead(),
    }),
  ),
)

const Uploads = Html.component({ name: 'Uploads', model: Model, message: Message }).make({
  init: () => ({ names: [], text: '' }),
  update: {
    ChoseFiles: ($, { files }) => {
      const next = $.evolve({ names: files.map(file => `${file.name} (${file.type}, ${file.size} B)`) })
      const first = files[0]
      return first === undefined ? next : next.run(ReadText.make({ file: first }))
    },
    ReadFile: ($, { text }) => $.evolve({ text }),
    FailedRead: $ => $.evolve({ text: 'failed' }),
  },
  view: (h, model) =>
    h.div.children(
      h.input
        .attrs({ id: 'picker', type: 'file' })
        .on('change', ({ files }) => Message.ChoseFiles({ files })),
      h.div
        .attr('id', 'zone')
        .dropTarget({ accepts: ['Files'], dropEffect: 'copy' })
        .on('drop', ({ files }) => Message.ChoseFiles({ files }))
        .children('Drop here'),
      h.ul.children(model.names.map(name => h.li.key(name).children(name))),
      h.pre.children(model.text),
    ),
})

const server = serve(makePage({ name: 'uploads', component: Uploads, props: () => Effect.succeed({}) }), {
  limits: { maxUploadFiles: 2, maxUploadBytes: 64 * 1024 },
})
afterAll(() => server.dispose())

/** Posts batch `i` as the client does when it carries files: the batch as
 *  `b`, each file replaced by `{"$file": index}`, the files as `f`. */
const upload = (
  page: Pick<Page, 'program' | 'sessionId' | 'cookie'>,
  message: Readonly<{ n: number; e: string; p: Readonly<Record<string, unknown>> }>,
  files: ReadonlyArray<File>,
  options: Readonly<{ i?: number; headers?: Readonly<Record<string, string>> }> = {},
) => {
  const body = new FormData()
  body.set('b', JSON.stringify({ i: options.i ?? 1, b: [{ ...message, p: { ...message.p, files: files.map((_, index) => ({ $file: index })) } }] }))
  for (const file of files) body.append('f', file, file.name)
  return server.handler(
    new Request(`http://localhost/_hyper/${page.program}/s/${page.sessionId}`, {
      method: 'POST',
      headers: { 'datastar-request': 'true', cookie: page.cookie, ...options.headers },
      body,
    }),
  )
}

const change = (html: string) => ({ n: nodeOf(html, /id="picker"/), e: 'change', p: payloads.input('C:\\fakepath\\note.txt') })
const drop = (html: string) => ({
  n: nodeOf(html, /id="zone"/),
  e: 'drop',
  p: { data: {}, x: 1, y: 1, width: 10, height: 10 },
})

const textFile = (text: string, name = 'note.txt') => new File([text], name, { type: 'text/plain' })

describe('uploads', () => {
  it('mark file inputs and drop targets for the client', async () => {
    const page = await openPage(server.handler)
    assert.match(page.html, /<input id="picker" type="file" data-eui-n="\d+" data-eui-on="\{&quot;change&quot;:\{\}\}"/)
    assert.match(page.html, /<div id="zone" data-eui-n="\d+" data-eui-on="[^"]*&quot;drop&quot;:\{[^"]*Files/)
  })

  it('reach update as web Files a Command can read', async () => {
    const page = await openPage(server.handler)
    const response = await upload(page, change(page.html), [textFile('hello from a file')])
    assert.strictEqual(response.status, 204)
    const text = await readUntil(await openStream(server.handler, page), 'hello from a file')
    assert.include(text, 'note.txt (text/plain, 17 B)')
    assert.include(text, 'hello from a file')
  })

  it('work for dropped files too', async () => {
    const page = await openPage(server.handler)
    const response = await upload(page, drop(page.html), [textFile('dropped', 'drop.txt')])
    assert.strictEqual(response.status, 204)
    assert.include(await readUntil(await openStream(server.handler, page), 'dropped</pre>'), 'drop.txt')
  })

  it('are refused beyond the limits, and from anyone but the page owner', async () => {
    const page = await openPage(server.handler)
    const message = change(page.html)
    const three = [textFile('a', 'a.txt'), textFile('b', 'b.txt'), textFile('c', 'c.txt')]
    assert.strictEqual((await upload(page, message, three)).status, 413)
    const huge = new File([new Uint8Array(128 * 1024)], 'huge.bin')
    assert.include([400, 413], (await upload(page, message, [huge])).status)
    const stranger = await openPage(server.handler)
    assert.strictEqual((await upload({ ...page, cookie: stranger.cookie }, message, [textFile('x')])).status, 403)
    assert.strictEqual(
      (await upload(page, message, [textFile('x')], { headers: { 'datastar-request': 'false' } })).status,
      403,
    )
    assert.strictEqual(
      (await upload(page, message, [textFile('x')], { headers: { origin: 'https://evil.example' } })).status,
      403,
    )
  })

  it('refuse a batch that names a file it does not carry', async () => {
    const page = await openPage(server.handler)
    const body = new FormData()
    body.set('b', JSON.stringify({ i: 1, b: [{ ...change(page.html), p: { ...change(page.html).p, files: [{ $file: 3 }] } }] }))
    body.append('f', textFile('x'), 'x.txt')
    const response = await server.handler(
      new Request(`http://localhost/_hyper/${page.program}/s/${page.sessionId}`, {
        method: 'POST',
        headers: { 'datastar-request': 'true', cookie: page.cookie },
        body,
      }),
    )
    assert.strictEqual(response.status, 400)
  })
})
