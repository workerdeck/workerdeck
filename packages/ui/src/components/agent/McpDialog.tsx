import { useEffect, useState } from 'react'
import type { WorkerDeckClient } from '@workerdeck/client'
import { useAsync } from '@workerdeck/react'
import { errorMessage, type McpServerStatusInfo, type McpServerToolInfo, type McpSignIn } from '@workerdeck/protocol'
import { ChevronLeft, ChevronRight, ExternalLink, KeyRound, LogOut, Power, PowerOff, RotateCw } from 'lucide-react'
import { CopyLink } from './AccountConnectDialog.tsx'
import { Badge, type BadgeProps } from '../ui/Badge.tsx'
import { Button } from '../ui/Button.tsx'
import { Input } from '../ui/Input.tsx'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogRow } from '../ui/Dialog.tsx'
import { Spinner } from '../ui/Spinner.tsx'
import { cn } from '../../lib/utils.ts'

export interface McpDialogProps {
  client: WorkerDeckClient
  sessionId: string | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  canManageServers?: boolean
  // Opens a sign-in link where the host can (VS Code: the system browser); false or absent falls back to `window.open`.
  onOpenUrl?: (url: string) => boolean | void
  className?: string
}

export type McpAction = 'reconnect' | 'enable' | 'disable' | 'sign-out'

export type McpPendingSignIn = McpSignIn & { server: string }

export interface McpPanelModel {
  servers: McpServerStatusInfo[] | undefined
  server: McpServerStatusInfo | undefined
  tool: McpServerToolInfo | undefined
  loading: boolean
  busyServer: string | undefined
  error: string | undefined
  title: string
  description: string | undefined
  selectServer: (name: string | undefined) => void
  selectTool: (name: string | undefined) => void
  back: (() => void) | undefined
  reload: () => void
  act: (name: string, action: McpAction) => Promise<void>
  signIn: McpPendingSignIn | undefined
  startSignIn: (name: string) => Promise<void>
  finishSignIn: (name: string, url: string) => Promise<void>
  cancelSignIn: () => void
}

export interface McpPanelProps {
  model: McpPanelModel
  canManageServers?: boolean
  onOpenUrl?: (url: string) => boolean | void
}

const SIGN_IN_POLL_MS = 2000
const SIGN_IN_WAIT_MS = 10 * 60_000

const STATUS_VARIANT: Record<string, NonNullable<BadgeProps['variant']>> = {
  connected: 'success',
  failed: 'danger',
  'needs-auth': 'warning',
  pending: 'info',
  disabled: 'neutral',
}

