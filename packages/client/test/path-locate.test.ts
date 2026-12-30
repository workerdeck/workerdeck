import { locatePath, type LocateRequest, type PathLookup } from '@workerdeck/protocol'
import { describe, expect, it, vi } from 'vitest'

const FILES = [
  '/Users/me/mono/README.md',
  '/Users/me/mono/app/dist/README.md',
  '/Users/me/mono/web/dist/README.md',
  '/Users/me/mono/web/src/only.ts',
  '/Users/me/mono/web/my file.md',
  '/Users/me/notes/todo.md',
]

function disk() {
  const dirs = new Set(FILES.flatMap((file) => file.split('/').map((_, i, parts) => parts.slice(0, i).join('/') || '/')))
  const lookup = {
    kind: vi.fn(async (path: string) => (FILES.includes(path) ? 'file' : dirs.has(path) ? 'dir' : undefined)),
    dirs: vi.fn(async (path: string) =>
      [...dirs].filter((d) => d.startsWith(`${path}/`)).map((d) => d.slice(path.length + 1).split('/')[0]!),
    ),
    find: vi.fn(async (base: string, suffix: string) => FILES.filter((f) => f.startsWith(`${base}/`) && f.endsWith(suffix))),
  } satisfies PathLookup
  return lookup
}

async function locate(request: Partial<LocateRequest> & { path: string }, lookup = disk()) {
  return (await locatePath({ bases: ['/Users/me/mono/web', '/Users/me/mono'], ...request }, lookup)).map(({ path }) => path)
}

describe('locatePath', () => {
  it('opens what exists as written, without looking around', async () => {
    const lookup = disk()
    expect(await locate({ path: 'dist/README.md', near: { before: 'in the app/ folder ', after: '' } }, lookup)).toEqual([
      '/Users/me/mono/web/dist/README.md',
    ])
    expect(lookup.dirs).not.toHaveBeenCalled()
    expect(lookup.find).not.toHaveBeenCalled()
  })

  it('falls back to the project folder, also for a path already resolved against the cwd', async () => {
    expect(await locate({ path: 'app/dist/README.md' })).toEqual(['/Users/me/mono/app/dist/README.md'])
    expect(await locate({ path: '/Users/me/mono/web/app/dist/README.md' })).toEqual(['/Users/me/mono/app/dist/README.md'])
  })

  it('reads a folder name before or after the click, with or without a slash', async () => {
    const bases = ['/Users/me/mono']
    for (const near of [
      { before: '', after: ' in the app/ folder' },
      { before: 'The app folder has ', after: '' },
      { before: 'I edited app/src/main.ts, then ', after: '' },
      { before: 'under /Users/me/mono/app: ', after: '' },
    ]) {
      expect(await locate({ path: 'dist/README.md', bases, near })).toEqual(['/Users/me/mono/app/dist/README.md'])
    }
  })

  it('returns every nearby match, closest first', async () => {
    const near = { before: 'app/ has one, and so does web/: ', after: '' }
    expect(await locate({ path: 'dist/README.md', bases: ['/Users/me/mono'], near })).toEqual([
      '/Users/me/mono/web/dist/README.md',
      '/Users/me/mono/app/dist/README.md',
    ])
  })

  it('searches the widest base once, by whole path segments', async () => {
    const lookup = disk()
    expect(await locate({ path: 'only.ts', bases: ['/Users/me/mono/app', '/Users/me/mono'] }, lookup)).toEqual([
      '/Users/me/mono/web/src/only.ts',
    ])
    expect(lookup.find).toHaveBeenCalledTimes(1)
    expect(await locate({ path: 'nly.ts' })).toEqual([])
  })

  it('expands the home folder and percent encoding', async () => {
    expect(await locate({ path: '~/notes/todo.md' })).toEqual(['/Users/me/notes/todo.md'])
    expect(await locate({ path: 'my%20file.md' })).toEqual(['/Users/me/mono/web/my file.md'])
  })

  it('takes an absolute path outside the project literally, in any spelling', async () => {
    expect(await locate({ path: '/app/dist/README.md' })).toEqual([])
    expect(await locate({ path: '/%61pp/dist/README.md' })).toEqual([])
  })

  it('never opens a file for a path written as a folder', async () => {
    expect(await locate({ path: 'README.md/' })).toEqual([])
    expect(await locate({ path: 'src/' })).toEqual(['/Users/me/mono/web/src'])
  })

  it('stops probing after its time budget', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(60_000)
    const lookup = disk()
    expect(await locate({ path: 'only.ts' }, lookup)).toEqual([])
    expect(lookup.kind).not.toHaveBeenCalled()
    expect(lookup.find).not.toHaveBeenCalled()
    now.mockRestore()
  })

  it('gives up on a lookup that never answers', async () => {
    vi.useFakeTimers()
    const stalled = { ...disk(), kind: () => new Promise<undefined>(() => {}) }
    const result = locatePath({ path: 'only.ts', bases: ['/Users/me/mono'] }, stalled)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(await result).toEqual([])
    vi.useRealTimers()
  })

  it('does not search the project for a missing file elsewhere on the machine', async () => {
    const lookup = disk()
    expect(await locate({ path: '/Users/me/other/gone.ts' }, lookup)).toEqual([])
    expect(lookup.find).not.toHaveBeenCalled()
  })
})
