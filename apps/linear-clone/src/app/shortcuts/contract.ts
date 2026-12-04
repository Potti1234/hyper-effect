import { Schema as S } from 'effect'
import { HtmlSubscription } from 'effect/ui/html'
import type { HtmlKeyboard } from 'effect/ui/html'

/* The app's keyboard shortcuts, shared by the list and issue pages.

   One document `keydown` Subscription (Effect UI's `keySequences`): the
   browser matches each press against the table and posts only a matching
   row's Message. The pages decide what a shortcut means in update. Mod+Enter
   belongs to the form it submits: each form handles it on its own element. */

export const Shortcut = S.Literals([
  'create',
  'down',
  'up',
  'open',
  'status',
  'priority',
  'assignee',
  'labels',
  'search',
  'palette',
  'escape',
  'goMyIssues',
  'goEngineering',
  'goDesign',
  'toggleLayout',
  'help',
])
export type Shortcut = typeof Shortcut.Type

type Row<Message> = HtmlKeyboard.Shortcut<Message> | HtmlKeyboard.Sequence<Message>

/** The table. List keys are off while an overlay (picker, dialog) is open;
 *  Escape and Mod+K also work while typing. With `localSelection`, J/K and
 *  the arrows are left to the list's own Mount (`view/selection.ts`). */
export const shortcuts = <Message>(
  hasOverlay: boolean,
  pressed: (shortcut: Shortcut) => Message,
  localSelection = false,
) => {
  const list = (key: string, shortcut: Shortcut): ReadonlyArray<Row<Message>> =>
    hasOverlay ? [] : [{ key, message: pressed(shortcut) }]
  const sequence = (keys: readonly [string, string], shortcut: Shortcut): ReadonlyArray<Row<Message>> =>
    hasOverlay ? [] : [{ keys, message: pressed(shortcut) }]
  const rows: ReadonlyArray<Row<Message>> = [
    ...list('c', 'create'),
    ...(localSelection
      ? []
      : [...list('j', 'down'), ...list('k', 'up'), ...list('ArrowDown', 'down'), ...list('ArrowUp', 'up')]),
    ...list('Enter', 'open'),
    ...list('s', 'status'),
    ...list('p', 'priority'),
    ...list('a', 'assignee'),
    ...list('l', 'labels'),
    ...list('/', 'search'),
    ...sequence(['g', 'm'], 'goMyIssues'),
    ...sequence(['g', 'e'], 'goEngineering'),
    ...sequence(['g', 'd'], 'goDesign'),
    { key: 'b', mod: true, message: pressed('toggleLayout') },
    ...list('?', 'help'),
    { key: 'k', mod: true, whileTyping: true, message: pressed('palette') },
    { key: 'Escape', whileTyping: true, message: pressed('escape') },
  ]
  return HtmlSubscription.keySequences(rows)
}
