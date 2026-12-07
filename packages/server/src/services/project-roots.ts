import { readJsonOrSync, writeJsonAtomicSync } from '../lib/atomic-file.ts'

export type ProjectRootsStore = {
  list(): string[]
  save(roots: string[]): void
}

export function createMemoryProjectRootsStore(seed: string[] = []): ProjectRootsStore {
  let roots = [...seed]
  return {
    list: () => [...roots],
    save: (next) => {
      roots = [...next]
    },
  }
}

export function createFileProjectRootsStore(path: string): ProjectRootsStore {
  return {
    list: () => {
      const parsed = readJsonOrSync(path, [])
      return Array.isArray(parsed) ? parsed.filter((root): root is string => typeof root === 'string') : []
    },
    save: (roots) => writeJsonAtomicSync(path, roots, { indent: 2 }),
  }
}

export class ProjectRoots {
  readonly #store: ProjectRootsStore
  readonly #roots: Set<string>

  constructor(store: ProjectRootsStore = createMemoryProjectRootsStore()) {
    this.#store = store
    this.#roots = new Set(store.list())
  }

  list(): string[] {
    return [...this.#roots].sort()
  }

  has(root: string): boolean {
    return this.#roots.has(root)
  }

  set(root: string, archived: boolean): void {
    if (archived === this.#roots.has(root)) {
      return
    }
    const next = new Set(this.#roots)
    if (archived) {
      next.add(root)
    } else {
      next.delete(root)
    }
    this.#store.save([...next].sort())
    if (archived) {
      this.#roots.add(root)
    } else {
      this.#roots.delete(root)
    }
  }
}
