/* The page around the session: navigation within a session, soft
   navigation between pages, stylesheet changes, and what the server's
   navigation answers ask for. Ported from the inline script of the Foldkit
   version.

   The control element (`#hyper-control`) carries the session's endpoint,
   the paths the page serves (`data-hyper-paths`, when it has onUrlChange)
   and the soft navigation patterns (`data-hyper-soft`). */

export type PageCommand =
  | { readonly op: 'load'; readonly url: string }
  | { readonly op: 'pushUrl'; readonly url: string }
  | { readonly op: 'replaceUrl'; readonly url: string }

const NAVIGATE_PATH = '/nav'

const sameOrigin = (url: string): boolean => {
  try {
    return new URL(url, location.href).origin === location.origin
  } catch {
    return false
  }
}

const patternMatches = (pattern: string, pathname: string): boolean => {
  const parts = pathname.split('/').filter(part => part !== '')
  const patternParts = pattern.split('/').filter(part => part !== '')
  return patternParts.length === parts.length && patternParts.every((part, index) => part.startsWith(':') || part === parts[index])
}

/** Patterns as speculation rules write them: `*` stands for any text. */
const wildcardMatches = (pattern: string, path: string): boolean => {
  const parts = pattern.split('*')
  if (parts.length === 1) return path === pattern
  if (!path.startsWith(parts[0]!)) return false
  let at = parts[0]!.length
  for (const part of parts.slice(1, -1)) {
    const found = path.indexOf(part, at)
    if (found === -1) return false
    at = found + part.length
  }
  const last = parts[parts.length - 1]!
  return path.length - last.length >= at && path.endsWith(last)
}

/* A page's head without its style elements (only real tags, and only in
   the head). Their nonce is not this document's, and this page has the
   same client styles already. */
const STYLE_OPEN = '<' + 'style'
const STYLE_CLOSE = '</' + 'style>'
const withoutStyles = (html: string): string => {
  const bodyAt = html.indexOf('<body')
  const head = bodyAt === -1 ? html : html.slice(0, bodyAt)
  let out = ''
  let at = 0
  for (;;) {
    const start = head.indexOf(STYLE_OPEN, at)
    if (start === -1) break
    const next = head.charAt(start + 6)
    if (next !== ' ' && next !== '>') {
      out += head.slice(at, start + 6)
      at = start + 6
      continue
    }
    const end = head.indexOf(STYLE_CLOSE, start)
    if (end === -1) break
    out += head.slice(at, start)
    at = end + 8
  }
  return out + head.slice(at) + (bodyAt === -1 ? '' : html.slice(bodyAt))
}

