import type {
  WidgetPatch,
  WidgetResponse,
  WidgetsResponse,
  PictureLookup,
  PictureLookupResponse,
  PictureRef,
  AgentFace,
  WorktreeRemovePreflight,
  WorktreeRemoveRequest,
  WorktreeInventory,
  AgentResponse,
  CompleteAccountRequest,
  CompleteAccountResponse,
  SetGeminiKeyRequest,
  ConnectAccountResponse,
  ReactionsFrame,
  SetReactionRequest,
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
  GatewayIdentityResponse,
  MeshPairInfo,
  MeshPairRequest,
  MeshPairResponse,
  MeshPairsResponse,
  MeshRowsResponse,
  UpdateGatewayRequest,
  GetProfileResponse,
  ListHostDirResponse,
  ListHostRootsResponse,
  ListProfilesResponse,
  ListSessionFilesResponse,
  McpServerActionRequest,
  McpServersResponse,
  McpServerActionResponse,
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
  QuestionAnswer,
  QueueStats,
  ResolvePermissionRequest,
  ShellInfo,
  UpdateSessionRequest,
  SaveProfileResponse,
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
  SessionSettingsPatch,
  UpdateSessionResponse,
} from '@workerdeck/protocol'
import { GENERATION_HEADER, INPUT_CHANGED_CODE, PERSON_HEADER, PERSON_QUERY, UNCONFIRMED_INPUT_CODE } from '@workerdeck/protocol'
import { SessionHandle, type AttachOptions } from './session-handle.ts'
import { QueueHandle } from './queue-handle.ts'
import { sessionWsUrl, type SessionSocketOptions } from './ws-url.ts'

type ToolResultResponse = { seq: number; toolUseId: string; content: ToolResultBlock['content']; isError: boolean }

export type FetchBody = NonNullable<NonNullable<Parameters<typeof fetch>[1]>['body']>

