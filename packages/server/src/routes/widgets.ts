import type { IncomingMessage, ServerResponse } from 'node:http'
import { WIDGET_MAX_HEIGHT, type WidgetPatch, type WidgetResponse, type WidgetsResponse } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail, json, readJsonBody, requireMethod } from '../lib/http.ts'
import type { AuthContext } from '../services/auth.ts'
import { resolveSession } from './session-lookup.ts'

// Bound to the session, not to one of its conversations: a widget in a past conversation still saves its state.
export async function handleWidgets(
  ctx: ServerContext,
  req: IncomingMessage,
  res: ServerResponse,
  route: { id: string; widgetId?: string },
  auth: AuthContext,
): Promise<void> {
  const { id, widgetId } = route
  requireMethod(req, 'GET', ...(widgetId === undefined ? [] : ['PATCH']))
  await resolveSession(ctx, id, auth)
  if (!ctx.widgets || !ctx.auth.isOperator(auth)) {
    fail(404, 'not found')
  }
  if (widgetId === undefined) {
    json(res, 200, { widgets: ctx.widgets.list(id) } satisfies WidgetsResponse)
    return
  }
  if (req.method === 'PATCH') {
    const patch = widgetPatch(await readJsonBody(req, ctx.maxBodyBytes))
    if (!(await ctx.widgets.patch(id, widgetId, patch))) {
      fail(404, 'no such widget')
    }
    json(res, 200, { ok: true })
    return
  }
  const widget = ctx.widgets.read(id, widgetId)
  if (!widget) {
    fail(404, 'no such widget')
  }
  const bare = new URL(req.url ?? '/', 'http://internal').searchParams.get('files') === '0'
  json(res, 200, { widget, ...(bare ? {} : { files: ctx.widgets.files(id, widget) }) } satisfies WidgetResponse)
}

function widgetPatch(body: Record<string, unknown>): WidgetPatch {
  const { height, report, state } = body as {
    state?: { version?: unknown; value?: unknown }
    height?: unknown
    report?: { version?: unknown; errors?: unknown; built?: unknown }
  }
  if (height !== undefined && !(typeof height === 'number' && height >= 0 && height <= WIDGET_MAX_HEIGHT)) {
    fail(400, 'invalid height')
  }
  if (state !== undefined && !Number.isInteger(state?.version)) {
    fail(400, 'invalid state')
  }
  const errors = report?.errors
  if (report !== undefined && !(Number.isInteger(report?.version) && Array.isArray(errors) && errors.every((e) => typeof e === 'string'))) {
    fail(400, 'invalid report')
  }
  return {
    ...(state === undefined ? {} : { state: { version: state.version as number, value: state.value } }),
    ...(height === undefined ? {} : { height: height as number }),
    ...(report === undefined
      ? {}
      : { report: { version: report.version as number, errors: errors as string[], ...(report.built === true ? { built: true } : {}) } }),
  }
}
