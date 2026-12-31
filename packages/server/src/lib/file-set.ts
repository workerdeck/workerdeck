import { lstatSync } from 'node:fs'
import { join } from 'node:path'

const MAX_TEXT_FILES = 100
const MAX_TEXT_BYTES = 2 * 1024 * 1024

export function directory(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) {
    throw new Error('Expected a plain directory at ' + path)
  }
  return !!stat
}

export function regular(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isFile()) {
    throw new Error('Expected a regular file at ' + path)
  }
  return stat
}

export function checkPart(part: string) {
  if (
    !/^[\w@.-][\w@. -]*$/.test(part) ||
    /[. ]$/.test(part) ||
    Buffer.byteLength(part) > 200 ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)
  ) {
    throw new Error('Invalid path component ' + JSON.stringify(part))
  }
}

// Where each file an agent named by a relative path goes under `dir`, refused as a whole when one of them could not be written.
export function planFiles<T extends string | Buffer>(
  dir: string,
  named: Readonly<Record<string, T>> = {},
  reserved: readonly string[] = [],
  limits: { files: number; bytes: number } = { files: MAX_TEXT_FILES, bytes: MAX_TEXT_BYTES },
): Map<string, T> {
  const files = new Map<string, T>()
  const paths = new Map<string, string>()
  const entries = Object.entries(named)
  if (entries.length > limits.files) {
    throw new Error(`At most ${limits.files} files at once.`)
  }
  let bytes = 0
  for (const [name, content] of entries) {
    const parts = name.split('/')
    if (parts.length > 16 || Buffer.byteLength(name) > 512) {
      throw new Error('File paths are limited to 512 bytes and 16 parts.')
    }
    if (reserved.includes(parts[0]!.toLowerCase())) {
      throw new Error(`Invalid path ${JSON.stringify(name)}: ${parts[0]} is not a file you set here.`)
    }
    bytes += Buffer.byteLength(content)
    if (bytes > limits.bytes) {
      throw new Error(`The files exceed ${limits.bytes / 1024 / 1024} MiB.`)
    }
    let file = dir
    for (const [i, part] of parts.entries()) {
      checkPart(part)
      file = join(file, part)
      const key = file.toLowerCase()
      const leaf = i === parts.length - 1
      if (paths.has(key) && (paths.get(key) !== file || files.has(file) || leaf)) {
        throw new Error('Conflicting file paths at ' + file)
      }
      paths.set(key, file)
      if (leaf) {
        regular(file)
      } else {
        directory(file)
      }
    }
    files.set(file, content)
  }
  return files
}
