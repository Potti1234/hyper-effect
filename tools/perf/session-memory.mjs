// Run with node --expose-gc tools/perf/session-memory.mjs.
// Construct the same page objects before either measurement so only the
// index's retained heap contributes to the delta.
import assert from 'node:assert/strict'
import { SessionIndex } from '../../packages/core/src/session-index.ts'

assert.ok(global.gc, 'Use node --expose-gc')
const size = 20000
const used = () => {
  global.gc()
  return process.memoryUsage().heapUsed
}

function measure(pages) {
  const before = used()
  const sessions = new SessionIndex()
  for (const page of pages) sessions.set(page.id, page)
  const bytes = used() - before
  assert.equal(sessions.size, pages.length)
  for (const page of pages) assert.equal(sessions.get(page.id), page)
  return bytes
}

for (const perVisitor of [1, 2, 16]) {
  const pages = Array.from({ length: size }, (_, i) => ({
    id: 'page-' + i, visitorId: 'visitor-' + Math.floor(i / perVisitor), createdAt: i,
  }))
  measure(pages)
  const bytes = Array.from({ length: 5 }, () => measure(pages)).sort((a, b) => a - b)
  console.log({ perVisitor, pages: size, medianKiB: Math.round(bytes[2] / 1024) })
}
