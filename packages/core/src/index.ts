export { SessionRunner } from './engines/claude/runner.ts'
export { replaySlice, truncateResultBlocks } from './lib/replay.ts'
export { composeInstructions, resolveInstructions } from './lib/instructions.ts'
export type { InstructionsContext, SessionInstructions } from './lib/instructions.ts'
export { AiSdkRunner } from './engines/provider/runner.ts'
export type { AiSdkRunnerConfig, AiSdkSessionState, PendingToolCall, ToolCallOutput } from './engines/provider/runner.ts'
export type { HistoryFn, QueryFn, SessionRunnerConfig } from './engines/claude/runner.ts'
export { checkClaudeAuth, resolveBundledClaudeExecutable } from './engines/claude/auth.ts'
export { GEMINI_KEY_FILE, geminiKeyFile } from './engines/gemini/connect.ts'
export type { ClaudeAuthProbe, ClaudeAuthStatus } from './engines/claude/auth.ts'
export { probeClaudeModels, type ClaudeModelsProbe } from './engines/claude/supported-models.ts'
export type {
  EngineRunnerConfig,
  PermissionDecision,
  Runner,
  RunnerSnapshot,
  SendMessageOptions,
  SessionEventListener,
  SleepResult,
  ClearContextOptions,
  CounterBase,
  InputSnapshot,
} from './runner-interface.ts'
export { CostLedger, type CostFigures, type CostLedgerState } from './lib/cost-ledger.ts'
export type { ToolExecutionCall, ToolExecutionDispatch, ToolExecutionResult, ToolExecutor } from './executors/tool-executor.ts'
export { QuickJsExecutor, isHostAllowed } from './executors/quickjs-executor.ts'
export type { HostFetch, QuickJsExecutorOptions } from './executors/quickjs-executor.ts'
export { connectMcpTools, createEngineSession } from './engines/provider/session.ts'
export type { EngineSessionOptions, McpConnection } from './engines/provider/session.ts'
export type { PromptCacheOption } from './engines/provider/prompt-cache.ts'
export type { LanguageModel, Tool, ToolSet } from 'ai'
export { createToolContext, withHostTools, withMcpTools } from './engines/provider/tools.ts'
export type { HostToolDefinition, ToolContext, ToolContextOptions, ToolDefinition, ToolTrust } from './engines/provider/tools.ts'
export { createWebFetch, htmlToMarkdown, isPrivateAddress } from './engines/provider/web-fetch.ts'
export type { WebFetchDigest, WebFetchFn, WebFetchOptions, WebFetchResult } from './engines/provider/web-fetch.ts'
export { GATEWAY_SECRET_ENV_KEYS, withoutGatewaySecrets } from './lib/child-env.ts'
export { PendingRequestRegistry } from './lib/pending-registry.ts'
export type { PendingEntry, PendingKind, PendingOutcome, RegisterOptions, SettledBy } from './lib/pending-registry.ts'
export { InputQueue } from './lib/input-queue.ts'
export {
  PEER_MCP_SERVER,
  PEER_MESSAGE_MAX_CHARS,
  PEER_RECENT_DEFAULT,
  PEER_RECENT_MAX,
  PEER_TOOL_NAMES,
  peerDirectoryHandle,
  peerMentionsEnvelope,
  peerContextPreview,
  peerMessageEnvelope,
  localPeerSummary,
  peerSummary,
  personEnvelope,
  peerToolSpecs,
  recentLines,
  runPeerTool,
  runSupervisorTool,
  SUPERVISOR_TOOL_NAMES,
  withPeerContext,
  withoutPeerContext,
} from './lib/peers.ts'
export type {
  PeerDirectory,
  PeerDenyResult,
  PeerInterruptResult,
  PeerMention,
  PeerPeek,
  PersonAttribution,
  PeerResetResult,
  PeerSendResult,
  PeerSessionSummary,
  PeerToolName,
  PeerToolSpec,
} from './lib/peers.ts'
export { CONTEXT_RESET_PROMPT_MAX, CONTEXT_RESET_REASON_MAX, CONTEXT_RESET_TOOL, contextResetDirectoryHandle } from './lib/context-reset.ts'
export type { ContextResetDirectory, ContextResetRequest } from './lib/context-reset.ts'
export { SESSION_INFO_TOOL, buildSessionReport } from './lib/session-report.ts'
export {
  QUESTION_TOOLS,
  QUESTION_GUIDANCE,
  questionGuidance,
  questionDirectoryHandle,
  type QuestionDirectory,
  type QuestionRequest,
} from './lib/question-tool.ts'
export { SET_STATUS_GUIDANCE, SET_STATUS_TOOL, type StatusLabelSink } from './lib/status-label.ts'
export {
  GOAL_TOOL_NAMES,
  goalDirectoryHandle,
  isGoalToolName,
  type GoalDirectory,
  type GoalToolName,
  type GoalToolTarget,
} from './lib/goal-tool.ts'
export {
  AGENT_TOOL_NAMES,
  AGENT_TEAM_TOOL_REFUSAL,
  AGENT_TOOL_REFUSAL,
  agentToolDirectoryHandle,
  isAgentToolName,
  type AgentCreateInput,
  type AgentDoneInput,
  type AgentRemoveInput,
  type AgentToolDirectory,
  type AgentUpdateInput,
  type AgentToolName,
} from './lib/agent-tools.ts'
export { MCP_RECONNECT_TOOL, MCP_RELOAD_TOOL, type McpControl } from './lib/mcp-tool.ts'
export { panelDirectoryHandle } from './lib/panel-tool.ts'
export type { PanelRequest, PanelDirectory } from './lib/panel-tool.ts'
export { widgetDirectoryHandle } from './lib/widget-tool.ts'
export type { WidgetDirectory, WidgetRequest } from './lib/widget-tool.ts'
export { AVATAR_SEED_MAX, CHANGE_AVATAR_TOOL, avatarDirectoryHandle } from './lib/avatar-tool.ts'
export type { AvatarDirectory, AvatarRequest } from './lib/avatar-tool.ts'
export type { SessionContextReport, SessionRateLimitReport, SessionReport } from './lib/session-report.ts'
export {
  SHELL_KEY_NAMES,
  SHELL_KEYS_MAX,
  SHELL_READ_TOOL_NAMES,
  SHELL_REFUSAL,
  SHELL_TOOL_NAMES,
  SHELL_TOOL_SHAPES,
  SHELL_WRITE_REFUSAL,
  SHELL_WRITE_TOOL_NAMES,
  agentMayWrite,
  clampShellTail,
  encodeShellKey,
  encodeShellKeys,
  isShellToolName,
  isShellWriteToolName,
  runShellTool,
  shellDirectoryHandle,
  keptShellsText,
  shellKillText,
  shellOwnershipRefusal,
  shellReadText,
  shellSummary,
  shellTail,
  shellToolNames,
  shellToolNeedsCard,
  shellToolOf,
  shellToolSpecs,
  shellWriteDeniedText,
  shellWriteToolOf,
  SHELL_PROPOSE_TOOL,
  SHELL_PROPOSE_STDIN_MAX,
  isShellProposeToolName,
  shellProposalVerdict,
  shellProposedText,
  shellExitedText,
} from './lib/shells.ts'
export type {
  ShellAgentWrite,
  ShellDirectory,
  ShellKeyOptions,
  ShellKillResult,
  ShellProposal,
  ShellProposalGate,
  ShellProposeWait,
  ShellProposalVerdict,
  ShellProposeOptions,
  ShellReadOptions,
  ShellReadResult,
  ShellRunOptions,
  ShellView,
  ShellWait,
  ShellSummary,
  ShellToolName,
  ShellToolOptions,
  ShellToolOutput,
  ShellToolSpec,
  ShellWriteOptions,
} from './lib/shells.ts'
export {
  SUPPORTED_ATTACHMENT_TYPES,
  attachmentContentBlocks,
  attachmentKind,
  attachmentRef,
  normalizeMediaType,
} from './lib/attachments.ts'
export type { AttachmentInput, AttachmentKind } from './lib/attachments.ts'
export {
  LocalCommandQueue,
  isLocalShellSource,
  isSlashCommand,
  localCommandContext,
  localCommandEvent,
  localCommandTranscript,
  shellContextText,
  shellInlineText,
} from './lib/local-command.ts'
export type { LocalCommandEmit, LocalCommandEvent, LocalCommandResult, LocalShellSource, ShellContextOptions } from './lib/local-command.ts'
export { countLines, headTail, splitLines, TTY_REDRAW_CARRY, ttyRedraws, ttyText } from './lib/tty-text.ts'
export type { HeadTail, HeadTailOptions } from './lib/tty-text.ts'
export { mcpStatusInfo, modelOptionsFromSdk, normalizeSdkMessage, toApiMessage } from './lib/normalize.ts'
export { getEngineAdapter } from './engines/adapter.ts'
export type { EngineAdapter, EngineAvailability, EngineRunnerRequest, ModelCatalog } from './engines/adapter.ts'
export { claudeAdapter } from './engines/claude/adapter.ts'
export { CLAUDE_CATALOG } from './engines/claude/catalog.ts'
export { claudeHistoryEvent, claudeHistoryEvents, claudeSessionMessages, resolveClaudeSdkEntry } from './engines/claude/history.ts'
export { findClaudeTranscript, tailGoalStatuses } from './engines/claude/goals.ts'
export type { GoalStatus, GoalStatusFn } from './engines/claude/goals.ts'
export { codexAdapter, resolveBundledCodexExecutable, resolveBundledRipgrep } from './engines/codex/adapter.ts'
export type { CodexAdapterConfig } from './engines/codex/adapter.ts'
export { CODEX_CATALOG } from './engines/codex/catalog.ts'
export { CodexRunner } from './engines/codex/runner.ts'
export type { CodexRunnerConfig } from './engines/codex/runner.ts'
export { connectAppServer } from './engines/codex/process.ts'
export { codexChildEnv, INITIALIZE_PARAMS } from './engines/codex/connect.ts'
export { codexHistoryEvents } from './engines/codex/history.ts'
export { JsonRpcError, JsonRpcStdioConnection, type JsonRpcStdioOptions } from './lib/jsonrpc-stdio.ts'
export type {
  AppServerConnection,
  AppServerConnectFn,
  AppServerConnectOptions,
  AppServerHistoryTurn,
  AppServerItem,
  AppServerTokenUsage,
  AppServerTurn,
  AppServerUserInput,
} from './engines/codex/types.ts'
export { providerAdapter } from './engines/provider/adapter.ts'