export const installPage = (controlId: string) => {
  const control = () => document.getElementById(controlId)

  /** Opens the page's stream: the server leaves that to the client, so an
   *  open stream means the page's events are handled. */
  const connect = (): void => {
    // As Datastar did with the server's `data-init`: once the page has loaded.
    if (document.readyState !== 'complete') {
      window.addEventListener('load', () => setTimeout(connect, 0), { once: true })
      return
    }
    const element = control()
    const stream = element?.getAttribute('data-hyper-stream')
    if (element == null || stream == null || element.hasAttribute('data-init')) return
    // `retry: 'error'`: a server that is starting answers 503 until its
    // routes are in place (and a busy one 429 or 503); try again then too,
    // not only when the connection fails.
    element.setAttribute('data-init', `@get(${JSON.stringify(stream)}, {requestCancellation: 'cleanup', retry: 'error'})`)
  }

  const inSession = (url: URL): boolean => {
    const paths = control()?.getAttribute('data-hyper-paths')
    if (!paths || url.origin !== location.origin) return false
    return (JSON.parse(paths) as ReadonlyArray<string>).some(pattern => patternMatches(pattern, url.pathname))
  }

  // Navigation within the session (onUrlChange): links to URLs the page
  // serves are taken on mousedown (the server starts before the click ends),
  // the address bar follows on click, and back/forward post the URL again.
  const navigateInSession = (url: URL): void => {
    const endpoint = control()?.getAttribute('data-hyper-endpoint')
    if (!endpoint) {
      location.assign(url.href)
      return
    }
    fetch(endpoint + NAVIGATE_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Datastar-Request': 'true', 'Content-Type': 'application/json' },
      body: JSON.stringify({ u: url.pathname + url.search }),
    })
      .then(async response => {
        if (response.status === 204) return
        const answer = (response.status === 200 ? await response.json() : {}) as { load?: unknown }
        location.assign(typeof answer.load === 'string' ? answer.load : url.href)
      })
      .catch(() => location.assign(url.href))
  }

  // Moving to another page without a page load (softNavigation).
  const softPatterns = (): ReadonlyArray<string> => {
    try {
      return JSON.parse(control()?.getAttribute('data-hyper-soft') ?? '[]')
    } catch {
      return []
    }
  }
  const isSoft = (url: URL): boolean =>
    url.origin === location.origin && softPatterns().some(pattern => wildcardMatches(pattern, url.pathname))

  let softLoading: object | null = null
  const softLoad = (url: URL, push: boolean): void => {
    const loading = {}
    softLoading = loading
    fetch(url.href, { credentials: 'same-origin', headers: { Accept: 'text/html' } })
      .then(async response => {
        const type = response.headers.get('content-type') ?? ''
        if (!response.ok || !type.includes('text/html') || new URL(response.url).origin !== location.origin) {
          throw new Error('not a page')
        }
        const next = new DOMParser().parseFromString(withoutStyles(await response.text()), 'text/html')
        if (!next.getElementById(controlId)) throw new Error('not a hyper-effect page')
        if (softLoading !== loading) return
        // Its stylesheets first, so the new body never shows unstyled.
        const sheets = [...next.querySelectorAll('link[rel="stylesheet"]')].filter(
          link => !document.querySelector(`link[rel="stylesheet"][href="${CSS.escape(link.getAttribute('href') ?? '')}"]`),
        )
        await Promise.all(
          sheets.map(
            link =>
              new Promise(resolve => {
                const copy = document.createElement('link')
                copy.rel = 'stylesheet'
                copy.href = link.getAttribute('href') ?? ''
                copy.onload = copy.onerror = resolve
                document.head.append(copy)
              }),
          ),
        )
        for (const script of next.querySelectorAll('script[type="module"][src]')) {
          const src = script.getAttribute('src') ?? ''
          if (!document.querySelector(`script[src="${CSS.escape(src)}"]`)) {
            const copy = document.createElement('script')
            copy.type = 'module'
            copy.src = src
            document.head.append(copy)
          }
        }
        if (softLoading !== loading) return
        const target = new URL(response.url)
        if (push) history.pushState(null, '', target.pathname + target.search + url.hash)
        document.title = next.title
        // The old body goes, with its control element and its stream.
        document.body.replaceChildren(...[...next.body.childNodes].map(node => document.adoptNode(node)))
        connect()
        window.scrollTo(0, 0)
      })
      .catch(() => {
        if (softLoading === loading) location.assign(url.href)
      })
  }

  const plainClick = (event: MouseEvent): boolean =>
    event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.defaultPrevented

  /** The followable link of a plain click, or null. */
  const anchorOf = (event: MouseEvent): URL | null => {
    if (!plainClick(event)) return null
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download') || anchor.hasAttribute('data-hyper-reload')) {
      return null
    }
    return new URL(anchor.href, location.href)
  }

  const linkOf = (event: MouseEvent): URL | null => {
    const url = anchorOf(event)
    return url !== null && inSession(url) ? url : null
  }

  let pressedLink: URL | null = null
  document.addEventListener('mousedown', event => {
    const url = linkOf(event)
    pressedLink = url && url.href !== location.href ? url : null
    if (pressedLink) navigateInSession(pressedLink)
  })
  document.addEventListener('click', event => {
    const url = linkOf(event)
    if (!url) {
      // A link to another page that moves without a page load.
      const other = anchorOf(event)
      if (other === null || other.href === location.href || !isSoft(other)) return
      event.preventDefault()
      softLoad(other, true)
      return
    }
    event.preventDefault()
    if (url.href !== location.href) {
      history.pushState(null, '', url.href)
      if (pressedLink?.href !== url.href) navigateInSession(url)
    }
    pressedLink = null
  })
  // Pressed but dragged away: the page stays where the address bar is.
  document.addEventListener('dragstart', () => {
    if (pressedLink) {
      pressedLink = null
      navigateInSession(new URL(location.href))
    }
  })
  window.addEventListener('popstate', () => {
    const url = new URL(location.href)
    if (inSession(url)) navigateInSession(url)
    else if (isSoft(url)) softLoad(url, false)
    else location.reload()
  })
  // A page restored from the back/forward cache has lost its stream, and the
  // session may be gone; load it again rather than show a dead page.
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload()
  })

  // A stream or event the server answers with a navigation: go there, or
  // reload without a location. The location comes as base64url JSON.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a global the server's scripts call
  ;(window as any).hyperNavigate = (encoded: string): void => {
    if (!encoded) {
      location.reload()
      return
    }
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
    location.assign(JSON.parse(new TextDecoder().decode(bytes)))
  }

  // StylesheetChanges: load the new stylesheets, then take the old ones out,
  // so the page never shows without styles.
  let lastStyles = ''
  const setStyles = (hrefs: ReadonlyArray<string>): void => {
    const json = JSON.stringify(hrefs)
    if (json === lastStyles) return
    lastStyles = json
    const old = [...document.querySelectorAll('link[data-hyper-style]')]
    if (hrefs.length === old.length && hrefs.every((href, i) => old[i]!.getAttribute('href') === href)) return
    let waiting = hrefs.length
    const settle = () => {
      waiting -= 1
      if (waiting <= 0) for (const link of old) link.parentNode?.removeChild(link)
    }
    if (waiting === 0) settle()
    for (const href of hrefs) {
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = href
      link.setAttribute('data-hyper-style', '')
      link.addEventListener('load', settle)
      link.addEventListener('error', settle)
      document.head.appendChild(link)
    }
  }

  const run = (commands: ReadonlyArray<PageCommand>): void => {
    for (const command of commands) {
      if (!sameOrigin(command.url)) continue
      if (command.op === 'replaceUrl') history.replaceState(history.state, '', command.url)
      else if (command.op === 'pushUrl') history.pushState(null, '', command.url)
      else {
        const url = new URL(command.url, location.href)
        if (inSession(url)) {
          history.pushState(null, '', url.href)
          navigateInSession(url)
        } else if (isSoft(url)) softLoad(url, true)
        else location.assign(url.href)
      }
    }
  }

  return { run, setStyles, connect }
}
