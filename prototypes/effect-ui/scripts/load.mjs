/* Many sessions, one shared change: how long until every session's stream
   has it, and what the sessions cost in memory.

     node scripts/load.mjs [baseUrl] [sessions...]

   Each session is a page load plus its open SSE stream, read by Node's
   fetch; no browser. A change is a click on Increment in the first session;
   it is done when every stream has sent the new count. */
const base = process.argv[2] ?? 'http://localhost:4310'
const sizes = (process.argv.slice(3).length > 0 ? process.argv.slice(3) : ['50', '200', '500']).map(Number)

const server = async () => (await fetch(`${base}/stats/server`)).json()

const openSession = async () => {
  const html = await (await fetch(base)).text()
  const id = /\/s\/([^/]+)\/event/.exec(html)[1]
  const button = /<button[^>]*data-eui-n="(\d+)"[^>]*>Increment<\/button>/.exec(html)
  const controller = new AbortController()
  const response = await fetch(`${base}/s/${id}/stream`, { signal: controller.signal })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const session = { id, button: button && Number(button[1]), controller, text: '', bytes: 0, waiters: [] }
  ;(async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        session.bytes += value.length
        session.text = (session.text + decoder.decode(value, { stream: true })).slice(-4000)
        session.waiters = session.waiters.filter(w => !w())
      }
    } catch {}
  })()
  return session
}

const until = (session, pattern) =>
  new Promise(resolve => {
    const check = () => pattern.test(session.text) && (resolve(), true)
    if (!check()) session.waiters.push(check)
  })

let batch = 1000
const click = (session, node) =>
  fetch(`${base}/s/${session.id}/event`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ i: ++batch, b: [{ n: node, e: 'click', p: { button: 0, x: 0, y: 0, shift: false, ctrl: false, alt: false, meta: false, pointerId: 1, pointerType: 'mouse' } }] }),
  })

const base0 = await server()
console.log(`server before: ${JSON.stringify(base0)}`)
let all = []
for (const size of sizes) {
  while (all.length < size) all.push(await openSession())
  await new Promise(r => setTimeout(r, 500))
  const memory = await server()
  const times = []
  const bytesBefore = all.reduce((sum, s) => sum + s.bytes, 0)
  for (let round = 0; round < 5; round++) {
    const current = Number(/Count: (\d+)/.exec(all[0].text)?.[1] ?? /Count: (\d+)/.exec(await (await fetch(base)).text())[1])
    const next = new RegExp(`Count: ${current + 1}<`)
    const startedAt = performance.now()
    await click(all[0], all[0].button)
    await Promise.all(all.map(s => until(s, next)))
    times.push(performance.now() - startedAt)
  }
  const perChange = (all.reduce((sum, s) => sum + s.bytes, 0) - bytesBefore) / 5 / all.length
  times.sort((a, b) => a - b)
  console.log(
    `${size} sessions: change reaches all in median ${times[2].toFixed(0)} ms (min ${times[0].toFixed(0)}, max ${times[4].toFixed(0)}); ` +
      `${perChange.toFixed(0)} B per session per change; rss ${memory.rssMB} MB, heap ${memory.heapMB} MB ` +
      `(${((memory.heapMB - base0.heapMB) * 1000 / size).toFixed(0)} KB heap per session)`,
  )
}
for (const s of all) s.controller.abort()
process.exit(0)
