import { statusLabel } from '#app/domain'
import type { BlockContent } from '#app/extensions'

import type { Pinned } from './pins.ts'

/** Keep the member's pin order, including pinned issues that are closed. */
export const pinnedBlock = (pinned: ReadonlyArray<Pinned>): BlockContent => ({
  _tag: 'List',
  items: pinned.map(({ issue }) => ({
    label: `${issue.identifier} ${issue.title}`,
    detail: statusLabel[issue.status],
    href: `/issue/${issue.identifier}`,
  })),
  empty: 'No pinned issues yet. Pin an issue from its issue page.',
})
