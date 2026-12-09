import { NodeHttpServer, NodeRuntime, NodeServices } from '@effect/platform-node'
import { Effect, Layer, Redacted } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import * as Hyper from '@hyper-effect/core'
import * as Jellyware from '@hyper-effect/jellyware'

import * as Agent from '@/app/agent'
import * as Auth from '@/app/auth'
import * as Commands from '@/app/commands'
import * as AppBlocks from '@/app/dashboards/app-blocks'
import * as Dashboards from '@/app/dashboards/page'
import * as DashboardStore from '@/app/dashboards/store'
import { importRules } from '@/app/extension-rules'
import { remoteServices } from '@/app/remote'
import * as Extensions from '@/app/extensions'
import * as IssuePage from '@/app/issue/page'
import * as Issues from '@/app/issues/page'
import * as Store from '@/app/store'
import * as Styles from '@/app/styles'
import * as Workshop from '@/app/workshop/page'

/* The server: the app's own pages, plain routes for sign-in and static
   files, and the extensions in `extensions/`, loaded while it runs. Each
   extension may add pages (through the page host) and sidebar entries
   (through Contributions); see src/app/extensions.ts for what it may use.

   Environment:
   - PORT (default 4200)
   - APP_SECRET signs the sign-in cookie; HYPER_SNAPSHOT_SECRET seals session
     snapshots; JELLYWARE_SECRETS_KEY encrypts extensions' secret settings.
     All have development values in the source: set them everywhere else.
   - JELLYWARE_WATCH=0 turns off reloading extensions when their files
     change (on by default).
   - JELLYWARE_AGENT=script replaces pi with a scripted agent (browser
     checks); see src/app/agent.ts for pi's settings.
   - JELLYWARE_ISOLATION=0 runs extensions in this process instead of one
     process each (on by default). */

const port = Number(process.env['PORT'] ?? 4200)
const publicFile = (path: string) => fileURLToPath(new URL(`../public/${path}`, import.meta.url))

const page = Extensions.pageOptions

const appDirectory = fileURLToPath(new URL('..', import.meta.url))
const extensionsDirectory = join(appDirectory, 'extensions')
const workDirectory = join(appDirectory, '.jellyware')
const dataDirectory = join(workDirectory, 'data')
const dashboardsDirectory = join(workDirectory, 'dashboards')

/** Where extensions run: the page host, the sidebar entries and the
 *  stylesheet, shared by the app's pages and the extensions (one instance
 *  of each per server). */
const Host = Layer.mergeAll(
  Hyper.pageHost,
  // Commands that name roles are checked against the member's role.
  Jellyware.Contributions.make({ rolesOf: Extensions.rolesOf }),
  // Rebuilds the CSS for classes extensions add, and moves open pages to it.
  Styles.layer({ appDirectory, extensionsDirectory, watchSources: process.env['NODE_ENV'] !== 'production' }),
)

const Loaded = Jellyware.layer({
  directory: extensionsDirectory,
  requires: Extensions.requires,
  watch: process.env['JELLYWARE_WATCH'] !== '0',
  // Each extension's own database (tables from its migrations).
  dataDirectory,
  // Path aliases for extensions' islands (their browser code).
  islandTsconfig: join(appDirectory, 'tsconfig.json'),
  // Encrypts secret settings at rest.
  secretKey: Redacted.make(Hyper.secretFromEnvironment('JELLYWARE_SECRETS_KEY', 'dev-secrets-key, set JELLYWARE_SECRETS_KEY')),
  // Every extension in a process of its own, reaching the app through
  // src/app/remote.ts only.
  ...(process.env['JELLYWARE_ISOLATION'] === '0'
    ? {}
    : {
        isolation: {
          bundleDirectory: join(workDirectory, 'bundles'),
          services: remoteServices,
          servicesModule: fileURLToPath(new URL('./app/remote.ts', import.meta.url)),
          tsconfig: join(appDirectory, 'tsconfig.json'),
          // Extensions' pages load the app's client, built here.
          ...(page.client === undefined ? {} : { pageClient: { client: page.client } }),
          identify: request => Effect.succeed(Auth.signedInUser(request.cookies)),
          // Its own key for sealing its pages' session snapshots: derived,
          // so the process never holds the server's.
          environment: (id: string) => ({
            HYPER_SNAPSHOT_SECRET: createHash('sha256')
              .update(`jellyware extension ${id}\0${Hyper.secretFromEnvironment('HYPER_SNAPSHOT_SECRET', 'dev-snapshot-secret, set HYPER_SNAPSHOT_SECRET')}`)
              .digest('base64url'),
          }),
        },
      }),
}).pipe(
  // The graph sees the app's services, so extensions can require them.
  Layer.provide(Jellyware.graph),
)

