import { assert, describe, it } from '@effect/vitest'
import { Layer, Stream } from 'effect'

import { StylesheetChanges } from '../src/server'
import { openPage, openStream, readUntil, serve } from '../src/testing'

import { named } from './fixtures/greeter'

/* StylesheetChanges: open pages switch stylesheets when the app's CSS is
   rebuilt while the server runs. */

describe('stylesheet changes', () => {
  it('marks the page’s stylesheets as replaceable and sends new ones on the stream', async () => {
    const served = serve(
      named('styled'),
      { stylesheets: ['/styles.css'] },
      undefined,
      Layer.succeed(StylesheetChanges, Stream.make(['/styles.css?v=2'])),
    )
    try {
      const page = await openPage(served.handler)
      assert.include(page.html, '<link rel="stylesheet" href="/styles.css" data-hyper-style>')
      const stream = await openStream(served.handler, page)
      const events = await readUntil(stream, 'styles.css?v=2')
      assert.include(events, 'event: datastar-hyper-styles\ndata: hrefs ["/styles.css?v=2"]')
    } finally {
      await served.dispose()
    }
  })

  it('sends nothing when the app provides no changes', async () => {
    const served = serve(named('plain'), { stylesheets: ['/styles.css'] })
    try {
      const page = await openPage(served.handler)
      const stream = await openStream(served.handler, page)
      const events = await readUntil(stream, 'data: title')
      assert.notInclude(events, 'datastar-hyper-styles')
    } finally {
      await served.dispose()
    }
  })
})
