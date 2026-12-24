// Run with Node >=22.19 from the repository root.
import assert from 'node:assert/strict'
import { SessionIndex } from '../../packages/core/src/session-index.ts'

const limit = 16
const iterations = 200
for (const size of [160, 1600, 19984]) {
  const entries = new Map()
  const sessions = new SessionIndex()
  for (let n = 0; n < size; n++) {
    const id = String(n)
    const page = { visitorId: String(Math.floor(n / limit)), createdAt: (n * 7) % limit }
    entries.set(id, page)
    sessions.set(id, page)
  }
  function scan(visitor) {
    const own = [...entries].filter(([, entry]) => entry.visitorId === visitor)
    if (own.length < limit) return
    return own.reduce((a, b) => a[1].createdAt <= b[1].createdAt ? a : b)
  }
  const visitors = Array.from({ length: iterations }, (_, n) =>
    n % 2 === 0 ? String((n * 53) % (size / limit)) : 'new')
  function measure(lookup) {
    const start = performance.now()
    const ids = visitors.map(v => lookup(v)?.[0])
    return { ms: performance.now() - start, ids }
  }
  const indexed = v => sessions.oldestAtLimit(v, limit)
  const legacyTimes = [], indexedTimes = []
  for (let i = 0; i < 4; i++) {
    const original = measure(scan)
    const actual = measure(indexed)
    assert.deepEqual(actual.ids, original.ids)
    if (i > 0) {
      legacyTimes.push(original.ms)
      indexedTimes.push(actual.ms)
    }
  }
  const median = times => +times.sort((a, b) => a - b)[1].toFixed(3)
  console.log({ size, iterations, scanMs: median(legacyTimes), indexedMs: median(indexedTimes) })
}