/** Changes by prompt: the agent works on a copy of extensions/ and says
 *  which extensions it changed; the import rules, the typecheck and the
 *  extensions' own tests decide what may go live, an administrator reads
 *  the diff and approves it, and the loader builds it (/extensions). */
const Changes = Jellyware.changesLayer({
  extensionsDirectory,
  workDirectory,
  agent:
    process.env['JELLYWARE_AGENT'] === 'script'
      ? Agent.scriptAgent
      : Agent.piAgent({ appDirectory, repository: join(appDirectory, '..', '..'), agentDirectory: join(workDirectory, 'pi-agent') }),
  checks: [
    Jellyware.importCheck(importRules),
    // New migrations replayed on a copy of the extension's database first.
    Jellyware.migrationsCheck(dataDirectory),
    Jellyware.typecheckCheck({ appDirectory, workDirectory }),
    Jellyware.testsCheck({ appDirectory, workDirectory }),
  ],
  protectedDirectories: [join(appDirectory, 'src')],
  review: true,
  // Up to three runs work at a time; a long one does not hold up the rest.
  concurrency: 3,
  // The agent's answer ends with `Changed: <ids>`, compared with the files.
  declaredChanges: true,
  // What the app has now, for the agent: pages, slots, commands, settings.
  guide: Jellyware.guide({
    appPages: [
      { name: Issues.page.name, paths: ['/team/:team', ...Issues.paths] },
      { name: IssuePage.page.name, paths: ['/issue/:identifier'] },
      { name: Workshop.page.name, paths: [Workshop.PATH, ...Workshop.PATHS] },
      { name: null, paths: ['/', '/login', '/logout', '/styles.css'] },
    ],
    slots: Extensions.slotsForGuide,
  }),
}).pipe(Layer.provideMerge(Loaded))

const Routes = Layer.mergeAll(
  // Resting on a link to another page prefetches it (no session until followed).
  Hyper.layer(Issues.page, { ...page, path: '/team/:team', paths: Issues.paths, prefetch: ['/issue/*'] }),
  Hyper.layer(IssuePage.page, { ...page, path: '/issue/:identifier', prefetch: ['/team/*', '/my-issues', '/issues'] }),
  Hyper.layer(Workshop.page, { ...page, path: Workshop.PATH, paths: Workshop.PATHS }),
  // Dashboards: blocks from the app and its extensions; resting on another
  // dashboard's tab prefetches it, rendered with its blocks' content.
  Hyper.layer(Dashboards.page, { ...page, path: Dashboards.PATH, paths: Dashboards.PATHS, prefetch: ['/dashboards/*'] }),
  HttpRouter.add('GET', '/', HttpServerResponse.redirect('/team/ENG', { status: 303 })),
  Auth.routes,
  // Rebuilt while the server runs (src/app/styles.ts): never from a cache.
  HttpRouter.add(
    'GET',
    '/styles.css',
    HttpServerResponse.file(publicFile('styles.css'), { contentType: 'text/css', headers: { 'cache-control': 'no-cache' } }),
  ),
  // Extensions' own islands, each in a sandboxed frame without network.
  Layer.unwrap(
    Effect.map(Jellyware.Extensions, extensions =>
      Layer.mergeAll(
        Jellyware.frameRoute({ codeOf: extensions.islandCode, stylesheets: ['/styles.css'] }),
        // A page reports an island that failed; the workshop shows it.
        Jellyware.errorRoute({ codeOf: extensions.islandCode, report: extensions.reportIslandError }),
      ),
    ),
  ),
).pipe(
  // The Commands the pages issue: the issues' (they run extensions' commands
  // too) and the workshop's.
  Layer.provide(Layer.mergeAll(Commands.layer, Workshop.commands)),
  // The app's own dashboard blocks, registered like an extension's.
  Layer.provideMerge(AppBlocks.layer),
  Layer.provideMerge(Changes),
  Layer.provideMerge(Host),
)

HttpRouter.serve(Routes).pipe(
  Layer.provide([
    Store.layer,
    // Dashboards and members' unsaved drafts, on disk.
    DashboardStore.layer(dashboardsDirectory),
    // Session snapshots on disk: restart the server and open pages carry on,
    // and a page swapped for a new version of its extension restores them.
    Hyper.fileStore('.hyper-sessions'),
  ]),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeHttpServer.layer(createServer, { port })),
  Layer.launch,
  NodeRuntime.runMain,
)
