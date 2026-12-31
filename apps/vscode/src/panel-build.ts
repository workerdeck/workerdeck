import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, extname, join, relative, sep } from 'node:path'
import { transform } from 'sucrase'
import { errorMessage } from '@workerdeck/protocol'
import { panelStyles } from './panel-styles.ts'

const CODE = new Set(['.js', '.mjs', '.jsx', '.ts', '.tsx'])
const SOURCE_ONLY = /\.(?:tsx?|jsx)$/i
const SKIPPED = new Set(['node_modules'])
const MAX_FILES = 500

// `modules` maps a file of the panel to the module built from it, both relative.
export type PanelBuild = { out: string; started: number; modules: Record<string, string>; errors: string[] }

async function filesIn(dir: string, root = dir): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.name.startsWith('.') || SKIPPED.has(entry.name)) {
      continue
    }
    if (entry.isDirectory()) {
      found.push(...(await filesIn(path, root)))
    } else if (entry.isFile()) {
      found.push(relative(root, path).split(sep).join('/'))
    }
  }
  return found
}

// As a browser writes it after parsing an address, so that an import of the file meets its import map key.
export function urlPath(file: string): string {
  const escaped = file.replaceAll('%', '%25').replaceAll('#', '%23').replaceAll('?', '%3F').replaceAll('\\', '%5C')
  return new URL(`http://panel/${escaped}`).pathname.slice(1)
}

function compiled(file: string, source: string): string {
  return transform(source, {
    transforms: [...(/\.tsx?$/i.test(file) ? (['typescript'] as const) : []), ...(/\.ts$/i.test(file) ? [] : (['jsx'] as const))],
    jsxRuntime: 'automatic',
    production: true,
    disableESTransforms: true,
    filePath: file,
  }).code
}

// What `import` of a file that is no code gives: a stylesheet applies itself, JSON is its value, anything else its address.
function assetModule(file: string, source: string): string {
  const url = `new URL(${JSON.stringify(urlPath(file))}, document.baseURI).href`
  switch (extname(file).toLowerCase()) {
    case '.css': {
      return `document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: ${url} }))`
    }
    case '.json': {
      return `export default ${JSON.stringify(JSON.parse(source))}`
    }
    default: {
      return `export default ${url}`
    }
  }
}

export async function buildPanel(dir: string, out: string): Promise<PanelBuild> {
  const build: PanelBuild = { out, started: Date.now(), modules: {}, errors: [] }
  const sources: string[] = []
  const files = (await filesIn(dir)).filter((file) => file !== 'panel.json' && file !== 'state.json')
  if (files.length > MAX_FILES) {
    build.errors.push(`The panel has ${files.length} files; only the first ${MAX_FILES} are used.`)
  }
  await mkdir(out, { recursive: true })
  for (const file of files.slice(0, MAX_FILES)) {
    const module = `${file}.js`
    try {
      const isCode = CODE.has(extname(file).toLowerCase())
      const source = isCode || /\.json$/i.test(file) || file.endsWith('.html') ? await readFile(join(dir, file), 'utf8') : ''
      if (isCode || file.endsWith('.html')) {
        sources.push(source)
      }
      await mkdir(dirname(join(out, module)), { recursive: true })
      await writeFile(join(out, module), isCode ? compiled(file, source) : assetModule(file, source))
      build.modules[file] = module
    } catch (error) {
      build.errors.push(`${file}: ${errorMessage(error).replace(`Error transforming ${file}: `, '')}`)
    }
  }
  try {
    await writeFile(join(out, 'panel.css'), await panelStyles(sources))
  } catch (error) {
    build.errors.push(`Styles: ${errorMessage(error)}`)
  }
  return build
}

// Every way a panel may name one of its own files, as an import map: from the build, or from a page in the panel folder.
export function panelImports(build: PanelBuild, urls: { out: string; dir: string }): Record<string, string> {
  const imports: Record<string, string> = {}
  for (const [file, module] of Object.entries(build.modules)) {
    const names = [file, file.replace(/\.(?:tsx?|jsx?|mjs)$/i, ''), file.replace(SOURCE_ONLY, '.js')]
    for (const name of names) {
      for (const base of [urls.out, urls.dir]) {
        const key = `${base}/${urlPath(name)}`
        if (name === file || imports[key] === undefined) {
          imports[key] = `${urls.out}/${urlPath(module)}`
        }
      }
    }
  }
  return imports
}

// Read by the gateway's panel tools, which find it by the same hash: this is how an agent sees what its panel did.
export async function writePanelReport(
  reportsDir: string,
  { dir, at, errors }: { dir: string; at: number; errors: readonly string[] },
): Promise<void> {
  const path = await realpath(dir)
  const name = createHash('sha256').update(path).digest('hex').slice(0, 16)
  await mkdir(reportsDir, { recursive: true })
  await writeFile(join(reportsDir, `${name}.json`), JSON.stringify({ dir: path, at, errors }, null, 2))
}
