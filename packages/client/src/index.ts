import type {
  AgentFace,
  WorktreeArchivePreflight,
  WorktreeArchiveRequest,
  WorktreeInventory,
  AgentInfo,
  AgentResponse,
  CompleteAccountRequest,
  CompleteAccountResponse,
  RenameOwnerRequest,
  SetGeminiKeyRequest,
  RenameOwnerResponse,
  ConnectAccountResponse,
  ConversationHistoryResponse,
  ConversationsResponse,
  CreateAgentRequest,
  DiscardAndCutRequest,
  NewConversationRequest,
  NewConversationResponse,
  RetireAgentRequest,
  RetiredAgentInfo,
  UpdateAgentRequest,
  CreateJobRequest,
  CreateProfileRequest,
  CreateSessionRequest,
  JobInfo,
  FindHostFilesResponse,
  GoalResponse,
  PauseGoalRequest,
  SetGoalRequest,
  HostSearchEvent,
  HostSearchRequest,
  GatewayMeta,
  GetProfileResponse,
  ListHostDirResponse,
  ListHostRootsResponse,
  ListProfilesResponse,
  ListSessionFilesResponse,
  McpServerActionRequest,
  McpServersResponse,
  McpServerStatusInfo,
  PeerSessionSummary,
  PeerSessionsResponse,
  MessageAttachment,
  ReadHostFileResponse,
  UploadAttachmentResponse,
  WriteHostFileRequest,
  WriteHostFileResponse,
  HostEntryResponse,
  ProfileInfo,
  QueueStats,
  ResolvePermissionRequest,
  ShellInfo,
  UpdateSessionRequest,
  SubmitExecutionResultRequest,
  SubmitExecutionResultResponse,
  SaveProfileResponse,
  SdkSessionSummary,
  SessionFileInfo,
  SessionInfo,
  UpdateProfileRequest,
  ToolResultBlock,
  UnconfirmedInputRefusal,
  EraseConversationResponse,
  ProjectIdentity,
  ProjectArchiveRequest,
  ProjectEntry,
  CreateProjectRequest,
  CreateProjectResponse,
  ListSessionsResponse,
  ProjectIdentityRequest,
  SessionSettingsPatch,
  UpdateSessionResponse,
} from '@workerdeck/protocol'
import {
  GENERATION_HEADER,
  INPUT_CHANGED_CODE,
  PROJECT_ARCHIVE_ROUTE,
  PROJECT_IDENTITY_ROUTE,
  PROJECTS_ROUTE,
  projectsQuery,
  projectIdentityQuery,
  UNCONFIRMED_INPUT_CODE,
  WORKTREES_ARCHIVE_ROUTE,
  WORKTREES_ROUTE,
  worktreeArchiveQuery,
  worktreesQuery,
} from '@workerdeck/protocol'
import { SessionHandle, type AttachOptions } from './session-handle.ts'
import { QueueHandle } from './queue-handle.ts'
import { sessionWsUrl } from './ws-url.ts'

type ToolResultResponse = { seq: number; toolUseId: string; content: ToolResultBlock['content']; isError: boolean }

export type FetchBody = NonNullable<NonNullable<Parameters<typeof fetch>[1]>['body']>

export type ClientOptions = {
  baseUrl: string
  headers?: Record<string, string>
  buildWsUrl?: (sessionId: string, afterSeq: number, truncateResults?: boolean, imageRefs?: boolean, conversation?: number) => string
  buildQueueWsUrl?: () => string
  WebSocketImpl?: typeof WebSocket
  fetchImpl?: typeof fetch
}

export class WorkerDeckError extends Error {
  readonly status: number
  readonly code: string | undefined
  // The refusal's whole JSON body, for one a client acts on (`unconfirmedInputOf`).
  readonly body: Record<string, unknown> | undefined
  constructor(message: string, status: number, body?: Record<string, unknown>) {
    super(message)
    this.name = 'WorkerDeckError'
    this.status = status
    this.code = typeof body?.code === 'string' ? body.code : undefined
    this.body = body
  }
}

