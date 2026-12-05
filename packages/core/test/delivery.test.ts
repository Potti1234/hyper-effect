import { afterAll, assert, describe, it } from '@effect/vitest'

import { makeStore, openPage, postEvent, serve, waitForSnapshot } from '../src/testing'

import { countOn, increment, named } from './fixtures/greeter'

/* Experiment 5 over HTTP: retries and restarts never apply a batch twice. */

describe('delivery', () => {
  const store = makeStore()
  const server = serve(named('delivery'), {}, store)
  afterAll(() => server.dispose())

  it('applies a retried batch once', async () => {
    const page = await openPage(server.handler)
    for (const i of [1, 1, 2, 2, 1]) {
      assert.strictEqual((await postEvent(server.handler, page, increment(page.html, i))).status, 204)
    }
    assert.strictEqual(await countOn(server.handler, page), 2)
  })

  it('continues from the snapshot after a restart: retries are dropped, new batches applied', async () => {
    const page = await openPage(server.handler)
    await postEvent(server.handler, page, increment(page.html, 1))
    await postEvent(server.handler, page, increment(page.html, 2))
    await waitForSnapshot(store, page)
    const restarted = serve(named('delivery'), {}, store)
    try {
      // The browser retries batch 2 (its answer was lost in the restart),
      // then sends batch 3.
      await postEvent(restarted.handler, page, increment(page.html, 2))
      await postEvent(restarted.handler, page, increment(page.html, 3))
      assert.strictEqual(await countOn(restarted.handler, page), 3)
    } finally {
      await restarted.dispose()
    }
  })
})
