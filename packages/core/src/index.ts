/* @hyper-effect/core: Effect UI pages whose renderer runs on the server,
   one per open page, driven by Datastar.

   import * as Hyper from '@hyper-effect/core'
   HttpRouter.serve(Hyper.layer(page, { path: '/' }))

   The browser half is @hyper-effect/core/client; HTTP test helpers are in
   @hyper-effect/core/testing. */

export { clientPath, DATASTAR_PATH, layer, metricsRoutes, nodeOfPath, pageRoutes, serveDatastar, servedPage, StylesheetChanges, type Limits, type Options, type PageRoute, type RequestContext } from './server.ts'
export { type HostedPage, PageConflict, PageHost, PageOwner, pageHost } from './page-host.ts'
export { type AnyPage, Navigation, type Page, page, PageContext, PageNotFound, PageRedirect, type PageRequest, type PageServices, LoadUrl, PushUrl, ReplaceUrl } from './page.ts'
export type { ClientOptions } from './client-build.ts'
export type { ContentSecurityPolicy, Secret } from './security.ts'
export { secretFromEnvironment } from './security.ts'
export { fileStore } from './file-store.ts'
export { sqlStore, type SqlStoreOptions } from './sql-store.ts'
export { memoizeLast, sampleLatest } from './streams.ts'
export { type Needs, provided } from './layers.ts'
