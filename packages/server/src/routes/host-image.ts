import { basename } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { absolutePath, fail, requireMethod, sendUntrusted } from '../lib/http.ts'
import type { ServerContext } from '../context.ts'

export async function handleHostImage(
  ctx: ServerContext,
  req: IncomingMessage,
  res: ServerResponse,
  sessionId: string,
  operator: boolean,
): Promise<void> {
  requireMethod(req, 'GET')
  if (!operator) {
    fail(404, 'not found')
  }
  const path = absolutePath(new URL(req.url ?? '/', 'http://internal').searchParams.get('path'), 'path')
  const image = await ctx.hostImages.read(sessionId, path)
  if (!image) {
    fail(404, 'no such image')
  }
  sendUntrusted(res, basename(path) || 'image', image.type, image.data)
}
