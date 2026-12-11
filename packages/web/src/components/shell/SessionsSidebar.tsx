import { useMemo, useRef, useState } from 'react'
import { useNavigate, useRouterState, useSearch } from '@tanstack/react-router'
import {
  NEW_CONVERSATION_HINT,
  STATUS_LABEL_EMOJI_MAX,
  STATUS_LABEL_TEXT_MAX,
  filterRows,
  sessionLabel,
  splitArchived,
  splitArchivedProjects,
  type HostRelays,
  type ProjectRef,
  type SessionRow,
  type SessionTask,
  type StatusLabelInput,
  errorMessage,
} from '@workerdeck/protocol'
import {
  runTeamMove,
  teamMoveMessage,
  withdrawTeamInvitation,
  type TeamInvitation,
  type TeamMoveOutcome,
  type WorkerDeckClient,
} from '@workerdeck/client'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  Empty,
  EngineIcon,
  GoalDialog,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  SessionBrowser,
  type TeamMove,
  SessionFiltersButton,
  SessionStatusIcon,
  cn,
  toast,
  AvatarDialog,
  faceProjectOf,
  alreadyInTeam,
  crossOwnerDrop,
  rowOwner,
  conversationRecovery,
  startNewConversation,
  uncertainPromptOf,
  useDiscardConfirmation,
  type ConversationRecovery,
} from '@workerdeck/ui'
import { Archive, ArrowLeft, ChevronDown, FolderPlus, History, Layers, RefreshCw, Search } from 'lucide-react'
import { NewAgentDialog } from '@/components/NewAgentDialog.tsx'
import { NewProjectDialog } from '@/components/NewProjectDialog.tsx'
import { ConversationsDialog, PastAgentsDialog, type ConversationsTarget } from '@/components/ConversationsDialog.tsx'
import { DeleteAgentDialog, type DeleteAgentTarget } from '@/components/DeleteAgentDialog.tsx'
import { SessionCardMenu, teamLeads, teamMembers, type CardAction } from './SessionCardMenu.tsx'
import { SidebarBody, SidebarFrame } from './SidebarFrame.tsx'
import { clientFor, hostById, primaryHost } from '@/lib/hosts.ts'
import { getSearchShown, setSearchShown } from '@/lib/sidebar.ts'
import { useProjectIcons } from '@workerdeck/react'
import { useHostProjects, useSessionRows, useSessions, type HostSnapshot } from '@/hooks/useSessions.ts'
import { useHostMeta } from '@/hooks/useHostMeta.ts'
import { useViewConfig } from '@/hooks/useViewConfig.ts'

