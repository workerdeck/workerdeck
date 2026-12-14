import type { IncomingMessage, ServerResponse } from 'node:http'
import { authorKey, PERSON_PICTURE_MAX, PICTURE_LOOKUP_MAX, type MessageAuthor } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail, json, readJsonBody, readRawBody, requireMethod, sendUntrusted } from '../lib/http.ts'

function keys(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= PICTURE_LOOKUP_MAX && value.every((key) => typeof key === 'string' && key.length <= 256)
}

export async function handlePersonPictures(ctx: ServerContext, req: IncomingMessage, res: ServerResponse, person?: MessageAuthor) {
  if (!person) {
    fail(404, 'people unavailable')
  }
  const { pictures } = ctx.presence
  const url = new URL(req.url!, 'http://internal')
  res.setHeader('cache-control', 'no-store')
  if (url.pathname === ctx.basePath + '/people/pictures') {
    requireMethod(req, 'POST')
    const body = await readJsonBody(req, Math.min(ctx.maxBodyBytes, 128 * 1024))
    if (!keys(body?.authors) || !keys(body?.keys)) {
      fail(400, 'invalid picture lookup')
    }
    return json(res, 200, pictures.lookup({ authors: body.authors, keys: body.keys }))
  }
  requireMethod(req, 'GET', 'PUT', 'DELETE')
  if (req.method === 'GET') {
    const picture = await pictures.read(url.searchParams.get('key') ?? '')
    if (!picture || (url.searchParams.has('picture') && picture.revision !== url.searchParams.get('picture'))) {
      fail(404, 'picture not found')
    }
    return sendUntrusted(res, 'picture', picture.type, picture.bytes)
  }
  if (url.searchParams.has('key')) {
    fail(400, 'only your own picture can be changed')
  }
  const data = req.method === 'PUT' ? await readRawBody(req, Math.min(ctx.maxBodyBytes, PERSON_PICTURE_MAX)) : undefined
  if (!pictures.set(authorKey(person), data)) {
    fail(415, 'expected PNG, JPEG, WebP or GIF')
  }
  json(res, 200, { ok: true })
}
