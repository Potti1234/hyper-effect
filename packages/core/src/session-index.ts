/** One index per program. Both maps borrow the same entries. An old
 * connection closing after restore must not remove its replacement. */
export class SessionIndex<T extends { readonly visitorId: string; readonly createdAt: number }> {
  readonly #entries = new Map<string, T>()
  readonly #visitors = new Map<string, Map<string, T>>()

  get size() { return this.#entries.size }
  get(id: string) { return this.#entries.get(id) }
  values() { return this.#entries.values() }
  [Symbol.iterator]() { return this.#entries[Symbol.iterator]() }

  set(id: string, entry: T) {
    const previous = this.#entries.get(id)
    if (previous !== undefined && previous.visitorId !== entry.visitorId) this.delete(id, previous)
    let own = this.#visitors.get(entry.visitorId)
    if (own === undefined) {
      own = new Map()
      this.#visitors.set(entry.visitorId, own)
    }
    own.set(id, entry)
    this.#entries.set(id, entry)
  }

  delete(id: string, entry: T) {
    if (this.#entries.get(id) !== entry) return
    this.#entries.delete(id)
    const own = this.#visitors.get(entry.visitorId)
    own?.delete(id)
    if (own?.size === 0) this.#visitors.delete(entry.visitorId)
  }

  oldestAtLimit(visitorId: string, limit: number): [string, T] | undefined {
    const own = this.#visitors.get(visitorId)
    if (own === undefined || own.size < limit) return undefined
    let oldest: [string, T] | undefined
    // Registration can finish out of order. Resolve ties by insertion order.
    for (const pair of own) {
      if (oldest === undefined || pair[1].createdAt < oldest[1].createdAt) oldest = pair
    }
    return oldest
  }
}
