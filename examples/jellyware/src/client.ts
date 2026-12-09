/* Jellyware's client bundle: hyper-effect's client, the kit, the list's
   local selection (J/K before the server answers) and the app's widgets,
   which any page renders with `chart` and `map` from src/app/widgets, and
   the dashboards' grid gestures (src/grid/TrackGrid). Each
   widget's component loads as its own chunk when a page shows it. The
   server builds this with esbuild when it starts; extensions' pages load it
   too. Extensions' own islands run in sandboxed frames: this bundle holds
   only the Mount that hosts the frame. */
import * as Kit from 'effect/ui/kit'

import { start } from '@hyper-effect/core/client'
import * as ExtensionIslands from '@hyper-effect/jellyware/island-host'

import * as Grid from '@/grid/TrackGrid'
import * as Selection from '#app/view/selection'
import * as Charts from '#app/widgets/chart-contract'
import * as Maps from '#app/widgets/map-contract'

start(Kit, Selection, Charts, Maps, ExtensionIslands, Grid)