export function McpDialog({ client, sessionId, open, onOpenChange, canManageServers = true, onOpenUrl, className }: McpDialogProps) {
  const mcp = useMcpPanel(client, sessionId, open)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={className}>
        <DialogHeader title={mcp.title} description={mcp.description} actions={<McpPanelActions model={mcp} />} />
        <DialogBody>
          <McpPanel model={mcp} canManageServers={canManageServers} onOpenUrl={onOpenUrl} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

export function useMcpPanel(client: WorkerDeckClient | undefined, sessionId: string | undefined, active = true): McpPanelModel {
  const listed = useAsync(() => client!.listMcpServers(sessionId!), [client, sessionId], { enabled: active && !!client && !!sessionId })
  const [actError, setActError] = useState<string | undefined>()
  const [busyServer, setBusyServer] = useState<string | undefined>()
  const [selectedServer, setSelectedServer] = useState<string | undefined>()
  const [selectedTool, setSelectedTool] = useState<string | undefined>()
  const [signIn, setSignIn] = useState<McpPendingSignIn | undefined>()

  useEffect(() => {
    if (active) {
      setSelectedServer(undefined)
      setSelectedTool(undefined)
      setActError(undefined)
      setSignIn(undefined)
    }
  }, [active, client, sessionId])

  // The CLI finishes a sign-in on its own once the browser reaches its localhost listener, so watch for the connect.
  const setData = listed.setData
  useEffect(() => {
    if (!signIn || !client || !sessionId) {
      return
    }
    const until = Date.now() + SIGN_IN_WAIT_MS
    const timer = setInterval(() => {
      if (Date.now() > until) {
        clearInterval(timer)
        return
      }
      void client
        .listMcpServers(sessionId)
        .then((fresh) => {
          setData(fresh)
          if (fresh.find((s) => s.name === signIn.server)?.status === 'connected') {
            setSignIn(undefined)
          }
        })
        .catch(() => undefined)
    }, SIGN_IN_POLL_MS)
    return () => clearInterval(timer)
  }, [signIn, client, sessionId, setData])

  const servers = listed.data
  const server = servers?.find((s) => s.name === selectedServer)
  const tool = server?.tools?.find((t) => t.name === selectedTool)
  return {
    servers,
    server,
    tool,
    loading: listed.loading,
    busyServer,
    error: actError ?? (listed.error === undefined ? undefined : errorMessage(listed.error, 'Could not read MCP status')),
    title: tool?.name ?? server?.name ?? 'MCP servers',
    description: tool ? `${server?.name} tool` : server ? server.serverInfo?.name : undefined,
    selectServer: setSelectedServer,
    selectTool: setSelectedTool,
    back: selectedServer ? () => (selectedTool ? setSelectedTool(undefined) : setSelectedServer(undefined)) : undefined,
    reload: () => {
      setActError(undefined)
      void listed.reload()
    },
    act: async (name, action) => {
      if (!client || !sessionId) {
        return
      }
      setBusyServer(name)
      setActError(undefined)
      try {
        listed.setData(await client.mcpServerAction(sessionId, name, action))
      } catch (e) {
        setActError(errorMessage(e, `Could not ${action} ${name}`))
        // A refusal can still move the server: an Enable whose connect fails answers 400 with the server now failed.
        const fresh = await client.listMcpServers(sessionId).catch(() => undefined)
        if (fresh) {
          listed.setData(fresh)
        }
      } finally {
        setBusyServer(undefined)
      }
    },
    signIn,
    startSignIn: async (name) => {
      if (!client || !sessionId) {
        return
      }
      setBusyServer(name)
      setActError(undefined)
      try {
        const answer = await client.startMcpSignIn(sessionId, name)
        listed.setData(answer.servers)
        setSignIn(answer.signIn ? { ...answer.signIn, server: name } : undefined)
      } catch (e) {
        setActError(errorMessage(e, `Could not start the sign-in for ${name}`))
      } finally {
        setBusyServer(undefined)
      }
    },
    finishSignIn: async (name, url) => {
      if (!client || !sessionId) {
        return
      }
      setBusyServer(name)
      setActError(undefined)
      try {
        listed.setData(await client.finishMcpSignIn(sessionId, name, url))
        setSignIn(undefined)
      } catch (e) {
        setActError(errorMessage(e, `Could not finish the sign-in for ${name}`))
      } finally {
        setBusyServer(undefined)
      }
    },
    cancelSignIn: () => setSignIn(undefined),
  }
}

export function McpPanelActions({ model }: { model: McpPanelModel }) {
  if (model.back) {
    return (
      <Button variant="ghost" size="xs" onClick={model.back}>
        <ChevronLeft className="size-3.5" />
        Back
      </Button>
    )
  }
  return (
    <Button variant="ghost" size="xs" onClick={model.reload} disabled={model.loading}>
      {model.loading ? <Spinner className="size-3 text-current" /> : <RotateCw className="size-3" />}
      Refresh
    </Button>
  )
}

export function McpPanel({ model, canManageServers = true, onOpenUrl }: McpPanelProps) {
  const { error, servers, server, tool } = model
  return (
    <>
      {error ? <div className="mb-3 rounded-md bg-danger-bg px-3 py-2 text-body-sm text-danger">{error}</div> : null}
      {tool ? (
        <ToolView tool={tool} />
      ) : server ? (
        <ServerView
          server={server}
          busy={model.busyServer === server.name}
          canManage={canManageServers}
          onAct={(action) => void model.act(server.name, action)}
          onSelectTool={model.selectTool}
          signIn={model.signIn?.server === server.name ? model.signIn : undefined}
          onStartSignIn={() => void model.startSignIn(server.name)}
          onFinishSignIn={(url) => void model.finishSignIn(server.name, url)}
          onCancelSignIn={model.cancelSignIn}
          onOpenUrl={onOpenUrl}
        />
      ) : error && !servers ? null : (
        <ServerList servers={servers} loading={model.loading} onSelect={model.selectServer} />
      )}
    </>
  )
}

function ServerList({
  servers,
  loading,
  onSelect,
}: {
  servers: McpServerStatusInfo[] | undefined
  loading: boolean
  onSelect: (name: string) => void
}) {
  if (loading && !servers) {
    return (
      <div className="py-6 text-center">
        <Spinner className="size-4 text-fg-4" />
      </div>
    )
  }
  if (!servers?.length) {
    return <p className="py-6 text-center text-body-sm text-fg-4">No MCP servers configured for this session.</p>
  }
  const scopes = [...new Set(servers.map((s) => s.scope ?? 'other'))]
  return (
    <div className="flex flex-col gap-4">
      {scopes.map((scope) => (
        <div key={scope}>
          <h3 className="text-label font-medium text-fg-3 capitalize">{scope}</h3>
          <ul className="mt-1 flex flex-col">
            {servers
              .filter((s) => (s.scope ?? 'other') === scope)
              .map((s) => (
                <li key={s.name}>
                  <button
                    type="button"
                    onClick={() => onSelect(s.name)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-hover"
                  >
                    <span className="min-w-0 flex-1 truncate text-body-sm text-fg-1">{s.name}</span>
                    {s.tools?.length ? <span className="shrink-0 text-label text-fg-4">{s.tools.length} tools</span> : null}
                    <Badge variant={STATUS_VARIANT[s.status] ?? 'neutral'} dot className="shrink-0">
                      {s.status}
                    </Badge>
                    <ChevronRight className="size-3.5 shrink-0 text-fg-4" />
                  </button>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

function ServerView({
  server,
  busy,
  canManage,
  onAct,
  onSelectTool,
  signIn,
  onStartSignIn,
  onFinishSignIn,
  onCancelSignIn,
  onOpenUrl,
}: {
  server: McpServerStatusInfo
  busy: boolean
  canManage: boolean
  onAct: (action: McpAction) => void
  onSelectTool: (name: string) => void
  signIn: McpPendingSignIn | undefined
  onStartSignIn: () => void
  onFinishSignIn: (url: string) => void
  onCancelSignIn: () => void
  onOpenUrl?: (url: string) => boolean | void
}) {
  const disabled = server.status === 'disabled'
  const needsAuth = server.status === 'needs-auth'
  const remote = server.transport === 'http' || server.transport === 'sse'
  return (
    <div className="flex flex-col gap-4">
      <div>
        <DialogRow label="Status">
          <Badge variant={STATUS_VARIANT[server.status] ?? 'neutral'} dot>
            {server.status}
          </Badge>
        </DialogRow>
        {server.transport ? <DialogRow label="Transport">{server.transport}</DialogRow> : null}
        {server.scope ? <DialogRow label="Scope">{server.scope}</DialogRow> : null}
        {server.serverInfo ? (
          <DialogRow label="Server">
            {server.serverInfo.name} {server.serverInfo.version}
          </DialogRow>
        ) : null}
        {server.command ? (
          <DialogRow label="Command" mono>
            {[server.command, ...(server.args ?? [])].join(' ')}
          </DialogRow>
        ) : null}
        {server.url ? (
          <DialogRow label="URL" mono>
            {server.url}
          </DialogRow>
        ) : null}
      </div>

      {server.error ? <div className="rounded-md bg-danger-bg px-3 py-2 text-body-sm break-words text-danger">{server.error}</div> : null}

      {signIn ? (
        <SignInSteps signIn={signIn} busy={busy} onFinish={onFinishSignIn} onCancel={onCancelSignIn} onOpenUrl={onOpenUrl} />
      ) : needsAuth ? (
        <div className="rounded-md bg-warning-bg px-3 py-2 text-body-sm text-fg-2">
          This server needs a sign-in.{canManage ? ' Sign in runs Claude Code’s own sign-in for it on the gateway.' : ''}
        </div>
      ) : null}

      {canManage ? (
        <div className="flex flex-wrap gap-2">
          {needsAuth && !signIn ? (
            <Button size="sm" disabled={busy} onClick={onStartSignIn}>
              {busy ? <Spinner className="size-3 text-current" /> : <KeyRound className="size-3" />}
              Sign in
            </Button>
          ) : null}
          <Button variant="outline" size="sm" disabled={busy} onClick={() => onAct('reconnect')}>
            {busy ? <Spinner className="size-3 text-current" /> : <RotateCw className="size-3" />}
            Reconnect
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => onAct(disabled ? 'enable' : 'disable')}>
            {disabled ? <Power className="size-3" /> : <PowerOff className="size-3" />}
            {disabled ? 'Enable' : 'Disable'}
          </Button>
          {remote && !needsAuth ? (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => onAct('sign-out')}>
              <LogOut className="size-3" />
              Sign out
            </Button>
          ) : null}
        </div>
      ) : null}

      <div>
        <h3 className="text-label font-medium text-fg-3">Tools</h3>
        {!server.tools?.length ? (
          <p className="py-2 text-body-sm text-fg-4">
            {server.status === 'connected' ? 'This server exposes no tools.' : 'Tools are listed once the server connects.'}
          </p>
        ) : (
          <ul className="mt-1 flex flex-col">
            {server.tools.map((t) => (
              <li key={t.name}>
                <button
                  type="button"
                  onClick={() => onSelectTool(t.name)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-hover"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-label text-fg-1">{t.name}</span>
                  {t.title ? <span className="min-w-0 shrink truncate text-label text-fg-4">{t.title}</span> : null}
                  <ChevronRight className="size-3.5 shrink-0 text-fg-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function SignInSteps({
  signIn,
  busy,
  onFinish,
  onCancel,
  onOpenUrl,
}: {
  signIn: McpPendingSignIn
  busy: boolean
  onFinish: (url: string) => void
  onCancel: () => void
  onOpenUrl?: (url: string) => boolean | void
}) {
  const [opened, setOpened] = useState(false)
  const [url, setUrl] = useState('')
  const open = () => {
    setOpened(true)
    if (!onOpenUrl?.(signIn.authUrl)) {
      window.open(signIn.authUrl, '_blank', 'noopener,noreferrer')
    }
  }
  return (
    <form
      className="flex flex-col gap-3 rounded-md border border-border px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (url.trim() !== '') {
          onFinish(url.trim())
        }
      }}
    >
      <p className="text-label text-fg-3">1. Open the sign-in page and sign in to {signIn.server}.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant={opened ? 'outline' : 'default'} onClick={open}>
          <ExternalLink className="size-3" />
          Open sign-in page
        </Button>
        <CopyLink url={signIn.authUrl} />
      </div>
      {signIn.callbackExpected ? (
        <>
          <div className="flex items-center gap-2 text-label text-fg-4">
            <Spinner className="size-3" />
            Waiting for the server to connect
          </div>
          <label className="flex flex-col gap-1 text-label text-fg-3">
            2. Browser not on the gateway’s machine? Its last page fails to load: paste that page’s address here.
            <Input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="http://localhost:…/callback?code=…"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              className="font-mono"
            />
          </label>
        </>
      ) : (
        <p className="text-label text-fg-3">2. This connector finishes its sign-in on claude.ai; press Reconnect afterwards.</p>
      )}
      <p className="text-label text-fg-4">Claude Code keeps the token on the gateway; WorkerDeck only passes the link and the address along.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        {signIn.callbackExpected ? (
          <Button type="submit" size="sm" disabled={busy || url.trim() === ''}>
            {busy ? <Spinner className="size-3 text-current" /> : null}
            Finish sign-in
          </Button>
        ) : null}
      </div>
    </form>
  )
}

function ToolView({ tool }: { tool: McpServerToolInfo }) {
  const annotations = tool.annotations
  return (
    <div className="flex flex-col gap-3">
      {tool.title ? <p className="text-body-sm font-medium text-fg-1">{tool.title}</p> : null}
      {tool.description ? (
        <p className="text-body-sm whitespace-pre-wrap text-fg-2">{tool.description}</p>
      ) : (
        <p className="text-body-sm text-fg-4">This tool carries no description.</p>
      )}
      {annotations ? (
        <div className="flex flex-wrap gap-1.5">
          {annotations.readOnly ? <Badge variant="success">read-only</Badge> : null}
          {annotations.destructive ? <Badge variant="danger">destructive</Badge> : null}
          {annotations.openWorld ? <Badge variant="warning">open world</Badge> : null}
        </div>
      ) : null}
      {tool.inputSchema !== undefined ? (
        <div>
          <h3 className="text-label font-medium text-fg-3">Parameters</h3>
          <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-surface px-3 py-2 text-label text-fg-2">
            {safeSchema(tool.inputSchema)}
          </pre>
        </div>
      ) : (
        <p className={cn('text-label text-fg-4')}>
          Parameters aren’t available: this engine names and describes each tool but reports no input schema.
        </p>
      )}
    </div>
  )
}

function safeSchema(schema: unknown): string {
  try {
    return JSON.stringify(schema, null, 2)
  } catch {
    return String(schema)
  }
}