// A cut refused because the engine cannot confirm its queued input was consumed (or, on a discard, because input
// arrived since): what the confirmation shows and binds. Undefined for any other error.
export function unconfirmedInputOf(error: unknown): UnconfirmedInputRefusal | undefined {
  if (!(error instanceof WorkerDeckError) || error.status !== 409 || !error.body) {
    return undefined
  }
  const body = error.body
  if (
    (body.code !== UNCONFIRMED_INPUT_CODE && body.code !== INPUT_CHANGED_CODE) ||
    typeof body.conversation !== 'number' ||
    typeof body.inputRevision !== 'string'
  ) {
    return undefined
  }
  return {
    error: error.message,
    code: body.code,
    conversation: body.conversation,
    inputRevision: body.inputRevision,
    pendingInput: typeof body.pendingInput === 'number' ? body.pendingInput : 0,
    mayIncludePeer: body.mayIncludePeer !== false,
  }
}

export class WorkerDeckClient {
  #options: ClientOptions
  #conversations = new Map<string, number>()
  #fetch: typeof fetch
  #WebSocketImpl: typeof WebSocket

  constructor(options: ClientOptions) {
    this.#options = options
    this.#fetch = options.fetchImpl ?? fetch.bind(globalThis)
    this.#WebSocketImpl = options.WebSocketImpl ?? WebSocket
  }

