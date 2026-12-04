/* Dispatch's client bundle: hyper-effect's client, the kit and the crease
   map's mount. The server builds it with esbuild when it starts; MapLibre
   is split off and loads when a map mounts. */
import * as Kit from 'effect/ui/kit'

import { start } from '@hyper-effect/core/client'
import * as Map from '@/crease/behaviors/map'

start(Kit, Map)
