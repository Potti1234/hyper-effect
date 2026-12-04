/* The default client entry: every kit component's mounts, then the client.
   Apps with mounts of their own, or that want a smaller bundle, write their
   own entry the same way. */
import * as Kit from 'effect/ui/kit'

import { start } from './index.ts'

start(Kit)
