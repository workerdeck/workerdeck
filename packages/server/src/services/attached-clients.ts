export class AttachedClients {
  #counts = new Map<string, number>()

  count(sessionId: string): number {
    return this.#counts.get(sessionId) ?? 0
  }

  attach(sessionId: string): () => void {
    this.#counts.set(sessionId, this.count(sessionId) + 1)
    let detached = false
    return () => {
      if (detached) {
        return
      }
      detached = true
      const left = this.count(sessionId) - 1
      if (left > 0) {
        this.#counts.set(sessionId, left)
      } else {
        this.#counts.delete(sessionId)
      }
    }
  }
}