export function SessionsSidebar() {
  const navigate = useNavigate()
  const activeId = useRouterState({
    select: (s) => s.location.pathname.match(/^\/sessions\/[^/]+\/(.+)$/)?.[1] ?? undefined,
  })
  // `strict: false` because this sidebar sits above the route that declares the param.
  const activeSubagentId = useSearch({ strict: false }).subagent
  const activeShellId = useSearch({ strict: false }).shell
  const { snapshots, refresh } = useSessions()
  const { relays, agentDefaults, keepAwake } = useHostMeta()
  const allRows = useSessionRows(snapshots)
  const allProjects = useHostProjects(snapshots)
  // The archived projects draw in the same list, on their own, while `showArchived` is on.
  const [showArchived, setShowArchived] = useState(false)
  const splitRows = useMemo(() => splitArchived(allRows), [allRows])
  const splitProjects = useMemo(() => splitArchivedProjects(allProjects), [allProjects])
  const rows = showArchived ? splitRows.archived : splitRows.active
  const projects = showArchived ? splitProjects.archived : splitProjects.active
  // `clientFor` is module scope and stable, so it is not a dependency that would re-fire the fetch.
  const projectIcons = useProjectIcons(allRows, clientFor)
  const failures = snapshots.filter((s) => s.error !== undefined)
  const primary = primaryHost()
  const [config, setConfig] = useViewConfig()
  const [creatingAgent, setCreatingAgent] = useState(false)
  const [creatingProject, setCreatingProject] = useState(false)
  const [projectHostId, setProjectHostId] = useState<string>()
  const [renaming, setRenaming] = useState<SessionRow>()
  const [labeling, setLabeling] = useState<SessionRow>()
  const [goalFor, setGoalFor] = useState<SessionRow>()
  const [avatarFor, setAvatarFor] = useState<SessionRow>()
  const [deleting, setDeleting] = useState<DeleteAgentTarget>()
  const [conversationsOf, setConversationsOf] = useState<ConversationsTarget>()
  const discard = useDiscardConfirmation()
  const [pastAgents, setPastAgents] = useState(false)
  const [crossing, setCrossing] = useState<CrossOwnerQuestion>()
  // Kept after close so the dialog does not re-render against another gateway while it fades out.
  const [target, setTarget] = useState<{ hostId?: string; cwd?: string }>({})
  const startAgent = (next: { hostId?: string; cwd?: string }) => {
    setTarget(next)
    setCreatingAgent(true)
  }
  const createHostId = target.hostId ?? primary?.id
  const createGatewayName = target.hostId && snapshots.length > 1 ? hostById(target.hostId)?.name : undefined
  const projectHost = projectHostId ?? primary?.id
  const openCreated = (id: string) => {
    if (!createHostId) {
      return
    }
    void navigate({
      to: '/sessions/$hostId/$sessionId',
      params: { hostId: createHostId, sessionId: id },
      search: {},
    })
  }
  const [searchOpen, setSearchOpen] = useState(getSearchShown)
  // The rail renders rows itself, so it has to apply the filter `SessionBrowser` would: collapsing must not widen the list.
  const visible = useMemo(() => filterRows(rows, config), [rows, config])

  const open = (row: SessionRow) =>
    void navigate({
      to: '/sessions/$hostId/$sessionId',
      params: { hostId: row.hostId, sessionId: row.info.id },
      // Cleared explicitly, because an omitted `search` inherits the current one and would carry a framed sub-agent along.
      search: {},
    })

  // The current conversation opens the session itself, a past one by its number, read-only.
  const openConversation = (agent: ConversationsTarget, n: number, current: boolean) => {
    setConversationsOf(undefined)
    setPastAgents(false)
    void navigate({
      to: '/sessions/$hostId/$sessionId',
      params: { hostId: agent.hostId, sessionId: agent.sessionId },
      search: current && !agent.deleted ? {} : { conversation: n },
    })
  }

  const subagentNonce = useRef(0)
  const openSubagent = (row: SessionRow, toolUseId: string) =>
    void navigate({
      to: '/sessions/$hostId/$sessionId',
      params: { hostId: row.hostId, sessionId: row.info.id },
      search: { subagent: toolUseId, sn: ++subagentNonce.current },
    })

  const shellNonce = useRef(0)
  const openShell = (row: SessionRow, shellId: string) =>
    void navigate({
      to: '/sessions/$hostId/$sessionId',
      params: { hostId: row.hostId, sessionId: row.info.id },
      search: { shell: shellId, shn: ++shellNonce.current },
    })

  const killShell = (row: SessionRow, shellId: string) => {
    void clientFor(row.hostId)
      ?.killShell(row.info.id, shellId)
      .then(() => refresh())
      .catch((e: unknown) => toast.error(errorMessage(e, 'Kill failed')))
  }

  const shellAgentWrite = (row: SessionRow, shellId: string, enabled: boolean) => {
    void clientFor(row.hostId)
      ?.setShellAgentWrite(row.info.id, shellId, enabled)
      .then(() => refresh())
      .catch((e: unknown) => toast.error(errorMessage(e, enabled ? 'Grant failed' : 'Revoke failed')))
  }

  const shellKeepAwake = (row: SessionRow, shellId: string, enabled: boolean) => {
    void clientFor(row.hostId)
      ?.setShellKeepAwake(row.info.id, shellId, enabled)
      .then(() => refresh())
      .catch((e: unknown) => toast.error(errorMessage(e, 'Keep awake failed')))
  }

  const rename = (row: SessionRow, title: string) => {
    void clientFor(row.hostId)
      ?.updateSession(row.info.id, { title: title || null })
      .then(() => refresh())
      .catch((e: unknown) => toast.error(errorMessage(e, 'Rename failed')))
  }

  const renameAgent = (row: SessionRow, name: string) => {
    const agent = row.info.agent
    if (agent && name) {
      agentCall(row, 'Rename failed', (client) => client.updateAgent(agent.id, { name }))
    }
  }

  // Asks before a join between two owners' agents, never for a reorder inside a team; false when the person declines.
  const confirmCrossOwner = (move: TeamMove) =>
    !crossOwnerDrop(move.row, move.lead, relays) || alreadyInTeam(move.row, move.lead)
      ? Promise.resolve(true)
      : new Promise<boolean>((resolve) => setCrossing({ move, resolve }))

  const offerWithdraw = (invitation: TeamInvitation) =>
    toast('The invitation is still open', {
      duration: 15_000,
      action: {
        label: 'Withdraw invitation',
        onClick: () =>
          void withdrawTeamInvitation(invitation, clientFor)
            .then(() => toast.success('Invitation withdrawn'))
            .catch((e: unknown) => toast.error(errorMessage(e, 'Could not withdraw the invitation')))
            .finally(() => void refresh()),
      },
    })

  // Rejects with the gateway's message, which the list draws under the card it was dropped on.
  const teamMove = async (move: TeamMove) => {
    const lead = move.lead?.info.agent?.id ?? null
    if (!(await confirmCrossOwner(move))) {
      return
    }
    const failure = lead ? 'Could not join the team' : 'Could not leave the team'
    let outcome: TeamMoveOutcome
    try {
      outcome = await runTeamMove(
        {
          mover: {
            hostId: move.row.hostId,
            sessionId: move.row.info.id,
            agentId: move.row.info.agent?.id,
            owner: rowOwner(move.row, relays),
          },
          lead: lead && move.lead ? { hostId: move.lead.hostId, agentId: lead } : null,
          order: move.order,
          siblings: (move.siblings ?? []).flatMap(({ row, order }) =>
            row.info.agent ? [{ hostId: row.hostId, agentId: row.info.agent.id, order }] : [],
          ),
          ...(crossOwnerDrop(move.row, move.lead, relays) ? { crossOwner: true as const } : {}),
        },
        clientFor,
        (hostId) => relays[hostId],
      )
    } catch (e) {
      throw new Error(errorMessage(e, failure), { cause: e })
    } finally {
      void refresh()
    }
    const message = teamMoveMessage(outcome)
    if (outcome.invitation?.state === 'open') {
      offerWithdraw(outcome.invitation)
    }
    if (outcome.committed !== 'yes') {
      throw new Error(message ?? failure)
    }
    if (message) {
      toast.warning(message)
    }
  }

  const agentCall = (row: SessionRow, failure: string, call: (client: WorkerDeckClient) => Promise<unknown>) => {
    const client = clientFor(row.hostId)
    if (!client) {
      return
    }
    void call(client)
      .then(() => void refresh())
      .catch((e: unknown) => toast.error(errorMessage(e, failure)))
  }

  const archiveProject = ({ hostId, root }: ProjectRef, archived: boolean) => {
    void clientFor(hostId)
      ?.archiveProject({ root, archived })
      .then(() => refresh())
      .catch((e: unknown) => toast.error(errorMessage(e, archived ? 'Could not archive the project' : 'Could not restore the project')))
  }

  const removeProject = ({ hostId, root }: ProjectRef) => {
    void clientFor(hostId)
      ?.removeProject(root)
      .then(() => refresh())
      .catch((e: unknown) => toast.error(errorMessage(e, 'Could not remove the project')))
  }

  const newConversation = (row: SessionRow) => {
    const client = clientFor(row.hostId)
    if (!client) {
      return
    }
    const expectedGeneration = row.info.conversation ?? 1
    void startNewConversation(client, row.info.id, { expectedGeneration }, discard.confirm)
      .then((started) => {
        if (started) {
          toast.success(`New conversation started. ${NEW_CONVERSATION_HINT}`)
        }
      })
      .catch((e: unknown) => {
        const message = errorMessage(e, 'Could not start a new conversation')
        const uncertain = uncertainPromptOf(e)
        if (uncertain) {
          const settle = (send: boolean) =>
            agentCall(row, send ? 'Could not send the message again' : 'Could not dismiss the message', (pending) =>
              pending.settlePendingPrompt(row.info.id, send, uncertain.promptConversation),
            )
          toast.error(message, {
            action: { label: 'Send again', onClick: () => settle(true) },
            cancel: { label: 'Dismiss', onClick: () => settle(false) },
          })
          return
        }
        if (message.includes('retry starting it first')) {
          toast.error(message, {
            action: {
              label: 'Retry start',
              onClick: () =>
                agentCall(row, 'Could not start the new conversation', (retry) =>
                  retry.retryConversationStart(row.info.id, expectedGeneration),
                ),
            },
          })
          return
        }
        toast.error(message, { action: { label: 'Try again', onClick: () => newConversation(row) } })
      })
      .finally(() => void refresh())
  }

  const onCardAction = (row: SessionRow, action: CardAction) => {
    const agent = row.info.agent
    switch (action.kind) {
      case 'rename': {
        setRenaming(row)
        break
      }
      case 'status': {
        setLabeling(row)
        break
      }
      case 'avatar': {
        setAvatarFor(row)
        break
      }
      case 'set-goal': {
        setGoalFor(row)
        break
      }
      case 'clear-goal': {
        agentCall(row, 'Could not clear the goal', (client) => client.clearGoal(row.info.id, row.info.conversation))
        break
      }
      case 'pause-goal': {
        agentCall(row, action.paused ? 'Could not pause the goal' : 'Could not resume the goal', (client) =>
          client.pauseGoal(row.info.id, action.paused, row.info.conversation),
        )
        break
      }
      case 'sleep': {
        agentCall(row, 'Sleep failed', (client) => client.sleepSession(row.info.id))
        break
      }
      case 'close': {
        agentCall(row, 'Delete failed', (client) => client.deleteSession(row.info.id))
        break
      }
      case 'join': {
        teamMove({ row, lead: action.lead }).catch((e: unknown) => toast.error(errorMessage(e, 'Could not join the team')))
        break
      }
      case 'sharing': {
        if (agent) {
          agentCall(row, 'Could not change sharing', (client) => client.updateAgent(agent.id, { sharing: action.sharing }))
        }
        break
      }
      case 'leave': {
        if (agent) {
          agentCall(row, 'Could not leave the team', (client) => client.updateAgent(agent.id, { lead: null }))
        }
        break
      }
      case 'dissolve': {
        const members = teamMembers(row, allRows)
        agentCall(row, 'Could not dissolve the team', async (client) => {
          for (const member of members) {
            await client.updateAgent(member.info.agent!.id, { lead: null })
          }
        })
        break
      }
      case 'new-conversation': {
        newConversation(row)
        break
      }
      case 'retry-start': {
        agentCall(row, 'Could not start the new conversation', (client) => client.retryConversationStart(row.info.id, action.n))
        break
      }
      case 'undelivered': {
        agentCall(row, action.send ? 'Could not send the message again' : 'Could not dismiss the message', (client) =>
          client.settlePendingPrompt(row.info.id, action.send, action.n),
        )
        break
      }
      case 'conversations': {
        setConversationsOf(conversationsTarget(row))
        break
      }
      case 'delete': {
        if (agent) {
          setDeleting({ hostId: row.hostId, agentId: agent.id, name: agent.name, conversation: row.info.conversation ?? 1 })
        }
        break
      }
    }
  }

  const toggleSearch = () => {
    const next = !searchOpen
    setSearchOpen(next)
    setSearchShown(next)
    if (!next && config.search) {
      setConfig({ ...config, search: '' })
    }
  }

  const stopTask = (row: SessionRow, toolUseId: string) => {
    void clientFor(row.hostId)
      ?.stopTask(row.info.id, toolUseId)
      .then(() => refresh())
      .catch((e: unknown) => toast.error(errorMessage(e, 'Stop failed')))
  }

  const revealNonce = useRef(0)
  const openTask = (row: SessionRow, task: SessionTask) =>
    void navigate({
      to: '/sessions/$hostId/$sessionId',
      params: { hostId: row.hostId, sessionId: row.info.id },
      search: task.toolUseId ? { reveal: task.toolUseId, rn: ++revealNonce.current } : {},
    })

  const newProject = (
    <Button variant="ghost" size="icon-sm" aria-label="New project" title="New project" onClick={() => setCreatingProject(true)}>
      <FolderPlus className="size-4" />
    </Button>
  )
  const create = (
    <span className="flex items-center">
      {newProject}
      <Menu>
        <MenuTrigger
          render={
            <Button variant="ghost" size="icon-sm" aria-label="More ways to start" title="New project or past agents" className="w-4">
              <ChevronDown className="size-3" />
            </Button>
          }
        />
        <MenuContent>
          <MenuItem onClick={() => setCreatingProject(true)}>
            <FolderPlus className="size-3.5 text-fg-3" /> New project…
          </MenuItem>
          <MenuItem onClick={() => setPastAgents(true)}>
            <History className="size-3.5 text-fg-3" /> Past agents…
          </MenuItem>
          <MenuItem onClick={() => setShowArchived(true)}>
            <Archive className="size-3.5 text-fg-3" /> Archived projects
          </MenuItem>
        </MenuContent>
      </Menu>
    </span>
  )

  return (
    <>
      <SidebarFrame
        section="sessions"
        title="Sessions"
        railActions={newProject}
        actions={
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={searchOpen ? 'Hide search' : 'Search sessions'}
              aria-pressed={searchOpen}
              onClick={toggleSearch}
            >
              <Search className={cn('size-3.5', searchOpen && 'text-fg-1')} />
            </Button>
            <SessionFiltersButton config={config} onConfigChange={setConfig} rows={rows} />
            <Button variant="ghost" size="icon-sm" aria-label="Refresh" onClick={() => void refresh()}>
              <RefreshCw className="size-3.5" />
            </Button>
            {create}
          </>
        }
        rail={visible.map((row) => (
          <button
            key={row.info.id}
            type="button"
            title={`${sessionLabel(row.info)} - ${row.state}`}
            aria-label={sessionLabel(row.info)}
            onClick={() => open(row)}
            className={cn(
              'flex w-full flex-col items-center gap-0.5 border-l-2 py-1.5',
              row.info.id === activeId ? 'border-l-accent bg-row-active' : 'border-l-transparent hover:bg-row-hover',
            )}
          >
            <EngineIcon engine={row.adapter} model={row.info.model} className="size-4" />
            <SessionStatusIcon row={row} />
          </button>
        ))}
      >
        {failures.map(({ host, error }) => (
          <div key={host.id} className="mx-2 mb-2 rounded-md bg-danger-bg px-2 py-1.5 text-label text-danger">
            Can’t reach {host.name}: {error}
          </div>
        ))}

        <SidebarBody>
          {showArchived ? (
            <button
              type="button"
              onClick={() => setShowArchived(false)}
              className="mx-2 mb-1 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-label text-fg-2 hover:bg-row-hover"
            >
              <ArrowLeft className="size-3.5" /> Archived projects
            </button>
          ) : null}
          <SessionBrowser
            rows={rows}
            config={config}
            onConfigChange={setConfig}
            showControls={false}
            showSearch={searchOpen}
            autoFocusSearch
            projectIcons={projectIcons}
            activeId={activeId}
            activeSubagentId={activeSubagentId}
            activeShellId={activeShellId}
            onSelect={open}
            onSelectSubagent={openSubagent}
            onSelectTask={openTask}
            onStopTask={stopTask}
            onSelectShell={openShell}
            onKillShell={killShell}
            onShellAgentWrite={shellAgentWrite}
            onShellKeepAwake={shellKeepAwake}
            onArchiveGroup={archiveProject}
            onCreateInGroup={showArchived ? undefined : (ref) => startAgent({ hostId: ref.hostId, ...(ref.root ? { cwd: ref.root } : {}) })}
            projects={projects}
            onRemoveGroup={removeProject}
            worktreeSource={clientFor}
            onRename={rename}
            onRenameAgent={renameAgent}
            onTeamMove={teamMove}
            relays={relays}
            keepAwake={keepAwake}
            onAgentConversations={(row) => setConversationsOf(conversationsTarget(row))}
            rowMenu={(row) => (
              <SessionCardMenu
                row={row}
                rows={allRows}
                allowShared={agentDefaults[row.hostId]?.allowShared !== false}
                loadRecovery={() => loadRecovery(row)}
                onAction={(action) => onCardAction(row, action)}
              />
            )}
            emptyState={
              showArchived ? (
                <Empty icon={<Archive />} title="No archived projects" description={<>Archive a project from its heading to put it aside here.</>} />
              ) : (
                <Empty icon={<Layers />} title="No projects yet" description={<>Start a project from the button above.</>} />
              )
            }
          />
        </SidebarBody>
      </SidebarFrame>

      <NewAgentDialog
        open={creatingAgent}
        onOpenChange={setCreatingAgent}
        leads={teamLeads(allRows, createHostId)}
        agentDefaults={createHostId ? agentDefaults[createHostId] : undefined}
        target={target}
        gatewayName={createGatewayName}
        onCreated={(id) => {
          setCreatingAgent(false)
          openCreated(id)
          void refresh()
        }}
      />

      <NewProjectDialog
        open={creatingProject}
        onOpenChange={setCreatingProject}
        hostId={projectHost}
        sessions={snapshots.find((snap) => snap.host.id === projectHost)?.sessions ?? []}
        gateways={createGateways(snapshots, projectHost)}
        onGatewayChange={setProjectHostId}
        onCreated={() => {
          setCreatingProject(false)
          void refresh()
        }}
      />

      <AvatarDialog
        client={avatarFor ? clientFor(avatarFor.hostId) : undefined}
        agent={avatarFor?.info.agent && { ...avatarFor.info.agent, project: faceProjectOf(avatarFor.info) }}
        onClose={() => setAvatarFor(undefined)}
        onChanged={() => void refresh()}
      />

      <StatusDialog
        row={labeling}
        onClose={() => setLabeling(undefined)}
        onSave={(row, statusLabel) =>
          agentCall(row, 'Could not set the status', (client) => client.updateSession(row.info.id, { statusLabel }))
        }
      />

      <GoalDialog
        open={goalFor !== undefined}
        capabilities={goalFor?.info.capabilities?.goals}
        goal={goalFor?.info.goal}
        name={goalFor ? (goalFor.info.agent?.name ?? goalFor.info.title) : undefined}
        onClose={() => setGoalFor(undefined)}
        onSave={(goal) => {
          const row = goalFor
          if (row) {
            agentCall(row, 'Could not set the goal', async (client) => {
              const response = await client.setGoal(row.info.id, goal, row.info.conversation)
              if (response.pending) {
                toast('Goal sent. It starts when the engine confirms it.')
              }
            })
          }
        }}
      />

      <RenameDialog
        row={renaming}
        onClose={() => setRenaming(undefined)}
        onRename={(row, name) => (row.info.agent ? renameAgent(row, name) : rename(row, name))}
      />

      <CrossOwnerDialog
        question={crossing}
        relays={relays}
        onAnswer={(yes) => {
          crossing?.resolve(yes)
          setCrossing(undefined)
        }}
      />

      {discard.dialog}
      <DeleteAgentDialog target={deleting} onClose={() => setDeleting(undefined)} onDeleted={() => void refresh()} />

      <ConversationsDialog
        target={conversationsOf}
        onClose={() => setConversationsOf(undefined)}
        onOpen={(agent, row) => openConversation(agent, row.n, row.current)}
      />

      <PastAgentsDialog
        open={pastAgents}
        onClose={() => setPastAgents(false)}
        onPick={(agent) => {
          setPastAgents(false)
          setConversationsOf(agent)
        }}
      />
    </>
  )
}

