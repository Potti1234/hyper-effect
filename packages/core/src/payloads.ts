/* What the browser may post, checked before anything reaches a handler.

   The browser posts three kinds of messages: an element event
   (`{n, e, p}`), a mount's result (`{m, r}`) and a document or window
   listener's event (`{l, p}`). An element event's payload must have the
   shape Effect UI's BrowserHost builds for that event (Html.Events); one
   that does not is dropped. Only events the element has a handler for
   reach the renderer (the host checks), so a page cannot invent events.

   Mount results have no schema in Effect UI 4.2 (upstream ask): they are
   bounded JSON, and the view's map turns them into Messages. */
import type * as RemoteHost from './remote-host.ts'

type Check = (value: unknown) => boolean

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isString: Check = value => typeof value === 'string'
const isNumber: Check = value => typeof value === 'number' && Number.isFinite(value)
const isBoolean: Check = value => typeof value === 'boolean'
const isNullableNumber: Check = value => value === null || isNumber(value)
const isFile: Check = value => typeof File !== 'undefined' && value instanceof File
const isFiles: Check = value => Array.isArray(value) && value.every(isFile)
const isStringRecord: Check = value => isRecord(value) && Object.values(value).every(isString)
const isEntries: Check = value =>
  Array.isArray(value) && value.every(entry => Array.isArray(entry) && entry.length === 2 && isString(entry[0]) && isString(entry[1]))
const isOpenState: Check = value => value === 'open' || value === 'closed'

/** A struct check: every listed field present with its check. Optional
    fields (`?` suffix) may be missing. */
const struct =
  (fields: Readonly<Record<string, Check>>): Check =>
  value => {
    if (!isRecord(value)) return false
    for (const [name, check] of Object.entries(fields)) {
      const optional = name.endsWith('?')
      const key = optional ? name.slice(0, -1) : name
      if (!(key in value)) {
        if (optional) continue
        return false
      }
      if (!check(value[key])) return false
    }
    // Fields a later BrowserHost may add: plain JSON only.
    for (const [key, extra] of Object.entries(value)) {
      if (!(key in fields) && !(`${key}?` in fields) && !isJson(extra, 2)) return false
    }
    return true
  }

const selection = { selectionStart: isNullableNumber, selectionEnd: isNullableNumber }
const modifiers = { shift: isBoolean, ctrl: isBoolean, alt: isBoolean, meta: isBoolean }

const pointer = struct({
  button: isNumber,
  x: isNumber,
  y: isNumber,
  ...modifiers,
  pointerId: isNumber,
  pointerType: isString,
})
const key = struct({
  key: isString,
  code: isString,
  ...modifiers,
  composing: isBoolean,
  repeat: isBoolean,
  editable: isBoolean,
  ...selection,
})
// `input`/`change` on an input carry `checked` and `files`; on a textarea or
// select they do not.
const value = struct({
  value: isString,
  composing: isBoolean,
  inputType: isString,
  ...selection,
  'checked?': isBoolean,
  'files?': isFiles,
})
const empty = struct({})
const box = { x: isNumber, y: isNumber, width: isNumber, height: isNumber }

const BY_EVENT: Readonly<Record<string, Check>> = {
  click: pointer,
  dblclick: pointer,
  contextmenu: pointer,
  mousedown: pointer,
  mouseup: pointer,
  pointerdown: pointer,
  pointermove: pointer,
  pointerup: pointer,
  pointercancel: pointer,
  pointerenter: pointer,
  pointerleave: pointer,
  keydown: key,
  keyup: key,
  focus: struct({ focusVisible: isBoolean }),
  blur: struct({ disabled: isBoolean }),
  focusin: struct({ within: isBoolean }),
  focusout: struct({ within: isBoolean, disabled: isBoolean }),
  scroll: struct({ top: isNumber, left: isNumber }),
  dragstart: empty,
  dragend: struct({ dropped: isBoolean }),
  dragenter: empty,
  dragleave: empty,
  dragover: struct(box),
  drop: struct({ data: isStringRecord, files: isFiles, ...box }),
  toggle: struct({ open: isBoolean, 'newState?': isOpenState, 'oldState?': isOpenState }),
  paste: struct({ text: isString, files: isFiles }),
  input: value,
  change: value,
  compositionend: struct({ value: isString }),
  selectionchange: struct(selection),
  submit: struct({ fields: isStringRecord, entries: isEntries }),
  reset: empty,
  close: struct({ returnValue: isString }),
  cancel: struct({ cancelable: isBoolean }),
  load: empty,
  error: empty,
  slotchange: empty,
}

/** Plain JSON, at most `depth` levels deep: for custom events and the
    results of mounts. */
const isJson = (value: unknown, depth = 8): boolean => {
  if (value === null || isString(value) || isNumber(value) || isBoolean(value)) return true
  if (depth === 0) return false
  if (Array.isArray(value)) return value.every(item => isJson(item, depth - 1))
  if (isRecord(value)) return Object.values(value).every(item => isJson(item, depth - 1))
  return false
}

const isId: Check = value => Number.isSafeInteger(value) && (value as number) > 0

/** Whether a posted message may reach the session. */
export const valid = (message: RemoteHost.Inbound): boolean => {
  if ('n' in message) {
    if (!isId(message.n) || !isString(message.e)) return false
    const check = BY_EVENT[message.e]
    return check === undefined ? isJson(message.p) : check(message.p)
  }
  if ('m' in message) return isId(message.m) && isJson(message.r)
  if ('l' in message) return isId(message.l) && isJson(message.p)
  return false
}