  get identityKey(): string {
    const headers = Object.entries(this.#options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value] as const)
    headers.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return JSON.stringify([this.#options.baseUrl, headers])
  }

  async createSession(request: CreateSessionRequest): Promise<SessionInfo> {
    return await this.#pick('POST', '/sessions', 'session', request)
  }

  async listSessions(): Promise<SessionInfo[]> {
    return await this.#pick('GET', '/sessions', 'sessions')
  }

  // The same list with the registered projects beside it (an operator's only; absent from an older gateway): one
  // snapshot, so a heading never flickers between two polls.
  async listSessionsAndProjects(): Promise<{ sessions: SessionInfo[]; projects: ProjectEntry[] }> {
    const body = await this.#call<ListSessionsResponse>('GET', '/sessions')
    return { sessions: body.sessions, projects: body.projects ?? [] }
  }

  async getSession(id: string): Promise<SessionInfo> {
    return await this.#pick('GET', this.#sess(id), 'session')
  }

  async updateSession(id: string, patch: UpdateSessionRequest): Promise<SessionInfo> {
    return await this.#pick('PATCH', this.#sess(id), 'session', patch)
  }

  // What the next conversation starts from; it applies at the next cut, never to the running one. `null` clears a setting.
  async updateSessionSettings(id: string, config: SessionSettingsPatch): Promise<UpdateSessionResponse> {
    return await this.#call('PATCH', this.#sess(id), { config })
  }

  async conversations(id: string): Promise<ConversationsResponse> {
    return await this.#call('GET', this.#sess(id, '/conversations'))
  }

  async conversationHistory(id: string, conversation: number): Promise<ConversationHistoryResponse> {
    return await this.#call('GET', this.#sess(id, `/conversations/${conversation}`))
  }

  // Operator only. Forgets the gateway's copy of a past conversation; n stays, marked unavailable. Refused (409) for the current one.
  async eraseConversation(id: string, conversation: number): Promise<EraseConversationResponse> {
    return await this.#call('DELETE', this.#sess(id, `/conversations/${conversation}`))
  }

  // The cut: conversation n+1 under the same id. `expectedGeneration` is the conversation the caller is looking at.
  async newConversation(id: string, request: NewConversationRequest): Promise<NewConversationResponse> {
    return await this.#call('POST', this.#sess(id, '/conversations'), request)
  }

  // After a person confirmed losing the pending input `unconfirmedInputOf` reported: refused (409) if any arrived since.
  async discardAndCut(id: string, request: DiscardAndCutRequest): Promise<NewConversationResponse> {
    return await this.#call('POST', this.#sess(id, '/conversations/discard'), request)
  }

  // `failureAt`: refused (409) once another attempt replaced the failure the caller showed.
  async retryConversationStart(id: string, expectedGeneration: number, failureAt?: number): Promise<NewConversationResponse> {
    const body = failureAt === undefined ? { expectedGeneration } : { expectedGeneration, failureAt }
    return await this.#call('POST', this.#sess(id, '/conversations/retry'), body)
  }

  async settlePendingPrompt(id: string, send: boolean, expectedGeneration: number): Promise<void> {
    await this.#call('POST', this.#sess(id, '/conversations/pending'), { expectedGeneration, send })
  }

  async sleepSession(id: string): Promise<SessionInfo> {
    return await this.#pick('POST', this.#sess(id, '/sleep'), 'session')
  }

  // A human's goal (`setBy: human`); `pending` while the engine has not confirmed it yet. `conversation` pins the change
  // to the conversation the person was looking at: after a cut the gateway refuses it instead of applying it to n+1.
  async setGoal(id: string, goal: SetGoalRequest, conversation?: number): Promise<GoalResponse> {
    return await this.#call('POST', this.#sess(id, '/goal'), goal, conversation)
  }

  async clearGoal(id: string, conversation?: number): Promise<GoalResponse> {
    return await this.#call('DELETE', this.#sess(id, '/goal'), undefined, conversation)
  }

  async pauseGoal(id: string, paused: boolean, conversation?: number): Promise<GoalResponse> {
    return await this.#call('POST', this.#sess(id, '/goal/pause'), { paused } satisfies PauseGoalRequest, conversation)
  }

  async deleteSession(id: string): Promise<SessionInfo> {
    return await this.#pick('DELETE', this.#sess(id), 'session')
  }

  async listSessionFiles(sessionId: string): Promise<SessionFileInfo[]> {
    return await this.#pick<ListSessionFilesResponse['files']>('GET', this.#sess(sessionId, '/files'), 'files')
  }

  async fetchSessionFile(sessionId: string, path: string): Promise<string> {
    const res = await this.#callRaw(this.sessionFileUrl(sessionId, path), { headers: this.#options.headers }, 'GET file failed')
    return await res.text()
  }

  async uploadAttachment(sessionId: string, file: { name: string; mediaType: string; data: FetchBody }): Promise<MessageAttachment> {
    const url = `${this.#options.baseUrl}${this.#sess(sessionId, '/attachments')}?name=${encodeURIComponent(file.name)}`
    const res = await this.#callRaw(
      url,
      {
        method: 'POST',
        headers: {
          ...this.#generationHeader('POST', this.#sess(sessionId, '/attachments')),
          ...this.#options.headers,
          'content-type': file.mediaType,
        },
        body: file.data,
      },
      'upload failed',
    )
    return ((await res.json()) as UploadAttachmentResponse).attachment
  }

  attachmentUrl(sessionId: string, attachmentId: string): string {
    return `${this.#options.baseUrl}${this.#sess(sessionId, `/attachments/${encodeURIComponent(attachmentId)}`)}`
  }

  producedFileUrl(sessionId: string, fileId: string): string {
    return `${this.#options.baseUrl}${this.#sess(sessionId, `/produced/${encodeURIComponent(fileId)}`)}`
  }

  async readProducedFile(sessionId: string, fileId: string): Promise<Blob> {
    return await this.#blob(this.producedFileUrl(sessionId, fileId), 'produced file request failed')
  }

  projectIconUrl(sessionId: string): string {
    return `${this.#options.baseUrl}${this.#sess(sessionId, '/project/icon')}`
  }

  async projectIcon(sessionId: string): Promise<Blob> {
    return await this.#blob(this.projectIconUrl(sessionId), 'project icon request failed')
  }

  // Operator-only: a gateway without agents, or a scoped caller, answers 404.
  async listAgents(): Promise<AgentInfo[]> {
    return await this.#pick('GET', '/agents', 'agents')
  }

  // Deleted agents, kept for their conversation history.
  async retiredAgents(): Promise<RetiredAgentInfo[]> {
    return await this.#pick('GET', '/agents?retired=1', 'retired')
  }

  async createAgent(request: CreateAgentRequest): Promise<AgentResponse> {
    return await this.#call('POST', '/agents', request)
  }

  async getAgent(id: string): Promise<AgentResponse> {
    return await this.#call('GET', this.#agent(id))
  }

  async updateAgent(id: string, patch: UpdateAgentRequest): Promise<AgentResponse> {
    return await this.#call('PATCH', this.#agent(id), patch)
  }

  // Lead side of a cross-gateway join: a 10 minute invitation for `agent` (`gateway:agentId`) to join this lead.
  // `owner` is the invitee's, when it differs from the lead's: the join is refused unless it matches.
  async inviteRemoteMember(id: string, agent: string, owner?: string): Promise<AgentResponse> {
    return await this.#call('POST', this.#agent(id, '/remote-members'), owner === undefined ? { agent } : { agent, owner })
  }

  // Withdraws only that still-open invitation (409 once the agent joined or a newer invitation replaced it).
  async withdrawInvitation(id: string, agent: string, invite: string): Promise<AgentResponse> {
    return await this.#call('DELETE', this.#agent(id, `/remote-members/${encodeURIComponent(agent)}?invite=${encodeURIComponent(invite)}`))
  }

  async removeRemoteMember(id: string, agent: string): Promise<AgentResponse> {
    return await this.#call('DELETE', this.#agent(id, `/remote-members/${encodeURIComponent(agent)}`))
  }

  async retireAgent(id: string, request: RetireAgentRequest): Promise<{ retired: string[]; released: string[] }> {
    return await this.#call('DELETE', this.#agent(id), request)
  }

  // A new face for the agent: `seed` rolls the same face every time, `face` sets one whole, neither rolls a random one.
  async changeAgentAvatar(id: string, change: { seed?: string; face?: AgentFace } = {}): Promise<AgentResponse> {
    return await this.#call('POST', this.#agent(id, '/avatar'), change)
  }

  // The sessions this one may address, relay included: what its `peers_list` tool answers.
  async listPeers(sessionId: string): Promise<PeerSessionSummary[]> {
    return await this.#pick<PeerSessionsResponse['peers']>('GET', this.#sess(sessionId, '/peers'), 'peers')
  }

  async listMcpServers(sessionId: string): Promise<McpServerStatusInfo[]> {
    return await this.#pick<McpServersResponse['servers']>('GET', this.#sess(sessionId, '/mcp'), 'servers')
  }

  async mcpServerAction(sessionId: string, serverName: string, action: McpServerActionRequest['action']): Promise<McpServerStatusInfo[]> {
    const path = this.#sess(sessionId, `/mcp/${encodeURIComponent(serverName)}`)
    return await this.#pick<McpServersResponse['servers']>('POST', path, 'servers', { action })
  }

  sessionFileUrl(sessionId: string, path: string): string {
    const encoded = path.split('/').filter(Boolean).map(encodeURIComponent).join('/')
    return `${this.#options.baseUrl}${this.#sess(sessionId, `/files/${encoded}`)}`
  }

  async resolvePermission(sessionId: string, requestId: string, decision: ResolvePermissionRequest): Promise<void> {
    await this.#call('POST', this.#sess(sessionId, `/permissions/${encodeURIComponent(requestId)}`), decision)
  }

  async submitExecutionResult(executionId: string, result: SubmitExecutionResultRequest): Promise<SubmitExecutionResultResponse> {
    return await this.#call('POST', `/executions/${encodeURIComponent(executionId)}/result`, result)
  }

  async listProfiles(): Promise<ListProfilesResponse> {
    return await this.#call('GET', '/profiles')
  }

  async getProfile(name: string): Promise<GetProfileResponse> {
    return await this.#call('GET', `/profiles/${encodeURIComponent(name)}`)
  }

  async createProfile(profile: CreateProfileRequest): Promise<ProfileInfo> {
    return await this.#pick<SaveProfileResponse['profile']>('POST', '/profiles', 'profile', profile)
  }

  async updateProfile(name: string, patch: UpdateProfileRequest): Promise<ProfileInfo> {
    return await this.#pick<SaveProfileResponse['profile']>('PATCH', `/profiles/${encodeURIComponent(name)}`, 'profile', patch)
  }

  async deleteProfile(name: string): Promise<void> {
    await this.#call('DELETE', `/profiles/${encodeURIComponent(name)}`)
  }

  async connectAccount(profile: string): Promise<ConnectAccountResponse> {
    return await this.#call('POST', `/profiles/${encodeURIComponent(profile)}/account/connect`)
  }

  async completeAccount(profile: string, request: CompleteAccountRequest): Promise<ProfileInfo> {
    return await this.#pick<SaveProfileResponse['profile']>(
      'POST',
      `/profiles/${encodeURIComponent(profile)}/account/complete`,
      'profile',
      request,
    )
  }

  // One wait on a device-code sign-in (codex): answers `pending` until the user finishes in the browser, so call it in a loop.
  async awaitAccount(profile: string, attemptId: string): Promise<CompleteAccountResponse> {
    return await this.#call('POST', `/profiles/${encodeURIComponent(profile)}/account/complete`, { attemptId })
  }

  async disconnectAccount(profile: string): Promise<ProfileInfo> {
    return await this.#pick<SaveProfileResponse['profile']>('DELETE', `/profiles/${encodeURIComponent(profile)}/account`, 'profile')
  }

  async setGeminiKey(profile: string, key: string): Promise<ProfileInfo> {
    const body: SetGeminiKeyRequest = { key }
    return await this.#pick<SaveProfileResponse['profile']>('PUT', `/profiles/${encodeURIComponent(profile)}/gemini-key`, 'profile', body)
  }

  async clearGeminiKey(profile: string): Promise<ProfileInfo> {
    return await this.#pick<SaveProfileResponse['profile']>('DELETE', `/profiles/${encodeURIComponent(profile)}/gemini-key`, 'profile')
  }

  // Operator-only: moves every agent and session stamped `from` to `to` on this gateway.
  async renameOwner(request: RenameOwnerRequest): Promise<RenameOwnerResponse> {
    return await this.#call('POST', '/owners/rename', request)
  }

  async projectIdentity(dir: string): Promise<ProjectIdentity> {
    return await this.#call('GET', `${PROJECT_IDENTITY_ROUTE}${projectIdentityQuery(dir)}`)
  }

  // Refused with 409 when `dir` already holds a project file; the gateway never overwrites one.
  async writeProjectIdentity(request: ProjectIdentityRequest): Promise<ProjectIdentity> {
    return await this.#call('PUT', PROJECT_IDENTITY_ROUTE, request)
  }

  // `root` is `projectArchiveKey(info)`: a project's root, or a project-less session's cwd.
  async archiveProject(request: ProjectArchiveRequest): Promise<ProjectArchiveRequest> {
    return await this.#call('PUT', PROJECT_ARCHIVE_ROUTE, request)
  }

  // Writes the folder's project file when it resolves to no project, then keeps its heading.
  async createProject(request: CreateProjectRequest): Promise<CreateProjectResponse> {
    return await this.#call('POST', PROJECTS_ROUTE, request)
  }

  async removeProject(root: string): Promise<void> {
    await this.#call('DELETE', `${PROJECTS_ROUTE}${projectsQuery(root)}`)
  }

  async worktrees(project: string): Promise<WorktreeInventory> {
    return await this.#call('GET', `${WORKTREES_ROUTE}${worktreesQuery(project)}`)
  }

  async worktreeArchivePreflight(project: string, path: string): Promise<WorktreeArchivePreflight> {
    return await this.#call('GET', `${WORKTREES_ARCHIVE_ROUTE}${worktreeArchiveQuery(project, path)}`)
  }

  // Resolves the fresh preflight when the worktree changed since it was checked and the gateway refused.
  async archiveWorktree(project: string, path: string): Promise<WorktreeArchivePreflight | undefined> {
    const body: WorktreeArchiveRequest = { project, path }
    try {
      await this.#call('POST', WORKTREES_ARCHIVE_ROUTE, body)
      return undefined
    } catch (error) {
      const preflight = error instanceof WorkerDeckError && error.status === 409 ? error.body?.preflight : undefined
      if (preflight && typeof preflight === 'object') {
        return preflight as WorktreeArchivePreflight
      }
      throw error
    }
  }

  async listSdkSessions(params?: { dir?: string; limit?: number; offset?: number; profile?: string }): Promise<SdkSessionSummary[]> {
    const qs = query({ dir: params?.dir || undefined, limit: params?.limit, offset: params?.offset, profile: params?.profile || undefined })
    return await this.#pick('GET', `/sdk-sessions${qs}`, 'sdkSessions')
  }

  async listHostRoots(): Promise<ListHostRootsResponse> {
    return await this.#call('GET', '/fs/roots')
  }

  async meta(): Promise<GatewayMeta> {
    return await this.#call('GET', '/meta')
  }

  async listHostDir(path: string): Promise<ListHostDirResponse> {
    return await this.#call('GET', `/fs/list${query({ path })}`)
  }

  async findHostFiles(path: string, q = '', limit?: number): Promise<FindHostFilesResponse> {
    return await this.#call('GET', `/fs/find${query({ path, q, limit })}`)
  }

  async *searchHostFiles(request: HostSearchRequest, options: { signal?: AbortSignal } = {}): AsyncGenerator<HostSearchEvent> {
    const res = await this.#callRaw(
      `${this.#options.baseUrl}/fs/search`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.#options.headers },
        body: JSON.stringify(request),
        signal: options.signal,
      },
      'POST /fs/search failed',
    )
    if (!res.body) {
      return
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffered = ''
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) {
          break
        }
        buffered += value
        let newline = buffered.indexOf('\n')
        while (newline !== -1) {
          const line = buffered.slice(0, newline)
          buffered = buffered.slice(newline + 1)
          if (line.trim() !== '') {
            yield JSON.parse(line) as HostSearchEvent
          }
          newline = buffered.indexOf('\n')
        }
      }
      if (buffered.trim() !== '') {
        yield JSON.parse(buffered) as HostSearchEvent
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }

  async readHostFile(path: string): Promise<ReadHostFileResponse> {
    return await this.#call('GET', `/fs/read${query({ path })}`)
  }

  async writeHostFile(request: WriteHostFileRequest): Promise<WriteHostFileResponse> {
    return await this.#call('PUT', '/fs/write', request)
  }

  async makeHostDir(path: string): Promise<HostEntryResponse> {
    return await this.#call('POST', '/fs/mkdir', { path })
  }

  async deleteHostEntry(path: string, recursive = false): Promise<HostEntryResponse> {
    return await this.#call('POST', '/fs/delete', { path, recursive })
  }

  async renameHostEntry(from: string, to: string): Promise<HostEntryResponse> {
    return await this.#call('POST', '/fs/rename', { from, to })
  }

  async createJob(request: CreateJobRequest): Promise<JobInfo> {
    return await this.#pick('POST', '/jobs', 'job', request)
  }

  async listJobs(): Promise<JobInfo[]> {
    return await this.#pick('GET', '/jobs', 'jobs')
  }

  async getJob(id: string): Promise<JobInfo> {
    return await this.#pick('GET', `/jobs/${encodeURIComponent(id)}`, 'job')
  }

  async cancelJob(id: string): Promise<JobInfo> {
    return await this.#pick('DELETE', `/jobs/${encodeURIComponent(id)}`, 'job')
  }

  async queueStats(): Promise<QueueStats> {
    return await this.#pick('GET', '/queue', 'stats')
  }

  async listShells(sessionId: string): Promise<ShellInfo[]> {
    return await this.#pick('GET', this.#sess(sessionId, '/shells'), 'shells')
  }

  async getShell(sessionId: string, shellId: string): Promise<ShellInfo> {
    return await this.#pick('GET', this.#shell(sessionId, shellId), 'shell')
  }

  async shellOutput(sessionId: string, shellId: string, options?: { view?: 'text' | 'raw' | 'screen'; tail?: number }): Promise<string> {
    const qs = query({ view: options?.view || undefined, tail: options?.tail })
    const res = await this.#callRaw(
      `${this.#options.baseUrl}${this.#shell(sessionId, shellId, `/output${qs}`)}`,
      { headers: { ...this.#options.headers } },
      'shell output request failed',
    )
    return await res.text()
  }

  async killShell(sessionId: string, shellId: string): Promise<ShellInfo> {
    return await this.#pick('POST', this.#shell(sessionId, shellId, '/kill'), 'shell')
  }

  async stopTask(sessionId: string, toolUseId: string): Promise<void> {
    await this.#call('POST', this.#sess(sessionId, `/tasks/${encodeURIComponent(toolUseId)}/stop`))
  }

  async backgroundTask(sessionId: string, toolUseId?: string): Promise<void> {
    const path = toolUseId === undefined ? '/tasks/background' : `/tasks/${encodeURIComponent(toolUseId)}/background`
    await this.#call('POST', this.#sess(sessionId, path))
  }

  async setShellAgentWrite(sessionId: string, shellId: string, enabled: boolean): Promise<ShellInfo> {
    return await this.#pick('POST', this.#shell(sessionId, shellId, '/agent-write'), 'shell', { enabled })
  }

  async setShellKeepAwake(sessionId: string, shellId: string, enabled: boolean): Promise<ShellInfo> {
    return await this.#pick('POST', this.#shell(sessionId, shellId, '/keep-awake'), 'shell', { enabled })
  }

  // The last conversation this client saw a session on: the token every mutating call for it carries.
  conversationOf(sessionId: string): number | undefined {
    return this.#conversations.get(sessionId)
  }

  noteConversation(sessionId: string, conversation: number): void {
    this.#conversations.set(sessionId, conversation)
  }

  #noteSessions(payload: unknown): void {
    const body = payload as { session?: SessionInfo; sessions?: SessionInfo[] } | null
    for (const info of [...(body?.session ? [body.session] : []), ...(Array.isArray(body?.sessions) ? body.sessions : [])]) {
      if (typeof info?.id === 'string' && typeof info.conversation === 'number') {
        this.noteConversation(info.id, info.conversation)
      }
    }
  }

  // Protocol 2: a mutating session route names the conversation it is for. The history routes carry their own.
  #generationHeader(method: string, path: string): Record<string, string> {
    const match = /^\/sessions\/([^/?]+)(\/[^?]*)?/.exec(path)
    if (method === 'GET' || !match || match[2]?.startsWith('/conversations')) {
      return {}
    }
    const conversation = this.#conversations.get(decodeURIComponent(match[1]!))
    return conversation === undefined ? {} : { [GENERATION_HEADER]: String(conversation) }
  }

  attach(sessionId: string, options?: AttachOptions): SessionHandle {
    return new SessionHandle(this, sessionId, options)
  }

  attachQueue(options?: { reconnect?: boolean }): QueueHandle {
    return new QueueHandle(this, options)
  }

  openSocket(sessionId: string, afterSeq: number, truncateResults = false, imageRefs = false, conversation?: number): WebSocket {
    const url =
      this.#options.buildWsUrl?.(sessionId, afterSeq, truncateResults, imageRefs, conversation) ??
      sessionWsUrl(this.#options.baseUrl, sessionId, afterSeq, truncateResults, imageRefs, conversation)
    return new this.#WebSocketImpl(url)
  }

  async toolResult(sessionId: string, seq: number, toolUseId: string, options?: { imageRefs?: boolean }): Promise<ToolResultResponse> {
    return await this.#call(
      'GET',
      this.#sess(sessionId, `/events/${seq}/result${query({ toolUseId, imageRefs: options?.imageRefs ? 1 : undefined })}`),
    )
  }

  async toolResultImage(sessionId: string, seq: number, toolUseId: string, partIndex: number): Promise<Blob> {
    const url = `${this.#options.baseUrl}${this.#sess(sessionId, `/events/${seq}/result${query({ toolUseId, part: partIndex })}`)}`
    return await this.#blob(url, 'image part request failed')
  }

  openQueueSocket(): WebSocket {
    const url = this.#options.buildQueueWsUrl?.() ?? `${this.#options.baseUrl.replace(/^http/, 'ws')}/queue/ws`
    return new this.#WebSocketImpl(url)
  }

  // The byte-serving routes' shared failure arm: `#call` owns the same rule for JSON routes.
  async #callRaw(url: string, init: NonNullable<Parameters<typeof fetch>[1]>, failure: string): Promise<Response> {
    const res = await this.#fetch(url, init)
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      throw new WorkerDeckError(payload.error ?? `${failure} with ${res.status}`, res.status)
    }
    return res
  }

  #sess(sessionId: string, suffix = ''): string {
    return `/sessions/${encodeURIComponent(sessionId)}${suffix}`
  }

  #agent(id: string, suffix = ''): string {
    return `/agents/${encodeURIComponent(id)}${suffix}`
  }

  #shell(sessionId: string, shellId: string, suffix = ''): string {
    return this.#sess(sessionId, `/shells/${encodeURIComponent(shellId)}${suffix}`)
  }

  async #blob(url: string, failure: string): Promise<Blob> {
    const res = await this.#callRaw(url, { headers: { ...this.#options.headers } }, failure)
    return await res.blob()
  }

  async #pick<T>(method: string, path: string, key: string, body?: unknown): Promise<T> {
    const payload = await this.#call<Record<string, T>>(method, path, body)
    return payload[key]!
  }

  async #call<T = unknown>(method: string, path: string, body?: unknown, conversation?: number): Promise<T> {
    const res = await this.#fetch(`${this.#options.baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(conversation === undefined ? this.#generationHeader(method, path) : { [GENERATION_HEADER]: String(conversation) }),
        ...this.#options.headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const payload = (await res.json().catch(() => ({}))) as { error?: string }
    if (!res.ok) {
      throw new WorkerDeckError(payload.error ?? `${method} ${path} failed with ${res.status}`, res.status, payload)
    }
    this.#noteSessions(payload)
    return payload as T
  }
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(name, String(value))
    }
  }
  return search.size > 0 ? `?${search.toString()}` : ''
}

export { SessionHandle } from './session-handle.ts'
export type { AttachOptions, SessionHandleEvents } from './session-handle.ts'
export { QueueHandle } from './queue-handle.ts'
export type { QueueHandleEvents } from './queue-handle.ts'
export { apiUrl, isLoopbackHost } from './host-url.ts'
export type { HostUrl } from './host-url.ts'
export { hostAuth } from './host-auth.ts'
export {
  runTeamMove,
  teamMoveMessage,
  withdrawTeamInvitation,
  type TeamInvitation,
  type TeamMoveOutcome,
  type TeamMovePlan,
} from './team-move.ts'
