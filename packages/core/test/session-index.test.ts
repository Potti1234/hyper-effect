import { assert, describe, it } from '@effect/vitest'
import { SessionIndex } from '../src/session-index'

describe('per-visitor page index', () => {
  const page = (visitorId: string, createdAt: number) => ({ visitorId, createdAt })

  it('only considers the visitor at the limit and preserves oldest-first ties', () => {
    const sessions = new SessionIndex<ReturnType<typeof page>>()
    sessions.set('one', page('a', 5))
    sessions.set('other', page('b', 0))
    sessions.set('two', page('a', 2))
    sessions.set('three', page('a', 2))
    assert.isUndefined(sessions.oldestAtLimit('b', 2))
    assert.isUndefined(sessions.oldestAtLimit('a', 4))
    assert.strictEqual(sessions.oldestAtLimit('a', 3)?.[0], 'two')
    for (const [id, entry] of sessions) sessions.delete(id, entry)
    assert.strictEqual(sessions.size, 0)
    assert.isUndefined(sessions.oldestAtLimit('a', 1))
    assert.isUndefined(sessions.oldestAtLimit('b', 1))
  })

  it('replaces restored entries without stale closes removing a newer registration', () => {
    const sessions = new SessionIndex<ReturnType<typeof page>>()
    const old = page('a', 1)
    const replacement = page('b', 3)
    sessions.set('id', old)
    sessions.set('id', replacement)
    sessions.delete('id', old)
    assert.strictEqual(sessions.get('id'), replacement)
    assert.isUndefined(sessions.oldestAtLimit('a', 1))
    assert.deepStrictEqual(sessions.oldestAtLimit('b', 1), ['id', replacement])
    assert.deepStrictEqual([...sessions.values()], [replacement])
  })
})
