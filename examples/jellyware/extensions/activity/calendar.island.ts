import { runIsland } from '@hyper-effect/jellyware/island'

import { CalendarGrid } from './calendar.ts'
import { Calendar } from './contract.ts'

/* The calendar island's entry, bundled for its frame (extension.json's
   "islands"). */

runIsland(Calendar, CalendarGrid)
