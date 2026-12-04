import type { Html } from 'effect/ui/html'

import { Badge } from '@/crease/ui/badge'
import { Button, ButtonLink } from '@/crease/ui/button'

import type { User } from './auth'
import { type Status, statusLabel } from './catalog/domain'

/* Page chrome shared by the admin pages. */

export const header = <Msg>(h: Html.H<Msg>, user: User) =>
  h.header
    .attr('id', 'page-header')
    .class('flex flex-wrap items-center justify-between gap-3 border-b bg-background px-4 py-3 sm:px-6')
    .children(
      h.a.attr('href', '/products').class('flex items-center gap-2 text-base font-semibold').children(
        h.span
          .class('flex size-7 items-center justify-center rounded-md bg-primary text-sm text-primary-foreground')
          .children('C'),
        'Catalog admin',
      ),
      h.div.class('flex items-center gap-2 text-sm text-muted-foreground').children(
        h.span.children(user.name),
        Badge(h, { variant: user.role === 'editor' ? 'default' : 'secondary', children: [user.role] }),
        // A plain form post: signing out is a navigation, not an event.
        h.form.attrs({ method: 'post', action: '/logout' }).children(
          Button(h, { type: 'submit', variant: 'ghost', size: 'sm' }).children('Sign out'),
        ),
      ),
    )

const statusVariant = { active: 'default', draft: 'outline', archived: 'secondary' } as const

export const statusBadge = <Msg>(h: Html.H<Msg>, status: Status) =>
  Badge(h, { variant: statusVariant[status], children: [statusLabel[status]] })

/** A link that looks like a button. */
export const linkButton = <Msg>(
  h: Html.H<Msg>,
  config: Readonly<{ href: string; label: string; variant?: 'default' | 'outline' | 'ghost'; size?: 'sm' | 'default' }>,
) => ButtonLink(h, { href: config.href, variant: config.variant ?? 'default', size: config.size ?? 'default' }).children(config.label)

export const formatDate = (millis: number): string =>
  new Date(millis).toISOString().slice(0, 16).replace('T', ' ')