export type ClientOptions = {
  baseUrl: string
  headers?: Record<string, string>
  buildWsUrl?: (sessionId: string, afterSeq: number, options: SessionSocketOptions) => string
  buildQueueWsUrl?: () => string
  WebSocketImpl?: typeof WebSocket
  fetchImpl?: typeof fetch
  // "Your name": who this client's messages and approvals are from, when the gateway has no better source.
  person?: string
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

  #person: string | undefined

  constructor(options: ClientOptions) {
    this.#options = options
    this.#person = options.person?.trim() || undefined
    this.#fetch = options.fetchImpl ?? fetch.bind(globalThis)
    this.#WebSocketImpl = options.WebSocketImpl ?? WebSocket
  }

  // Not part of `identityKey`: renaming yourself keeps your drafts and caches. Open sockets keep the old name until they reconnect.
  get person(): string | undefined {
    return this.#person
  }

  set person(name: string | undefined) {
    this.#person = name?.trim() || undefined
  }

  get #headers(): Record<string, string> | undefined {
    return this.#person ? { ...this.#options.headers, [PERSON_HEADER]: encodeURIComponent(this.#person) } : this.#options.headers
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

  // The same list with the registered projects beside it (an operator's only): one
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

  async setReaction(id: string, request: SetReactionRequest, conversation: number): Promise<ReactionsFrame> {
    return await this.#call('PUT', this.#sess(id, '/reactions'), request, conversation)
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
    const res = await this.#callRaw(this.sessionFileUrl(sessionId, path), { headers: this.#headers }, 'GET file failed')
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
          ...this.#headers,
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

  async setPersonPicture(data: FetchBody): Promise<void> {
    const res = await this.#callRaw(
      this.#options.baseUrl + '/people/picture',
      {
        method: 'PUT',
        headers: { ...this.#headers, 'content-type': 'application/octet-stream' },
        body: data,
      },
      'picture upload failed',
    )
    await res.body?.cancel()
  }

  async clearPersonPicture(): Promise<void> {
    await this.#call('DELETE', '/people/picture')
  }

  async personPictures(lookup: PictureLookup): Promise<PictureLookupResponse> {
    return await this.#call('POST', '/people/pictures', lookup)
  }

  async readPersonPicture({ key, picture }: PictureRef): Promise<Blob> {
    return await this.#blob(this.#options.baseUrl + '/people/picture' + query({ key, picture }), 'picture request failed')
  }

  async readAttachment(sessionId: string, attachmentId: string): Promise<Blob> {
    return await this.#blob(this.attachmentUrl(sessionId, attachmentId), 'attachment request failed')
  }

  producedFileUrl(sessionId: string, fileId: string): string {
    return `${this.#options.baseUrl}${this.#sess(sessionId, `/produced/${encodeURIComponent(fileId)}`)}`
  }

  async readProducedFile(sessionId: string, fileId: string): Promise<Blob> {
    return await this.#blob(this.producedFileUrl(sessionId, fileId), 'produced file request failed')
  }

  async listWidgets(sessionId: string): Promise<WidgetsResponse> {
    return await this.#call('GET', this.#sess(sessionId, '/widgets'))
  }

  // `files: false` answers with the widget and its state only.
  async readWidget(sessionId: string, widgetId: string, options: { files?: boolean } = {}): Promise<WidgetResponse> {
    const query = options.files === false ? '?files=0' : ''
    return await this.#call('GET', this.#sess(sessionId, `/widgets/${encodeURIComponent(widgetId)}${query}`))
  }

  async updateWidget(sessionId: string, widgetId: string, patch: WidgetPatch): Promise<void> {
    await this.#call('PATCH', this.#sess(sessionId, `/widgets/${encodeURIComponent(widgetId)}`), patch)
  }

  async readHostImage(sessionId: string, path: string): Promise<Blob> {
    return await this.#blob(
      `${this.#options.baseUrl}${this.#sess(sessionId, '/host-image')}${query({ path })}`,
      'host image request failed',
    )
  }

  projectIconUrl(sessionId: string): string {
    return `${this.#options.baseUrl}${this.#sess(sessionId, '/project/icon')}`
  }

  async projectIcon(sessionId: string): Promise<Blob> {
    return await this.#blob(this.projectIconUrl(sessionId), 'project icon request failed')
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

  async retireAgent(id: string, request: RetireAgentRequest): Promise<{ retired: string[]; released: string[] }> {
    return await this.#call('DELETE', this.#agent(id), request)
  }

  // A seed picks an animal and colour, advancing each to the next free choice in the project. An explicit face may duplicate another.
  async changeAgentAvatar(
    id: string,
    change: { seed: string } | { face: AgentFace } | Partial<Pick<AgentFace, 'animal' | 'color'>> = {},
  ): Promise<AgentResponse> {
    return await this.#call('POST', this.#agent(id, '/avatar'), change)
  }

  // The sessions this one may address: what its `peers_list` tool answers.
  async listPeers(sessionId: string): Promise<PeerSessionSummary[]> {
    return await this.#pick<PeerSessionsResponse['peers']>('GET', this.#sess(sessionId, '/peers'), 'peers')
  }

  async listMcpServers(sessionId: string): Promise<McpServerStatusInfo[]> {
    return await this.#pick<McpServersResponse['servers']>('GET', this.#sess(sessionId, '/mcp'), 'servers')
  }

  async mcpServerAction(
    sessionId: string,
    serverName: string,
    action: Exclude<McpServerActionRequest['action'], 'sign-in' | 'callback'>,
  ): Promise<McpServerStatusInfo[]> {
    return (await this.#mcpAct(sessionId, serverName, { action })).servers
  }

  // Starts the Claude CLI's own sign-in for the server. No `signIn` in the answer means it signed in without a browser.
  async startMcpSignIn(sessionId: string, serverName: string): Promise<McpServerActionResponse> {
    return await this.#mcpAct(sessionId, serverName, { action: 'sign-in' })
  }

  // The address the browser landed on after signing in, for a browser the CLI's localhost listener cannot see.
  async finishMcpSignIn(sessionId: string, serverName: string, url: string): Promise<McpServerStatusInfo[]> {
    return (await this.#mcpAct(sessionId, serverName, { action: 'callback', url })).servers
  }

  async #mcpAct(sessionId: string, serverName: string, body: McpServerActionRequest): Promise<McpServerActionResponse> {
    return await this.#call<McpServerActionResponse>('POST', this.#sess(sessionId, `/mcp/${encodeURIComponent(serverName)}`), body)
  }

  sessionFileUrl(sessionId: string, path: string): string {
    const encoded = path.split('/').filter(Boolean).map(encodeURIComponent).join('/')
    return `${this.#options.baseUrl}${this.#sess(sessionId, `/files/${encoded}`)}`
  }

  async answerQuestion(sessionId: string, id: string, answer: QuestionAnswer): Promise<void> {
    await this.#call('POST', this.#sess(sessionId, `/questions/${encodeURIComponent(id)}/answer`), answer)
  }

  async resolvePermission(sessionId: string, requestId: string, decision: ResolvePermissionRequest): Promise<void> {
    await this.#call('POST', this.#sess(sessionId, `/permissions/${encodeURIComponent(requestId)}`), decision)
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

  async projectIdentity(dir: string): Promise<ProjectIdentity> {
    return await this.#call('GET', `/projects/identity${query({ dir })}`)
  }

  // `root` is a `ProjectRef.root` on this gateway.
  async archiveProject(request: ProjectArchiveRequest): Promise<ProjectArchiveRequest> {
    return await this.#call('PUT', '/projects/archive', request)
  }

  // Writes the folder's project file when it resolves to no project, then keeps its heading.
  async createProject(request: CreateProjectRequest): Promise<CreateProjectResponse> {
    return await this.#call('POST', '/projects', request)
  }

  async removeProject(root: string): Promise<void> {
    await this.#call('DELETE', `/projects${query({ root })}`)
  }

  async worktrees(project: string): Promise<WorktreeInventory> {
    return await this.#call('GET', `/worktrees${query({ project })}`)
  }

  async worktreeRemovePreflight(project: string, path: string): Promise<WorktreeRemovePreflight> {
    return await this.#call('GET', `/worktrees/remove${query({ project, path })}`)
  }

  // Resolves the fresh preflight when the worktree changed since it was checked and the gateway refused.
  async removeWorktree(project: string, path: string): Promise<WorktreeRemovePreflight | undefined> {
    const body: WorktreeRemoveRequest = { project, path }
    try {
      await this.#call('POST', '/worktrees/remove', body)
      return undefined
    } catch (error) {
      const preflight = error instanceof WorkerDeckError && error.status === 409 ? error.body?.preflight : undefined
      if (preflight && typeof preflight === 'object') {
        return preflight as WorktreeRemovePreflight
      }
      throw error
    }
  }

  async listHostRoots(): Promise<ListHostRootsResponse> {
    return await this.#call('GET', '/fs/roots')
  }

  async meta(): Promise<GatewayMeta> {
    return await this.#call('GET', '/meta')
  }

  async renameGateway(name: string): Promise<GatewayIdentityResponse> {
    const body: UpdateGatewayRequest = { name }
    return await this.#call('PATCH', '/gateway', body)
  }

  async meshPairs(): Promise<MeshPairsResponse> {
    return await this.#call('GET', '/mesh/pairs')
  }

  async pairGateway(link: string): Promise<MeshPairInfo> {
    const body: MeshPairRequest = { link }
    return (await this.#call<MeshPairResponse>('POST', '/mesh/pair', body)).pair
  }

  async unpairGateway(gatewayId: string): Promise<void> {
    await this.#call('DELETE', `/mesh/pairs/${encodeURIComponent(gatewayId)}`)
  }

  async meshRows(): Promise<MeshRowsResponse> {
    return await this.#call('GET', '/mesh/rows')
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
  async getShell(sessionId: string, shellId: string): Promise<ShellInfo> {
    return await this.#pick('GET', this.#shell(sessionId, shellId), 'shell')
  }

  async shellOutput(sessionId: string, shellId: string, options?: { view?: 'text' | 'raw' | 'screen'; tail?: number }): Promise<string> {
    const qs = query({ view: options?.view || undefined, tail: options?.tail })
    const res = await this.#callRaw(
      `${this.#options.baseUrl}${this.#shell(sessionId, shellId, `/output${qs}`)}`,
      { headers: { ...this.#headers } },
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

  openSocket(sessionId: string, afterSeq: number, options: SessionSocketOptions = {}): WebSocket {
    const url =
      this.#options.buildWsUrl?.(sessionId, afterSeq, options) ?? sessionWsUrl(this.#options.baseUrl, sessionId, afterSeq, options)
    const person = this.#person
    return new this.#WebSocketImpl(person ? `${url}${url.includes('?') ? '&' : '?'}${PERSON_QUERY}=${encodeURIComponent(person)}` : url)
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
    const res = await this.#callRaw(url, { headers: { ...this.#headers } }, failure)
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
        ...this.#headers,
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
export type { SessionSocketOptions } from './ws-url.ts'
export { runTeamMove, teamMoveMessage, type TeamMoveOutcome, type TeamMovePlan } from './team-move.ts'
