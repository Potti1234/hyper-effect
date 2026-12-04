/* The prototype server: one Effect UI renderer per session on a RemoteHost,
   Datastar's SSE stream to the page, and state shared by every session.

     GET  /                page: a new session, rendered on the server
     GET  /s/:id/stream    Datastar SSE: patches and commands
     POST /s/:id/event     events, mount results, listener events (JSON array)
     GET  /stats           per-session flush counts and timings
     GET  /stats/server    sessions and memory
     GET  /debug/drop/:id  ends the session's stream (tests reconnecting)
     GET  /debug/forget/:id  loses the session (tests a server restart) */
import { readFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'

import { Effect } from 'effect'

import { DATASTAR_SOURCE } from '../../../packages/core/src/datastar-bundle.ts'
import { App, type AppEvents, type Shared } from './app.ts'
import { Kitchen } from './kitchen.ts'
import type * as RemoteHost from './remote-host.ts'
import * as Session from './session.ts'

const PORT = Number(process.env['PORT'] ?? 4310)
/** Simulated one-way network delay, applied to posts and to stream writes. */
const LATENCY_MS = Number(process.env['LATENCY_MS'] ?? 0)
/** Logs every patch's size and target. */
const LOG_PATCHES = process.env['LOG_PATCHES'] === '1'
const delayed = (f: () => void): void => {
  if (LATENCY_MS === 0) f()
  else setTimeout(f, LATENCY_MS)
}
/** After the microtasks and the renderer's scheduled work. */
const settled = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
/** Read per request, so a client rebuild needs no restart. */
const client = (): string => readFileSync(new URL('../dist/client.js', import.meta.url), 'utf8')
const STYLES = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

// ---------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------

let shared: Shared = { count: 0, fruit: 'Banana', notes: [], tabs: 0 }

const publish = (next: Shared): void => {
  shared = next
  for (const session of sessions.values()) if (session.page === 'app') session.live.setProps(shared)
}

const apply = (event: AppEvents): void => {
  switch (event._tag) {
    case 'Incremented':
      return publish({ ...shared, count: shared.count + 1 })
    case 'ChoseFruit':
      return publish({ ...shared, fruit: event.value })
    case 'AddedNote':
      return publish({ ...shared, notes: [...shared.notes, event.text] })
  }
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

interface Session {
  readonly id: string
  readonly page: 'app' | 'kitchen'
  readonly posted: Record<string, number>
  live: Session.Session<any>
  stream: ServerResponse | undefined
  idle: ReturnType<typeof setTimeout> | undefined
  readonly eventMs: Array<number>
}

const sessions = new Map<string, Session>()

const start = (page: Session['page'], id: string, from?: { state: Session.State; position: number }) =>
  Effect.runPromise(
    page === 'app'
      ? Session.make<Shared, never>(App as never, id, { props: shared, ...from, onEvent: event => apply(event as AppEvents) })
      : Session.make<{}, never>(Kitchen as never, id, { props: {}, ...from }),
  )

const open = async (page: Session['page'], id: string = randomUUID(), from?: { state: Session.State; position: number }): Promise<Session> => {
  const session: Session = {
    id,
    page,
    posted: {},
    live: await start(page, id, from),
    stream: undefined,
    idle: undefined,
    eventMs: [],
  }
  sessions.set(id, session)
  listen(session)
  closeWhenIdle(session)
  return session
}

const listen = (session: Session): void =>
  session.live.onFlush(flush => {
    const stream = session.stream
    if (stream === undefined) return
    delayed(() => {
      for (const each of flush.patches) stream.write(patch(each.html, each.selector))
      if (flush.attributes.length > 0) stream.write(`event: datastar-eui-attrs
data: attrs ${JSON.stringify(flush.attributes)}

`)
      if (LOG_PATCHES) {
        for (const each of flush.patches) console.log(`patch ${each.html.length} B ${each.selector ?? '(by id)'} ${each.html.slice(0, 90)}`)
        for (const each of flush.attributes) console.log(`attrs ${JSON.stringify(each).length} B #${each.n}`)
      }
      stream.write(commands(flush.commands, flush.ack))
    })
  })

/** A restart, for one session: snapshot, close, start again from the
    snapshot under the same id. The open stream ends; the page reconnects. */
const restart = async (session: Session): Promise<void> => {
  const snapshot = JSON.parse(JSON.stringify(session.live.snapshot())) as { state: Session.State; position: number }
  await Effect.runPromise(session.live.close)
  session.stream?.destroy()
  session.stream = undefined
  session.live = await start(session.page, session.id, snapshot)
  listen(session)
}

const closeWhenIdle = (session: Session): void => {
  clearTimeout(session.idle)
  session.idle = setTimeout(() => {
    sessions.delete(session.id)
    void Effect.runPromise(session.live.close)
  }, 30_000)
}

const connectedTabs = (): number => [...sessions.values()].filter(s => s.stream !== undefined).length

// ---------------------------------------------------------------------------
// Datastar SSE
// ---------------------------------------------------------------------------

const patch = (html: string, selector?: string): string =>
  `event: datastar-patch-elements\n${selector === undefined ? '' : `data: selector ${selector}\ndata: mode outer\n`}${html
    .split('\n')
    .map(line => `data: elements ${line}`)
    .join('\n')}\n\n`

const commands = (list: ReadonlyArray<RemoteHost.Command>, ack: number): string =>
  `event: datastar-eui-commands\ndata: ack ${ack}\ndata: commands ${JSON.stringify(list)}\n\n`

const page = (session: Session, html: string): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="eui-endpoint" content="/s/${session.id}/event">
    <title>Effect UI on hyper-effect</title>
    <style>${STYLES}</style>
    <script type="module" src="/datastar.js"></script>
    <script type="module" src="/client.js"></script>
  </head>
  <body>
    <div hidden data-init="@get('/s/${session.id}/stream', {openWhenHidden: true})"></div>
    ${html}
  </body>
</html>`

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const readBody = (request: import('node:http').IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => (body += chunk))
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  try {
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/kitchen')) {
      const session = await open(url.pathname === '/' ? 'app' : 'kitchen')
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return response.end(page(session, session.live.html()))
    }
    if (url.pathname === '/datastar.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' })
      return response.end(DATASTAR_SOURCE)
    }
    if (url.pathname === '/client.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' })
      return response.end(client())
    }
    if (url.pathname === '/stats/server') {
      // With --expose-gc, measure live memory, not garbage.
      ;(globalThis as { gc?: () => void }).gc?.()
      const memory = process.memoryUsage()
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(
        JSON.stringify({
          sessions: sessions.size,
          connected: connectedTabs(),
          rssMB: Math.round(memory.rss / 1e6),
          heapMB: Math.round(memory.heapUsed / 1e6),
        }),
      )
    }
    if (url.pathname === '/stats') {
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(
        JSON.stringify(
          [...sessions.values()].map(s => ({
            id: s.id,
            page: s.page,
            connected: s.stream !== undefined,
            posted: s.posted,
            ...s.live.retained(),
            eventMs: s.eventMs.slice(-20).map(ms => Math.round(ms * 100) / 100),
          })),
          null,
          2,
        ),
      )
    }
    // Test hook: end a session's stream, as a network drop would.
    const drop = /^\/debug\/drop\/([^/]+)$/.exec(url.pathname)
    if (drop !== null) {
      const dropped = sessions.get(drop[1]!)
      dropped?.stream?.destroy()
      response.writeHead(dropped === undefined ? 404 : 204)
      return response.end()
    }
    // Test hook: restart a session from its snapshot.
    const restartMatch = /^\/debug\/restart\/([^/]+)$/.exec(url.pathname)
    if (restartMatch !== null) {
      const restarted = sessions.get(restartMatch[1]!)
      if (restarted !== undefined) await restart(restarted)
      response.writeHead(restarted === undefined ? 404 : 204)
      return response.end()
    }
    // Test hook: lose a session, as a server restart would.
    const forget = /^\/debug\/forget\/([^/]+)$/.exec(url.pathname)
    if (forget !== null) {
      const forgotten = sessions.get(forget[1]!)
      if (forgotten !== undefined) {
        sessions.delete(forgotten.id)
        forgotten.stream?.destroy()
        void Effect.runPromise(forgotten.live.close)
      }
      response.writeHead(forgotten === undefined ? 404 : 204)
      return response.end()
    }
    const match = /^\/s\/([^/]+)\/(stream|event)$/.exec(url.pathname)
    const session = match === null ? undefined : sessions.get(match[1]!)
    if (match !== null && session === undefined) {
      // Session gone (idle timeout or restart): reload the page.
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      return response.end(`event: datastar-patch-elements\ndata: mode append\ndata: selector body\ndata: elements <div hidden data-init="location.reload()"></div>\n\n`)
    }
    if (session !== undefined && match![2] === 'stream') {
      clearTimeout(session.idle)
      session.stream?.end()
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      session.stream = response
      response.write(patch(session.live.html()))
      publish({ ...shared, tabs: connectedTabs() })
      request.on('close', () => {
        if (session.stream === response) session.stream = undefined
        closeWhenIdle(session)
        publish({ ...shared, tabs: connectedTabs() })
      })
      return
    }
    if (session !== undefined && match![2] === 'event' && request.method === 'POST') {
      const body = JSON.parse(await readBody(request)) as { readonly i: number; readonly b: ReadonlyArray<RemoteHost.Inbound> }
      const inbound = body.b
      for (const message of inbound) {
        const kind = 'e' in message ? message.e : 'm' in message ? 'mount result' : 'listener'
        session.posted[kind] = (session.posted[kind] ?? 0) + 1
      }
      await new Promise<void>(resolve => delayed(resolve))
      const startedAt = performance.now()
      await Effect.runPromise(session.live.receive(body))
      session.eventMs.push(performance.now() - startedAt)
      await new Promise<void>(resolve => delayed(resolve))
      response.writeHead(204)
      return response.end()
    }
    response.writeHead(404)
    response.end('not found')
  } catch (error) {
    console.error(error)
    if (!response.headersSent) response.writeHead(500)
    response.end(String(error))
  }
})

server.listen(PORT, () => console.log(`prototype on http://localhost:${PORT}`))
