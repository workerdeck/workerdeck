import { WIDGET_TOOLS, WIDGET_TOOL_SHAPES, type WidgetDirectory } from './widget-tool.ts'
import { PANEL_TOOLS, PANEL_TOOL_SHAPES, type PanelDirectory } from './panel-tool.ts'
import {
  CONTEXT_RESET_TOOL,
  CONTEXT_RESET_TOOL_SHAPE,
  isContextResetToolName,
  runContextResetTool,
  type ContextResetDirectory,
} from './context-reset.ts'
import { gatewayToolSpec, type GatewayToolOutput, type GatewayToolShape, type GatewayToolSpec } from './gateway-tools.ts'
import {
  SESSION_INFO_TOOL,
  SESSION_INFO_TOOL_SHAPE,
  isSessionInfoToolName,
  runSessionInfoTool,
  type SessionReportSource,
} from './session-report.ts'
import {
  CHANGE_AVATAR_TOOL,
  CHANGE_AVATAR_TOOL_SHAPE,
  isChangeAvatarToolName,
  runChangeAvatarTool,
  type AvatarDirectory,
} from './avatar-tool.ts'
import { SET_STATUS_TOOL, SET_STATUS_TOOL_SHAPE, isSetStatusToolName, runSetStatusTool, type StatusLabelSink } from './status-label.ts'
import { MCP_TOOL_SHAPE, isMcpToolName, mcpToolNames, runMcpTool, type McpControl } from './mcp-tool.ts'
import {
  PEER_TOOL_NAMES,
  PEER_TOOL_SHAPES,
  SUPERVISOR_TOOL_NAMES,
  SUPERVISOR_TOOL_SHAPES,
  isPeerToolName,
  isSupervisorToolName,
  runPeerTool,
  runSupervisorTool,
  type PeerDirectory,
} from './peers.ts'
import { QUESTION_TOOLS, QUESTION_TOOL_SHAPES, type QuestionDirectory } from './question-tool.ts'
import { GOAL_TOOL_NAMES, GOAL_TOOL_SHAPE, isGoalToolName, runGoalTool, type GoalDirectory } from './goal-tool.ts'
import {
  AGENT_TOOL_SHAPE,
  agentToolNames,
  isAgentToolName,
  runAgentTool,
  type AgentLeadGates,
  type AgentToolDirectory,
} from './agent-tools.ts'
import { SHELL_TOOL_SHAPES, isShellToolName, runShellTool, shellToolNames, type ShellDirectory, type ShellProposalGate } from './shells.ts'

export type SessionToolSources = {
  report?: SessionReportSource
  status?: StatusLabelSink
  panels?: PanelDirectory
  widgets?: WidgetDirectory
  avatar?: AvatarDirectory
  reset?: ContextResetDirectory
  peers?: PeerDirectory
  supervise?: boolean
  shells?: ShellDirectory
  mcp?: McpControl
  questions?: QuestionDirectory
  goals?: GoalDirectory
  write: boolean
  propose?: ShellProposalGate
  agents?: { directory: AgentToolDirectory; lead?: AgentLeadGates; done: boolean }
}

export type SessionTool = GatewayToolShape & { name: string; run(args: unknown, signal?: AbortSignal): Promise<GatewayToolOutput> }