type CrossOwnerQuestion = { move: TeamMove; resolve: (yes: boolean) => void }

async function loadRecovery(row: SessionRow): Promise<ConversationRecovery | undefined> {
  const answer = await clientFor(row.hostId)
    ?.conversations(row.info.id)
    .catch(() => undefined)
  return answer && conversationRecovery(answer)
}

function createGateways(snapshots: HostSnapshot[], selected: string | undefined): { id: string; name: string }[] {
  const gateways = snapshots.map((snap) => ({ id: snap.host.id, name: snap.host.name }))
  return [...gateways.filter((g) => g.id === selected), ...gateways.filter((g) => g.id !== selected)]
}

function conversationsTarget(row: SessionRow): ConversationsTarget {
  const name = row.info.agent?.name ?? row.info.title ?? row.info.id.slice(0, 8)
  return { hostId: row.hostId, sessionId: row.info.id, name, ...(row.info.title ? { title: row.info.title } : {}) }
}

function CrossOwnerDialog({
  question,
  relays,
  onAnswer,
}: {
  question?: CrossOwnerQuestion
  relays: HostRelays
  onAnswer: (yes: boolean) => void
}) {
  const move = question?.move
  const mover = move ? (move.row.info.agent?.name ?? sessionLabel(move.row.info)) : ''
  const lead = move?.lead?.info.agent?.name ?? 'that lead'
  const moverOwner = move ? (rowOwner(move.row, relays) ?? 'no owner') : ''
  const leadOwner = move?.lead ? (rowOwner(move.lead, relays) ?? 'no owner') : ''
  return (
    <AlertDialog open={question !== undefined} onOpenChange={(next) => !next && onAnswer(false)}>
      <AlertDialogContent>
        <AlertDialogTitle>Join {lead}&apos;s team across owners?</AlertDialogTitle>
        <AlertDialogDescription>
          {mover} belongs to {moverOwner}, {lead} to {leadOwner}. In one team they can message each other; shells, files and approvals stay
          on their own gateway.
        </AlertDialogDescription>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={() => onAnswer(false)}>
            Cancel
          </Button>
          <Button onClick={() => onAnswer(true)}>Join across owners</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function RenameDialog({
  row,
  onClose,
  onRename,
}: {
  row?: SessionRow
  onClose: () => void
  onRename: (row: SessionRow, name: string) => void
}) {
  return (
    <Dialog open={row !== undefined} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={row?.info.agent ? 'Rename agent' : 'Rename session'} />
        <DialogBody>{row ? <RenameForm key={row.info.id} row={row} onClose={onClose} onRename={onRename} /> : null}</DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function RenameForm({
  row,
  onClose,
  onRename,
}: {
  row: SessionRow
  onClose: () => void
  onRename: (row: SessionRow, name: string) => void
}) {
  const agent = row.info.agent
  const [value, setValue] = useState(agent ? agent.name : (row.info.title ?? ''))
  const name = value.trim()
  const submit = () => {
    if (agent && !name) {
      return
    }
    onRename(row, name)
    onClose()
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <Input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={agent ? 'Agent name' : 'Session name'}
        spellCheck={false}
      />
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={agent !== undefined && !name}>
          Rename
        </Button>
      </div>
    </form>
  )
}

function StatusDialog({
  row,
  onClose,
  onSave,
}: {
  row?: SessionRow
  onClose: () => void
  onSave: (row: SessionRow, label: StatusLabelInput | null) => void
}) {
  return (
    <Dialog open={row !== undefined} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title="Status" />
        <DialogBody>{row ? <StatusForm key={row.info.id} row={row} onClose={onClose} onSave={onSave} /> : null}</DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function StatusForm({
  row,
  onClose,
  onSave,
}: {
  row: SessionRow
  onClose: () => void
  onSave: (row: SessionRow, label: StatusLabelInput | null) => void
}) {
  const [emoji, setEmoji] = useState(row.info.statusLabel?.emoji ?? '')
  const [text, setText] = useState(row.info.statusLabel?.text ?? '')
  const save = (label: StatusLabelInput | null) => {
    onSave(row, label)
    onClose()
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        save(text.trim() ? { text: text.trim(), ...(emoji.trim() ? { emoji: emoji.trim() } : {}) } : null)
      }}
    >
      <div className="flex gap-2">
        <Input
          value={emoji}
          onChange={(e) => setEmoji(e.target.value)}
          placeholder="🙂"
          aria-label="Emoji"
          maxLength={STATUS_LABEL_EMOJI_MAX}
          className="w-12 text-center"
        />
        <Input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="What is this session doing?"
          aria-label="Status"
          maxLength={STATUS_LABEL_TEXT_MAX}
          spellCheck={false}
        />
      </div>
      <p className="text-label text-fg-4">Shown under the name in the session list. The agent can change it with set_status.</p>
      <div className="flex justify-end gap-2">
        {row.info.statusLabel ? (
          <Button variant="outline" onClick={() => save(null)}>
            Clear
          </Button>
        ) : null}
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  )
}
