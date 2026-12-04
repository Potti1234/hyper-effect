/* Restore: Effect UI's internal hydration state, without DOM adoption.

   `hydrating(state)` makes a mount start every instance from its entry in
   `state` instead of `init`. The remote host has no `hydration`, so nothing
   is adopted: the host builds fresh nodes from the restored Models.
   Upstream ask: a public restore. effect's exports map hides internals, so
   the file is resolved next to `effect/ui`.

   On its own so a bundler can replace it: a bundle can't resolve the file
   at run time, so it loads this module with a static import of the file
   instead (see jellyware's `isolation/parent.ts`). */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Renderer } from 'effect/ui'

export const hydrating: (state: Renderer.State) => unknown = (
  (await import(
    pathToFileURL(join(dirname(createRequire(import.meta.url).resolve('effect/ui')), 'internal', 'hydrateRun.js')).href
  )) as { hydrating: (state: Renderer.State) => unknown }
).hydrating
