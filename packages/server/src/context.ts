import type { EngineAdapter, PeerDirectory } from '@workerdeck/core'
import type { JobQueue } from '@workerdeck/queue'
import type { PricingOverrides, ProfileEngine } from '@workerdeck/protocol'
import type { WorkerServerOptions } from './options.ts'
import type { MeshService } from './mesh/service.ts'
import type { AccountService } from './services/accounts.ts'
import type { AgentService } from './services/agents.ts'
import type { AttachmentStore } from './services/attachments.ts'
import type { AuthService } from './services/auth.ts'
import type { AvailabilityTracker } from './services/availability.ts'
import type { ProfileModels } from './services/profile-models.ts'
import type { Reactions } from './services/reactions.ts'
import type { Presence } from './services/presence.ts'
import type { AttachedClients } from './services/attached-clients.ts'
import type { EngineSleepTimers } from './services/engine-sleep.ts'
import type { QuestionService } from './services/questions.ts'
import type { GoalService } from './services/goals.ts'
import type { LifecycleLocks } from './services/lifecycle-locks.ts'
import type { ConversationCuts } from './services/conversation-cuts.ts'
import type { HistoryReader } from './services/history-reader.ts'
import type { HostFileRoots } from './services/host-files.ts'
import type { HostImages } from './services/host-images.ts'
import type { WidgetService } from './services/widgets.ts'
import type { SessionParkManager } from './services/parking.ts'
import type { ProducedFileStore } from './services/produced-files.ts'
import type { ProfileService } from './services/profiles.ts'
import type { PromptAcks } from './services/prompt-acks.ts'
import type { ProjectInfoService } from './services/project-info.ts'
import type { ProjectRoots } from './services/project-roots.ts'
import type { SessionRegistry } from './services/registry.ts'
import type { SessionFactory } from './services/session-factory.ts'
import type { SessionRecords } from './services/session-records.ts'
import type { ShellRegistry } from './services/shells.ts'

export type ServerContext = {
  options: WorkerServerOptions
  basePath: string
  maxBodyBytes: number
  adapterFor: (engine: ProfileEngine | undefined) => EngineAdapter

  profiles: ProfileService
  accounts: AccountService
  availability: AvailabilityTracker
  profileModels: ProfileModels
  auth: AuthService
  factory: SessionFactory
  agents: AgentService
  keepsAwake?: () => boolean | 'always'

  registry: SessionRegistry
  parking: SessionParkManager
  history: HistoryReader
  locks: LifecycleLocks
  records: SessionRecords
  cuts: ConversationCuts
  engineSleep: EngineSleepTimers
  questions: QuestionService
  goals: GoalService
  // Undefined when peer messaging is off; the send path then resolves no `#` mentions.
  peers: PeerDirectory | undefined
  mesh: MeshService | undefined
  reactions: Reactions
  presence: Presence
  attached: AttachedClients
  promptAcks: PromptAcks
  projects: ProjectInfoService
  projectArchive: ProjectRoots
  projectRegistry: ProjectRoots
  queue: JobQueue | undefined
  attachmentStore: AttachmentStore
  producedFiles: ProducedFileStore
  hostImages: HostImages
  widgets: WidgetService | undefined

  hostFiles: HostFileRoots | null
  hostFilesWritable: boolean
  maxHostFileBytes: number
  maxHostDirEntries: number
  ripgrep: string | undefined

  shells: ShellRegistry | null
  // Minted per `createWorkerServer`; a shell record stamped with another one was started by a gateway that is gone.
  generation: string
  // The accepted subset of `options.pricing.overrides`, as clients are told them.
  pricingOverrides: PricingOverrides | undefined
}
