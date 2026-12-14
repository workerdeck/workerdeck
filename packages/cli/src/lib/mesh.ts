import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { gatewayLabel, type MeshPairInfo, type MeshPairResponse, type MeshPairsResponse } from '@workerdeck/protocol'
import { defaultStateDir } from '../config.ts'

const MESH_HELP = `usage: workerdeck mesh <pair|unpair|list> [--port N] [--state-dir PATH]

  pair             pair the running gateway with another one; paste its pairing link at the
                   prompt or pipe it on stdin (never as an argument: it holds that gateway's key)
  unpair <id|name> drop a paired gateway, on both sides when the link is up
  list             this gateway's identity and its paired gateways with their link state

exit 0 = done, 1 = refused or failed
`

export type MeshDeps = {
  fetch?: typeof fetch
  env?: NodeJS.ProcessEnv
  out?: (text: string) => void
  err?: (text: string) => void
  readLink?: () => Promise<string>
}

class MeshError extends Error {}

type Gateway = { base: string; headers: Record<string, string> }

function isReportable(error: unknown): error is Error {
  if (error instanceof MeshError) {
    return true
  }
  const code = (error as { code?: unknown } | null)?.code
  return (typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS')) || (error instanceof TypeError && error.message === 'fetch failed')
}

async function gatewayOf(values: { port?: string; 'state-dir'?: string }, env: NodeJS.ProcessEnv): Promise<Gateway> {
  const raw = values.port ?? env.WORKERDECK_PORT ?? '8787'
  const port = Number(raw)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new MeshError(`not a valid port: ${raw}`)
  }
  const stateDir = values['state-dir'] ?? env.WORKERDECK_STATE_DIR ?? defaultStateDir(null)
  const key = await readKey(stateDir, env)
  return {
    base: `http://127.0.0.1:${port}/v1`,
    headers: { accept: 'application/json', ...(key ? { 'x-workerdeck-key': key } : {}) },
  }
}

async function readKey(stateDir: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (env.WORKERDECK_AUTH_KEY) {
    return env.WORKERDECK_AUTH_KEY
  }
  try {
    return (await readFile(join(stateDir, 'auth-key'), 'utf8')).split('\n', 1)[0]!.trim() || undefined
  } catch {
    return undefined
  }
}

async function call<T>(gateway: Gateway, http: typeof fetch, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await http(`${gateway.base}${path}`, {
      method,
      headers: body === undefined ? gateway.headers : { ...gateway.headers, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw new MeshError(`no gateway answers on ${gateway.base}; is it running?`)
  }
  const text = await res.text()
  let parsed: unknown = {}
  try {
    parsed = text ? JSON.parse(text) : {}
  } catch {
    if (res.ok) {
      throw new MeshError(`the gateway answered ${method} ${path} with something other than JSON`)
    }
  }
  if (!res.ok) {
    if (res.status === 401) {
      throw new MeshError('the gateway refused the request: no key in WORKERDECK_AUTH_KEY or <state-dir>/auth-key matched')
    }
    const message = (parsed as { error?: unknown }).error
    throw new MeshError(typeof message === 'string' ? message : `the gateway answered ${res.status}`)
  }
  return parsed as T
}

export async function runMesh(argv: string[], deps: MeshDeps = {}): Promise<number> {
  const out = deps.out ?? ((text: string) => process.stdout.write(`${text}\n`))
  const err = deps.err ?? ((text: string) => process.stderr.write(`[workerdeck] ${text}\n`))
  const [command, ...rest] = argv
  if (command === undefined || command === '-h' || command === '--help') {
    out(MESH_HELP)
    return command === undefined ? 1 : 0
  }
  try {
    const { values, positionals } = parseArgs({
      args: rest,
      options: { port: { type: 'string', short: 'p' }, 'state-dir': { type: 'string' } },
      allowPositionals: true,
      strict: true,
    })
    const env = deps.env ?? process.env
    const http = deps.fetch ?? fetch
    if (command === 'pair') {
      if (positionals.length > 0) {
        throw new MeshError('the pairing link is never an argument (it would land in your shell history); paste it at the prompt or pipe it on stdin')
      }
      const gateway = await gatewayOf(values, env)
      const link = (await (deps.readLink ?? readLinkFromTerminal)()).trim()
      if (!link) {
        throw new MeshError('no pairing link given')
      }
      const { pair } = await call<MeshPairResponse>(gateway, http, 'POST', '/mesh/pair', { link })
      out(`paired with ${pair.name} (${pair.gatewayId}), link ${pair.link}`)
      return 0
    }
    if (command === 'unpair') {
      if (positionals.length !== 1) {
        throw new MeshError('usage: workerdeck mesh unpair <id|name>')
      }
      const gateway = await gatewayOf(values, env)
      const { pairs } = await call<MeshPairsResponse>(gateway, http, 'GET', '/mesh/pairs')
      const pair = pickPair(pairs, positionals[0]!)
      await call(gateway, http, 'DELETE', `/mesh/pairs/${encodeURIComponent(pair.gatewayId)}`)
      out(`unpaired ${pair.name} (${pair.gatewayId})`)
      return 0
    }
    if (command === 'list') {
      if (positionals.length > 0) {
        throw new MeshError('usage: workerdeck mesh list')
      }
      const gateway = await gatewayOf(values, env)
      const listed = await call<MeshPairsResponse>(gateway, http, 'GET', '/mesh/pairs')
      for (const line of formatPairs(listed)) {
        out(line)
      }
      return 0
    }
    throw new MeshError(`unknown mesh command: ${command}`)
  } catch (error) {
    if (isReportable(error)) {
      err(error.message)
      return 1
    }
    throw error
  }
}

export function pickPair(pairs: MeshPairInfo[], wanted: string): MeshPairInfo {
  const byId = pairs.find((pair) => pair.gatewayId === wanted)
  if (byId) {
    return byId
  }
  const byName = pairs.filter((pair) => pair.name.toLowerCase() === wanted.toLowerCase())
  if (byName.length === 1) {
    return byName[0]!
  }
  if (byName.length > 1) {
    throw new MeshError(`more than one paired gateway is named ${wanted}; unpair by id: ${byName.map((pair) => pair.gatewayId).join(', ')}`)
  }
  throw new MeshError(`no paired gateway has the id or name ${wanted}`)
}

export function formatPairs(listed: MeshPairsResponse): string[] {
  const lines = [`this gateway: ${listed.name} (${listed.gatewayId})`]
  if (listed.pairs.length === 0) {
    return [...lines, 'no paired gateways; pair one with: workerdeck mesh pair']
  }
  for (const pair of listed.pairs) {
    const label = gatewayLabel(pair.name, pair.gatewayId, listed.pairs)
    lines.push(`  ${pair.gatewayId}  ${label}  ${pair.link}${pair.url ? `  ${pair.url}` : ''}`)
  }
  return lines
}

async function readLinkFromTerminal(): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) {
      chunks.push(chunk as Buffer)
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  let muted = false
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (!muted) {
        process.stderr.write(chunk)
      }
      done()
    },
  })
  const rl = createInterface({ input: process.stdin, output, terminal: true })
  try {
    return await new Promise<string>((resolve, reject) => {
      let answered = false
      rl.on('SIGINT', () => rl.close())
      rl.on('close', () => {
        if (!answered) {
          reject(new MeshError('cancelled'))
        }
      })
      rl.question('Pairing link (hidden): ', (answer) => {
        answered = true
        resolve(answer)
      })
      muted = true
    })
  } finally {
    rl.close()
    process.stderr.write('\n')
  }
}
