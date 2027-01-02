export { usePresence, type UsePresenceResult } from './hooks/use-presence.ts'
export { initialReplayTarget, REPLAY_HOLD_MAX_MS, staleAttach, useClaudeSession } from './hooks/use-session.ts'
export type { ConnectionState, UnsentPrompt, UseClaudeSessionOptions, UseClaudeSessionResult } from './hooks/use-session.ts'
export {
  clearTranscriptCache,
  setTranscriptStore,
  PERSISTED_TRANSCRIPTS,
  PERSISTED_MAX_CHARS,
  type TranscriptStore,
} from './lib/transcript-cache.ts'
export { createIndexedDbTranscriptStore, type IndexedDbStoreOptions } from './lib/indexeddb-transcript-store.ts'
export { clearProfileUsageCache } from './lib/profile-usage-cache.ts'
export { clearDrafts } from './lib/draft-store.ts'
export { attachmentKind, useAttachments } from './hooks/use-attachments.ts'
export type { AttachmentKind, StagedAttachment, UseAttachmentsOptions, UseAttachmentsResult } from './hooks/use-attachments.ts'
export { scanPromptTokens } from './lib/prompt-tokens.ts'
export type { PromptToken, PromptTokenOptions } from './lib/prompt-tokens.ts'
export { useHostSearch } from './hooks/use-host-search.ts'
export type { HostSearchRun, UseHostSearchOptions, UseHostSearchResult } from './hooks/use-host-search.ts'
export {
  compareSearchPaths,
  EMPTY_HOST_SEARCH_QUERY,
  fileMatchCount,
  hostSearchCounts,
  hostSearchReducer,
  hostSearchRequest,
  hostSearchTree,
  HostSearchStopped,
  initialHostSearchState,
  matchKey,
  matchPreview,
  sortedSearchFiles,
} from './lib/host-search.ts'
export type {
  HostSearchAction,
  HostSearchFileNode,
  HostSearchFolder,
  HostSearchNode,
  HostSearchQuery,
  HostSearchState,
  HostSearchStatus,
  MatchPreview,
} from './lib/host-search.ts'
export { useHostFileRoots, useHostFileSearch, useHostFileTree } from './hooks/use-host-files.ts'
export type { UseHostFileRootsResult, UseHostFileSearchResult, UseHostFileTreeResult } from './hooks/use-host-files.ts'
export { usePeerSessions } from './hooks/use-peer-sessions.ts'
export type { PeerSessionOption, UsePeerSessionsResult } from './hooks/use-peer-sessions.ts'
export { ancestorsWithin, flattenHostTree } from './lib/host-tree.ts'
export type { HostDirState, HostTreeRow } from './lib/host-tree.ts'
export { useProjectIcons } from './hooks/use-project-icons.ts'
export type { ClientForHost } from './hooks/use-project-icons.ts'
export { useBookmarks } from './hooks/use-bookmarks.ts'
export type { UseBookmarksResult } from './hooks/use-bookmarks.ts'
export { BOOKMARKS_STORAGE_KEY } from './lib/bookmark-store.ts'
export { useDraft } from './hooks/use-draft.ts'
export type { UseDraftResult } from './hooks/use-draft.ts'
export { useProfileUsage } from './hooks/use-profile-usage.ts'
export type { UseProfileUsageOptions, UseProfileUsageResult } from './hooks/use-profile-usage.ts'
export { useSessionInfo } from './hooks/use-session-info.ts'
export { useAsync } from './lib/async-guards.ts'
export type { UseAsyncOptions, UseAsyncResult } from './lib/async-guards.ts'
export type { UseSessionInfoResult } from './hooks/use-session-info.ts'
export { useOpenFiles } from './hooks/use-open-files.ts'
export type { UseOpenFilesResult } from './hooks/use-open-files.ts'
export { currentText, initialOpenFilesState, isDirty, openFilesReducer } from './lib/open-files.ts'
export type { OpenFile, OpenFilesAction, OpenFilesState } from './lib/open-files.ts'
export {
  applyEvent,
  hydrateShellOutput,
  hydrateShellRow,
  hydrateToolResult,
  initialTranscriptState,
  liveThoughtIds,
  queuedMessages,
  rateLimitWindows,
  seedFromSessionInfo,
  shellRowText,
} from './lib/transcript.ts'
export { conversationReadOnly, usePastView } from './hooks/use-past-view.ts'
export type { ProducedFileRef, ShellItem, ToolResultImageRef, TranscriptItem, TranscriptState } from './lib/transcript.ts'
export { recapLine, summarizeSince, type RecapInput, type RecapSummary } from './lib/recap.ts'
export { useShellTerminal } from './hooks/use-shell-terminal.ts'
export type {
  ShellAttachment,
  ShellTerminalSize,
  ShellTerminalStatus,
  UseShellTerminalOptions,
  UseShellTerminalResult,
} from './hooks/use-shell-terminal.ts'
export { enableAttachTimingLog, subscribeAttachTiming, type AttachTiming, type AttachTimingListener } from './lib/attach-timing.ts'
