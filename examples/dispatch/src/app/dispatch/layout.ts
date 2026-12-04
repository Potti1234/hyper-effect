import { Effect, Stream } from 'effect'
import type { View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { PageContext, sampleLatest } from '@hyper-effect/core'
import { Badge } from '@/crease/ui/badge'
import { Button } from '@/crease/ui/button'

import { type Severity, type Status, severityLabel, statusLabel } from './domain'
import { PRESENCE_SAMPLE, Presence } from './store'

/* View helpers shared by the Dispatch pages. */

/** Presence is in every page, so its size multiplies by the number of pages:
 *  show a few names (yourself first) and a count. */
const SHOWN_ON_DUTY = 5

const shownOnDuty = (config: Readonly<{ me: string; online: ReadonlyArray<string> }>) => {
  const others = config.online.filter(name => name !== config.me)
  const me = config.online.includes(config.me) ? [config.me] : []
  return [...me, ...others].slice(0, SHOWN_ON_DUTY)
}

export const header = <Msg>(h: Html.H<Msg>, config: Readonly<{ me: string; online: ReadonlyArray<string> }>) =>
  h.header
    .class('flex flex-wrap items-center justify-between gap-3 border-b bg-background px-4 py-3 sm:px-6')
    .attr('id', 'page-header')
    .children(
      h.a.class('flex items-center gap-2 text-base font-semibold').attr('href', '/').children(
        h.span
          .class('flex size-7 items-center justify-center rounded-md bg-primary text-sm text-primary-foreground')
          .children('D'),
        'Dispatch',
      ),
      h.div.class('flex flex-wrap items-center gap-2 text-sm text-muted-foreground').children(
        h.span.class('hidden sm:inline').children('On duty:'),
        shownOnDuty(config).map(name =>
          Badge(h, { variant: name === config.me ? 'default' : 'secondary', children: [name] }).key(`on-duty-${name}`),
        ),
        config.online.length > SHOWN_ON_DUTY
          ? h.span.class('text-xs').children(`+${config.online.length - SHOWN_ON_DUTY} more`)
          : undefined,
        // A plain form post: signing out is a navigation, not an event.
        h.form.attrs({ method: 'post', action: '/logout' }).children(
          Button(h, { type: 'submit', variant: 'ghost', size: 'sm' }).children('Sign out'),
        ),
      ),
    )

/** Who is on duty, for a page that shows the header: while a browser is
 *  connected, the page's dispatcher is listed (joining is scoped to the
 *  inner stream, which ends when the connection does). */
export const onDuty = (me: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const page = yield* PageContext
      const presence = yield* Presence
      return page.connected.pipe(
        Stream.changes,
        Stream.switchMap(isConnected =>
          !isConnected
            ? Stream.empty
            : Stream.unwrap(
                presence.join(me).pipe(
                  Effect.as(
                    presence.online.pipe(
                      // A burst of joins (a shift starting) costs a few renders, not one each.
                      sampleLatest(PRESENCE_SAMPLE),
                    ),
                  ),
                ),
              ),
        ),
      )
    }),
  )

const severityVariant = {
  high: 'destructive',
  medium: 'secondary',
  low: 'outline',
} as const

export const severityBadge = <Msg>(h: Html.H<Msg>, severity: Severity) =>
  Badge(h, { variant: severityVariant[severity], children: [severityLabel[severity]] })

const statusClass: Readonly<Record<Status, string>> = {
  open: 'bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200',
  assigned: 'bg-sky-100 text-sky-900 dark:bg-sky-900/30 dark:text-sky-200',
  resolved: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-200',
}

export const statusBadge = <Msg>(h: Html.H<Msg>, status: Status) =>
  Badge(h, {
    variant: 'ghost',
    className: Html.classNames('border-0', statusClass[status]),
    children: [statusLabel[status]],
  })

export const sectionTitle = <Msg, R = never>(
  h: Html.H<Msg>,
  title: string,
  aside?: View.Input<Msg, R>,
) =>
  h.div
    .class('flex items-center justify-between gap-2')
    .children(h.h2.class('text-sm font-semibold').children(title), aside)
