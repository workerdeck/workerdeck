import type { WorkerDeckClient } from '@workerdeck/client'
import type { PathLookup } from '@workerdeck/protocol'

const SEARCH_LIMIT = 200

export function hostPathLookup(client: WorkerDeckClient): PathLookup {
  const listings = new Map<string, ReturnType<WorkerDeckClient['listHostDir']>>()
  const list = (path: string) => {
    const listing = listings.get(path) ?? client.listHostDir(path)
    listings.set(path, listing)
    return listing.then(
      ({ entries }) => entries,
      () => undefined,
    )
  }
  return {
    kind: async (path) => {
      const at = path.lastIndexOf('/')
      const entry = (await list(path.slice(0, at) || '/'))?.find(({ name }) => name === path.slice(at + 1))
      if (entry?.type === 'file') {
        return 'file'
      }
      if (entry?.type === 'dir' || (await list(path))) {
        return 'dir'
      }
      return entry?.type === 'symlink' ? 'file' : undefined
    },
    dirs: async (path) => ((await list(path)) ?? []).filter(({ type }) => type !== 'file').map(({ name }) => name),
    find: async (base, suffix) => {
      try {
        return (await client.findHostFiles(base, suffix, SEARCH_LIMIT)).matches.map(({ path }) => path)
      } catch {
        return []
      }
    },
  }
}
