/** One index per program. A visitor with one open page needs only its id.
 * An old connection closing after restore must not remove its replacement. */
export class SessionIndex<T extends { readonly visitorId: string; readonly createdAt: number }> {
  readonly #entries = new Map<string, T>()
  readonly #visitors = new Map<string, string | Map<string, T>>()

  get size() { return this.#entries.size }
  get(id: string) { return this.#entries.get(id) }
  values() { return this.#entries.values() }
  [Symbol.iterator]() { return this.#entries[Symbol.iterator]() }

  set(id: string, entry: T) {
    const previous = this.#entries.get(id)
    if (previous !== undefined && previous.visitorId !== entry.visitorId) this.delete(id, previous)
    const own = this.#visitors.get(entry.visitorId)
    if (own === undefined) {
      this.#visitors.set(entry.visitorId, id)
    } else if (typeof own === 'string') {
      if (own !== id) {
        const first = this.#entries.get(own)
        if (first === undefined) throw new Error('Missing indexed page')
        const pages = new Map<string, T>()
        pages.set(own, first)
        pages.set(id, entry)
        this.#visitors.set(entry.visitorId, pages)
      }
    } else {
      own.set(id, entry)
    }
    this.#entries.set(id, entry)
  }

  delete(id: string, entry: T) {
    if (this.#entries.get(id) !== entry) return
    this.#entries.delete(id)
    const own = this.#visitors.get(entry.visitorId)
    if (typeof own === 'string') {
      this.#visitors.delete(entry.visitorId)
    } else if (own !== undefined) {
      own.delete(id)
      if (own.size === 1) {
        const remaining = own.keys().next()
        if (!remaining.done) this.#visitors.set(entry.visitorId, remaining.value)
      }
    }
  }

  oldestAtLimit(visitorId: string, limit: number): [string, T] | undefined {
    const own = this.#visitors.get(visitorId)
    if (own === undefined) return undefined
    if (typeof own === 'string') {
      if (limit > 1) return undefined
      const page = this.#entries.get(own)
      return page === undefined ? undefined : [own, page]
    }
    if (own.size < limit) return undefined
    let oldest: [string, T] | undefined
    // Registration can finish out of order. Resolve ties by insertion order.
    for (const pair of own) {
      if (oldest === undefined || pair[1].createdAt < oldest[1].createdAt) oldest = pair
    }
    return oldest
  }
}