// The gateway's own tools a session is offered, session_info, set_status, change_avatar, context_reset, peers, shells, mcp_reconnect, mcp_reload, goals: the order every engine
// registers them in.
export function sessionTools(sources: SessionToolSources, from: () => string): SessionTool[] {
  const { report, status, avatar, panels, widgets, reset, peers, supervise, shells, mcp, goals, questions, write, propose, agents } =
    sources
  return [
    ...(report ? [{ name: SESSION_INFO_TOOL, ...SESSION_INFO_TOOL_SHAPE, run: () => runSessionInfoTool(report, from()) }] : []),
    ...(status
      ? [{ name: SET_STATUS_TOOL, ...SET_STATUS_TOOL_SHAPE, run: (args: unknown) => runSetStatusTool(status, from(), args) }]
      : []),
    ...(panels
      ? PANEL_TOOLS.names.map((name) => ({
          name,
          ...PANEL_TOOL_SHAPES[name],
          run: (args: unknown) => PANEL_TOOLS.run(panels, from(), name, args),
        }))
      : []),
    ...(widgets
      ? WIDGET_TOOLS.names.map((name) => ({
          name,
          ...WIDGET_TOOL_SHAPES[name],
          run: (args: unknown) => WIDGET_TOOLS.run(widgets, from(), name, args),
        }))
      : []),
    ...(avatar
      ? [{ name: CHANGE_AVATAR_TOOL, ...CHANGE_AVATAR_TOOL_SHAPE, run: (args: unknown) => runChangeAvatarTool(avatar, from(), args) }]
      : []),
    ...(reset
      ? [{ name: CONTEXT_RESET_TOOL, ...CONTEXT_RESET_TOOL_SHAPE, run: (args: unknown) => runContextResetTool(reset, from(), args) }]
      : []),
    ...(peers
      ? PEER_TOOL_NAMES.map((name) => ({ name, ...PEER_TOOL_SHAPES[name], run: (args: unknown) => runPeerTool(peers, from(), name, args) }))
      : []),
    ...(peers && supervise === true
      ? SUPERVISOR_TOOL_NAMES.map((name) => ({
          name,
          ...SUPERVISOR_TOOL_SHAPES[name],
          run: (args: unknown) => runSupervisorTool(peers, from(), name, args),
        }))
      : []),
    ...(shells
      ? shellToolNames(write, propose !== undefined).map((name) => ({
          name,
          ...SHELL_TOOL_SHAPES[name],
          run: (args: unknown, signal?: AbortSignal) => runShellTool(shells, from(), name, args, { write, gate: propose, signal }),
        }))
      : []),
    ...(mcp
      ? mcpToolNames(mcp).map((name) => ({ name, ...MCP_TOOL_SHAPE[name], run: (args: unknown) => runMcpTool(mcp, from(), name, args) }))
      : []),
    ...(questions
      ? QUESTION_TOOLS.names.map((name) => ({
          name,
          ...QUESTION_TOOL_SHAPES[name],
          run: (args: unknown) => QUESTION_TOOLS.run(questions, from(), name, args),
        }))
      : []),
    ...(goals
      ? GOAL_TOOL_NAMES.map((name) => ({ name, ...GOAL_TOOL_SHAPE[name], run: (args: unknown) => runGoalTool(goals, from(), name, args) }))
      : []),
    ...(agents
      ? agentToolNames(agents.lead !== undefined, agents.done).map((name) => ({
          name,
          ...AGENT_TOOL_SHAPE[name],
          run: (args: unknown, signal?: AbortSignal) =>
            runAgentTool({ directory: agents.directory, lead: agents.lead, signal }, from(), name, args),
        }))
      : []),
  ]
}

export function sessionToolSpecs(sources: SessionToolSources): GatewayToolSpec[] {
  return sessionTools(sources, () => '').map((tool) => gatewayToolSpec(tool.name, tool))
}

// By name rather than by offer, so a write tool the session does not hold answers with the refusal, not as unknown.
export function runSessionTool(
  sources: SessionToolSources,
  from: string,
  name: string,
  args: unknown,
  signal?: AbortSignal,
): Promise<GatewayToolOutput> | undefined {
  if (sources.report && isSessionInfoToolName(name)) {
    return runSessionInfoTool(sources.report, from)
  }
  if (sources.status && isSetStatusToolName(name)) {
    return runSetStatusTool(sources.status, from, args)
  }
  if (sources.panels && PANEL_TOOLS.is(name)) {
    return PANEL_TOOLS.run(sources.panels, from, name, args)
  }
  if (sources.widgets && WIDGET_TOOLS.is(name)) {
    return WIDGET_TOOLS.run(sources.widgets, from, name, args)
  }
  if (sources.avatar && isChangeAvatarToolName(name)) {
    return runChangeAvatarTool(sources.avatar, from, args)
  }
  if (sources.reset && isContextResetToolName(name)) {
    return runContextResetTool(sources.reset, from, args)
  }
  if (sources.peers && isPeerToolName(name)) {
    return runPeerTool(sources.peers, from, name, args)
  }
  if (sources.peers && sources.supervise === true && isSupervisorToolName(name)) {
    return runSupervisorTool(sources.peers, from, name, args)
  }
  if (sources.shells && isShellToolName(name)) {
    return runShellTool(sources.shells, from, name, args, { write: sources.write, gate: sources.propose, signal })
  }
  if (sources.mcp && isMcpToolName(name)) {
    return runMcpTool(sources.mcp, from, name, args)
  }
  if (sources.questions && QUESTION_TOOLS.is(name)) {
    return QUESTION_TOOLS.run(sources.questions, from, name, args)
  }
  if (sources.goals && isGoalToolName(name)) {
    return runGoalTool(sources.goals, from, name, args)
  }
  if (sources.agents && isAgentToolName(name)) {
    return runAgentTool({ directory: sources.agents.directory, lead: sources.agents.lead, signal }, from, name, args)
  }
  return undefined
}
