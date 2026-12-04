/* Linear's client bundle: hyper-effect's client, the kit, and the list's
   local selection (a Mount that answers J/K before the server does). The
   server builds it with esbuild when it starts. */
import * as Kit from 'effect/ui/kit'

import { start } from '@hyper-effect/core/client'
import * as Selection from '@/app/view/selection'

start(Kit, Selection)
