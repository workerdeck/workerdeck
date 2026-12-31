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
export { Dialog, DialogBody, DialogClose, DialogContent, DialogHeader, DialogRow } from './components/ui/Dialog.tsx'
export { Tip, TooltipContent, TooltipProvider } from './components/ui/Tooltip.tsx'
export { Toaster, toast } from './components/ui/Sonner.tsx'
export { CopyButton, type CopyButtonProps } from './components/ui/CopyButton.tsx'
export { Spinner } from './components/ui/Spinner.tsx'
export { Splitter, type SplitterProps } from './components/ui/Splitter.tsx'
export { Empty, EmptyKey } from './components/ui/Empty.tsx'
export { ProgressRing, type ProgressRingProps } from './components/ui/ProgressRing.tsx'
export {
  SessionPanel,
  type ApprovalPromptProps,
  type SessionControls,
  type SessionPanelProps,
  type SessionSurfacePanel,
  type SessionVitals,
  type TerminalMetrics,
} from './components/agent/SessionPanel.tsx'
export { useDiscardConfirmation } from './components/agent/DiscardInputDialog.tsx'
export { PastBanner, type PastBannerProps } from './components/agent/PastBanner.tsx'
export { TerminalTranscript, Transcript, type TerminalTranscriptProps, type TranscriptProps } from './components/agent/Transcript.tsx'
export {
  TranscriptView,
  type ToolRenderer,
  type TranscriptViewLane,
  type TranscriptViewProps,
  type TranscriptViewRow,
} from './components/agent/TranscriptView.tsx'
export { type TranscriptLane } from './components/agent/TranscriptRows.tsx'
export { SpeakerProvider } from './components/terminal/peer-names.tsx'
export { ViewerPictureProvider } from './components/agent/person-picture.tsx'
export { PersonFace, ViewerFaces } from './components/agent/PersonFace.tsx'
export { LivePresence, useRowReactions } from './components/agent/Presence.tsx'
export { cardViewers, peopleOf, type CardViewers, type HostPerson } from './lib/viewers.ts'
export {
  LiveBar,
  SpeakerFace,
  SpeakerName,
  useCast,
  useExperienceLane,
  useLiveStatus,
  type Cast,
  type Speaker,
} from './components/agent/experience.tsx'
export { agentHue, personHue } from './lib/identity-hue.ts'
export { TerminalSurface, type TerminalSurfaceProps } from './components/terminal/surface.tsx'
export { TerminalPermissionPrompt, type TerminalPermissionPromptProps } from './components/terminal/PermissionPrompt.tsx'
export { TerminalShellProposalPrompt, type TerminalShellProposalPromptProps } from './components/terminal/ShellProposalPrompt.tsx'
export { TerminalAgentCreatePrompt, type TerminalAgentCreatePromptProps } from './components/terminal/AgentCreatePrompt.tsx'
export { TerminalAgentUpdatePrompt, type TerminalAgentUpdatePromptProps } from './components/terminal/AgentUpdatePrompt.tsx'
export { TerminalQuestionPrompt, type TerminalQuestionPromptProps } from './components/terminal/QuestionPrompt.tsx'
export { TerminalDiff } from './components/terminal/diff.tsx'
export { Band, Blank, Ink, Row, type RowProps, type Tone } from './components/terminal/row.tsx'
export { CopyAction, WithActions, type TerminalAffordances } from './components/terminal/affordances.tsx'
export { FileLinkProvider } from './components/terminal/file-link.tsx'
export { parseFileLink } from './lib/file-link.ts'
export { type PathHit } from './lib/path-match.ts'
export { usePathLinks } from './components/agent/use-path-links.ts'
export { Conversation, ConversationContent, type ConversationProps } from './components/agent/Conversation.tsx'
export { ImageViewerProvider, ViewableImage } from './components/agent/image-viewer.tsx'
export { QUESTION_BEHAVIORS } from './lib/question-behaviors.ts'
export { Composer, type ComposerProps } from './components/agent/Composer.tsx'
export { mergeComposerRows, skillPrompt } from './components/agent/composer-commands.ts'
export { ModelSelect, type ModelSelectProps } from './components/agent/ModelSelect.tsx'
export { PermissionModeSelect, type PermissionModeSelectProps } from './components/agent/PermissionModeSelect.tsx'
export { StatusBar, type StatusBarProps } from './components/agent/StatusBar.tsx'
export { ContextDialog, ContextPanel, type ContextDialogProps, type ContextPanelProps } from './components/agent/ContextDialog.tsx'
export { UsageDialog, type UsageDialogProps } from './components/agent/UsageDialog.tsx'
export { GoalDialog, type GoalDialogProps } from './components/agent/GoalDialog.tsx'
export { UsageMeters } from './components/agent/UsageMeters.tsx'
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
  type McpAction,
  type McpDialogProps,
  type McpPanelModel,
  type McpPanelProps,
  type McpPendingSignIn,
} from './components/agent/McpDialog.tsx'
export { SessionBrowser, SessionSearch, rowShapeClass, type SessionBrowserProps } from './components/agent/SessionBrowser.tsx'
export { UNPAIRED_GATEWAYS, teamDropRefusal, teamMoveLead, type MeshLinks, type TeamMove } from './lib/team-drop.ts'
export {
  SessionFilters,
  SessionFiltersButton,
  type SessionFiltersButtonProps,
  type SessionFiltersProps,
} from './components/agent/SessionFilters.tsx'
export { WorktreeChip } from './components/worktree/WorktreeChip.tsx'
export { WorktreeList, type WorktreeListProps } from './components/worktree/WorktreeList.tsx'
export { WorktreeRollout, type WorktreeRolloutProps, type WorktreeSource } from './components/worktree/WorktreeRollout.tsx'
export { SessionItem, type SelectModifiers, type SessionItemProps } from './components/agent/SessionItem.tsx'
export { AgentAvatar, AgentHeading, type AgentAvatarProps, type AgentHeadingProps } from './components/agent/AgentAvatar.tsx'
export { avatarAgentFor, type AvatarTarget } from './lib/avatar-picker.ts'
export { AvatarDialog, type AvatarDialogProps } from './components/agent/AvatarDialog.tsx'
export {
  CONTEXT_VISIBLE,
  CONTEXT_CAUTION,
  CONTEXT_CRITICAL,
  contextFill,
  contextWarning,
  faceProjectOf,
  faceStateOf,
  faceThemeDeclarations,
} from './lib/face-svg.ts'
export { AccountConnectDialog, type AccountConnectDialogProps } from './components/agent/AccountConnectDialog.tsx'
export { SessionStatusIcon } from './components/agent/SessionStatusIcon.tsx'
export { EngineIcon, engineMark, vendorMarkClass, vendorTextClass } from './components/agent/EngineIcon.tsx'
export { type Step, StepRow, sessionSteps } from './components/agent/SessionSteps.tsx'
export { SubagentStrip } from './components/agent/SubagentStrip.tsx'
export { FleetStrip, type FleetStripProps } from './components/agent/FleetStrip.tsx'
export { ShellStrip, type ShellStripProps } from './components/agent/ShellStrip.tsx'
export { PROJECT_GLYPHS, ProjectIcon } from './components/agent/ProjectIcon.tsx'
export { SessionEmptyState, type SessionEmptyStateProps } from './components/agent/SessionEmptyState.tsx'
export { SessionNamesProvider } from './components/agent/PromptTokenText.tsx'

export { cn } from './lib/utils.ts'
export { type WidgetCall, type WidgetHost } from './lib/widget-calls.ts'
export { copyText } from './lib/clipboard.ts'
export {
  agentStatus,
  WAITING_FOR_APPROVAL,
  ASKING_A_QUESTION,
  type AgentActivity,
  type AgentStatus,
  type AgentStatusState,
  type LiveAgentReadings,
} from './lib/agent-status.ts'
export { formatAgoPrecise, formatCost, formatCountdown, formatRelativeTime, formatTokens, friendlyModel } from './lib/format.ts'
export {
  conversationDate,
  conversationRowText,
  conversationList,
  conversationRecovery,
  startNewConversation,
  uncertainPromptOf,
  type ConversationRecovery,
  type DiscardConfirmText,
} from './lib/conversations.ts'
export { FoldAvatar, type FoldAvatarProps } from './components/agent/FoldAvatar.tsx'
export { foldSvg, type FoldOptions, type FoldState } from './lib/fold.ts'
