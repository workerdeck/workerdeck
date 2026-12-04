export { Button, buttonVariants, type ButtonProps } from './components/ui/Button.tsx'
export { Badge, badgeVariants, type BadgeProps } from './components/ui/Badge.tsx'
export { Card, CardContent, CardHeader, CardTitle } from './components/ui/Card.tsx'
export { Input } from './components/ui/Input.tsx'
export { Textarea } from './components/ui/Textarea.tsx'
export {
  OptionSelect,
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
  type OptionSelectProps,
} from './components/ui/Select.tsx'
export {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './components/ui/AlertDialog.tsx'
export {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from './components/ui/Menu.tsx'
export { Popover, PopoverContent, PopoverTrigger } from './components/ui/Popover.tsx'
export { Dialog, DialogBody, DialogClose, DialogContent, DialogHeader, DialogRow, DialogTrigger } from './components/ui/Dialog.tsx'
export { Tip, TooltipContent, TooltipProvider } from './components/ui/Tooltip.tsx'
export { HoverCard } from './components/ui/HoverCard.tsx'
export { Toaster, toast } from './components/ui/Sonner.tsx'
export { CopyButton, type CopyButtonProps } from './components/ui/CopyButton.tsx'
export { Spinner } from './components/ui/Spinner.tsx'
export { CodeBlock, type CodeBlockProps } from './components/ui/CodeBlock.tsx'
export { Splitter, type SplitterProps } from './components/ui/Splitter.tsx'
export { Empty, EmptyKey } from './components/ui/Empty.tsx'
export { ProgressRing, type ProgressRingProps } from './components/ui/ProgressRing.tsx'
export {
  PromptArea,
  usePromptAreaState,
  commandTrigger,
  mentionTrigger,
  hashtagTrigger,
  launchTrigger,
  segmentsToPlainText,
  plainTextToSegments,
  isSegmentsEmpty,
  getChipsByTrigger,
  type PromptAreaHandle,
  type PromptAreaProps,
  type Segment,
  type ChipSegment,
  type TextSegment,
  type TriggerConfig,
  type TriggerSuggestion,
} from './components/prompt-area/index.ts'

export {
  SessionPanel,
  type ApprovalPromptProps,
  type SessionControls,
  type SessionPanelProps,
  type SessionSurfacePanel,
  type SessionVitals,
  type TerminalMetrics,
} from './components/agent/SessionPanel.tsx'
export { DiscardInputDialog, useDiscardConfirmation, type DiscardConfirmation } from './components/agent/DiscardInputDialog.tsx'
export { ArchivedBanner, type ArchivedBannerProps } from './components/agent/ArchivedBanner.tsx'
export { TerminalTranscript, Transcript, type TerminalTranscriptProps, type TranscriptProps } from './components/agent/Transcript.tsx'
export { TerminalSurface, type TerminalSurfaceProps } from './components/terminal/surface.tsx'
export { TerminalItemView } from './components/terminal/TerminalTranscript.tsx'
export { TerminalStatusLine, type TerminalStatusLineProps } from './components/terminal/StatusLine.tsx'
export { TerminalPermissionPrompt, type TerminalPermissionPromptProps } from './components/terminal/PermissionPrompt.tsx'
export { TerminalShellProposalPrompt, type TerminalShellProposalPromptProps } from './components/terminal/ShellProposalPrompt.tsx'
export { ShellProposalPrompt, type ShellProposalPromptProps } from './components/agent/ShellProposalPrompt.tsx'
export { TerminalQuestionPrompt, type TerminalQuestionPromptProps } from './components/terminal/QuestionPrompt.tsx'
export { TerminalDiff, previewPatch } from './components/terminal/diff.tsx'
export { TerminalMarkdown, type TerminalMarkdownProps } from './components/terminal/markdown.tsx'
export { Band, Blank, Ink, Row, type RowProps, type Tone } from './components/terminal/row.tsx'
export {
  AgentWriteIcon,
  CopyAction,
  WithActions,
  useAffordances,
  type ActionPlacement,
  type TerminalAffordances,
} from './components/terminal/affordances.tsx'
export { FileLinkProvider, useFileLinks, type FileLinkHandle, type FileLinkOpener } from './components/terminal/file-link.tsx'
export { parseFileLink, type FileLink } from './lib/file-link.ts'
export { matchPath, type PathHit, type PathMatch } from './lib/path-match.ts'
export { usePathLinks, resolveAgainstCwd } from './components/agent/use-path-links.ts'
export { Conversation, ConversationContent, ConversationScrollButton, type ConversationProps } from './components/agent/Conversation.tsx'
export { Message, MessageContent, type MessageProps } from './components/agent/Message.tsx'
export {
  TranscriptVariantProvider,
  useTranscriptVariant,
  type TranscriptFont,
  type TranscriptVariant,
} from './components/agent/transcript-variant.tsx'
export { Response, type ResponseProps } from './components/agent/Response.tsx'
export { Reasoning, type ReasoningProps } from './components/agent/Reasoning.tsx'
export { Loader } from './components/agent/Loader.tsx'
export { ToolCallCard, type ToolCallCardProps, type ToolCallItem } from './components/agent/ToolCallCard.tsx'
export { ToolTitleProvider, useToolTitle } from './components/agent/tool-titles.tsx'
export {
  ImageViewer,
  ImageViewerProvider,
  ViewableImage,
  useOpenImage,
  type OpenImage,
  type ViewedImage,
} from './components/agent/image-viewer.tsx'
export { FileCard, type FileCardProps, type FileDeliveredItem } from './components/agent/FileCard.tsx'
export { PermissionPrompt, type PermissionPromptProps } from './components/agent/PermissionPrompt.tsx'
export {
  QuestionPrompt,
  QUESTION_BEHAVIORS,
  type QuestionPromptProps,
  type QuestionBehaviorMeta,
} from './components/agent/QuestionPrompt.tsx'
export { Composer, type ComposerFileMatch, type ComposerHandle, type ComposerProps } from './components/agent/Composer.tsx'
export {
  mergeComposerRows,
  rankComposerRows,
  rankPeerSessions,
  matchClientCommand,
  skillPrompt,
  type ClientCommand,
  type ComposerRow,
} from './components/agent/composer-commands.ts'
export { ModelSelect, type ModelSelectProps } from './components/agent/ModelSelect.tsx'
export { EffortSelect, effortChoices, type EffortSelectProps } from './components/agent/EffortSelect.tsx'
export {
  PERMISSION_MODES,
  PermissionModeSelect,
  permissionModeChoices,
  permissionModeMeta,
  type PermissionModeChoice,
  type PermissionModeMeta,
  type PermissionModeSelectProps,
} from './components/agent/PermissionModeSelect.tsx'
export { StatusBar, type StatusBarProps } from './components/agent/StatusBar.tsx'
export { ContextDialog, ContextPanel, type ContextDialogProps, type ContextPanelProps } from './components/agent/ContextDialog.tsx'
export { UsageDialog, type UsageDialogProps } from './components/agent/UsageDialog.tsx'
export { GoalDialog, type GoalDialogProps } from './components/agent/GoalDialog.tsx'
export { TaskList, type TaskListProps } from './components/agent/TaskList.tsx'
export { TasksDialog, type TasksDialogProps } from './components/agent/TasksDialog.tsx'
export { UsageMeters, useMinuteClock } from './components/agent/UsageMeters.tsx'
export {
  SessionInfoDialog,
  SessionInfoPanel,
  type SessionInfoDialogProps,
  type SessionInfoPanelProps,
} from './components/agent/SessionInfoDialog.tsx'
export {
  McpDialog,
  McpPanel,
  McpPanelActions,
  useMcpPanel,
  type McpDialogProps,
  type McpPanelModel,
  type McpPanelProps,
} from './components/agent/McpDialog.tsx'
export { SkillsDialog, type SkillsDialogProps } from './components/agent/SkillsDialog.tsx'
export { HostFilesDialog, type HostFilesDialogProps } from './components/agent/HostFilesDialog.tsx'
export { SessionList, SessionListItem, type SessionListItemProps, type SessionListProps } from './components/agent/SessionList.tsx'
export {
  SessionBrowser,
  SessionSearch,
  rowShapeClass,
  type GroupTarget,
  type WorktreesTarget,
  type SessionBrowserProps,
} from './components/agent/SessionBrowser.tsx'
export { alreadyInTeam, crossOwnerDrop, rowOwner, teamDropRefusal, type TeamMove } from './lib/team-drop.ts'
export {
  SessionFilters,
  SessionFiltersButton,
  type SessionFiltersButtonProps,
  type SessionFiltersProps,
} from './components/agent/SessionFilters.tsx'
export { WorktreeChip, worktreeChipTitle } from './components/worktree/WorktreeChip.tsx'
export {
  WorktreeList,
  WORKTREE_REFUSAL_TEXT,
  worktreeHomesText,
  worktreeKeepText,
  worktreeStatusText,
  type WorktreeArchiveStep,
  type WorktreeListProps,
} from './components/worktree/WorktreeList.tsx'
export { WorktreesDialog, type WorktreesDialogProps } from './components/worktree/WorktreesDialog.tsx'
export { WorktreeRollout, type WorktreeRolloutProps, type WorktreeSource } from './components/worktree/WorktreeRollout.tsx'
export { KeepAwakeNote } from './components/agent/KeepAwakeNote.tsx'
export type { KeepAwakeNoteProps } from './components/agent/KeepAwakeNote.tsx'
export { SessionItem, type SelectModifiers, type SessionItemProps } from './components/agent/SessionItem.tsx'
export { AgentAvatar, AgentHeading, LeadChip, type AgentAvatarProps, type AgentHeadingProps } from './components/agent/AgentAvatar.tsx'
export {
  AvatarDialog,
  FaceView,
  type AvatarDialogAgent,
  type AvatarDialogProps,
  type FaceViewProps,
} from './components/agent/AvatarDialog.tsx'
export {
  CONTEXT_WRAP_UP_DEFAULT,
  FACE_HUES,
  FACE_TONE_VALUES,
  faceOklch,
  faceProjectOf,
  faceHtml,
  faceStateOf,
  faceSvg,
  faceThemeDeclarations,
  type FaceState,
  type FaceSvgOptions,
  type FaceTheme,
} from './lib/face-svg.ts'
export { AccountConnectDialog, type AccountConnectDialogProps } from './components/agent/AccountConnectDialog.tsx'
export { SessionStatusIcon } from './components/agent/SessionStatusIcon.tsx'
export { EngineIcon, engineMark, vendorMarkClass, vendorTextClass } from './components/agent/EngineIcon.tsx'
export {
  type ShellStepOptions,
  type Step,
  type StepKind,
  type TaskStepOptions,
  StepRow,
  sessionSteps,
} from './components/agent/SessionSteps.tsx'
export { SubagentStrip } from './components/agent/SubagentStrip.tsx'
export { FleetStrip, type FleetStripProps } from './components/agent/FleetStrip.tsx'
export { ShellStrip, type ShellStripProps } from './components/agent/ShellStrip.tsx'
export { useShellFrame, type ShellFrame, type ShellFrameOptions } from './components/agent/use-shell-frame.ts'
export { ShellActionsProvider, useShellActions, type ShellActions } from './components/agent/shell-actions.tsx'
export {
  SHELL_AGENT_WRITE_NOTE,
  SHELL_GLYPH,
  SHELL_KILL_GLYPH,
  shellAgentWriteLabel,
  shellKeepAwakeLabel,
  shellGrantable,
  shellInfoFailed,
  shellInfoLabel,
  shellInfoStatusText,
  shellTitle,
} from './components/terminal/shell-row.ts'
export { ProjectIcon } from './components/agent/ProjectIcon.tsx'
export { SessionEmptyState, type SessionEmptyStateProps } from './components/agent/SessionEmptyState.tsx'
export { PromptTokenText, SessionNamesProvider, SkillNamesProvider } from './components/agent/PromptTokenText.tsx'
export { STATUS_META } from './components/agent/status.ts'
export { ContextRing } from './components/agent/ContextRing.tsx'

export { cn } from './lib/utils.ts'
export { copyText } from './lib/clipboard.ts'
export { isMutatingTool, toolIcon } from './lib/tool-icon.ts'
export {
  formatAgoPrecise,
  formatBytes,
  formatCost,
  formatCountdown,
  formatDuration,
  formatRateLimitWindow,
  formatRateLimitWindowLong,
  formatRelativeTime,
  formatTokens,
  friendlyModel,
  rateLimitWindowSeconds,
  toolInputPreview,
} from './lib/format.ts'
export {
  archivedBannerText,
  conversationDate,
  conversationRowText,
  conversationList,
  conversationRecovery,
  conversationSpan,
  discardConfirmText,
  startNewConversation,
  uncertainPromptOf,
  type ArchivedBannerText,
  type ConfirmDiscard,
  type ConversationRecovery,
  type CutRequest,
  type ConversationRowText,
  type CutClient,
  type DiscardConfirmText,
} from './lib/conversations.ts'
