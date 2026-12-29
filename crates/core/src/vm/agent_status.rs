use crate::protocol::{Body, ContentBlock, Event};
use crate::rest::{ActivityKind, SessionActivity, SessionInfo, SessionStatus};
use crate::vm::{
    session_chrome::is_busy,
    text::{collapse_whitespace, js_trim},
    tool_titles::builtin_tool_title,
};
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentState {
    Idle,
    Working,
    Attention,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AgentStatus {
    #[serde(rename = "questionCount", skip_serializing_if = "is_zero")]
    pub question_count: u32,
    pub state: AgentState,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct LiveCardStatus {
    #[serde(rename = "questionCount", skip_serializing_if = "is_zero")]
    pub question_count: u32,
    pub state: AgentState,
    pub text: String,
    pub source: &'static str,
}

fn is_zero(count: &u32) -> bool {
    *count == 0
}

pub fn agent_status(status: SessionStatus, pending: u32, asking: u32, parked: u32, activity: Option<&SessionActivity>) -> AgentStatus {
    let question_count = asking.saturating_add(parked);
    let since = activity.map(|a| a.since);
    if pending > 0 || status == SessionStatus::AwaitingApproval {
        let text = if pending > 0 && asking == pending { "Asking a question" } else { "Waiting for approval" };
        return AgentStatus { state: AgentState::Attention, text: text.into(), since, question_count };
    }
    if matches!(status, SessionStatus::Starting | SessionStatus::Running) {
        let fallback = if status == SessionStatus::Starting { "Starting" } else { "Working" };
        let text = activity.map(|a| a.text.as_str()).filter(|t| !t.is_empty()).unwrap_or(fallback);
        return AgentStatus { state: AgentState::Working, text: text.into(), since, question_count };
    }
    AgentStatus { state: AgentState::Idle, text: String::new(), since: None, question_count }
}

pub fn live_card_status(info: &SessionInfo) -> Option<LiveCardStatus> {
    let AgentStatus { state, mut text, question_count, .. } = agent_status(
        info.status,
        info.pending_permission_count,
        info.pending_question_count.unwrap_or_default(),
        info.open_questions.unwrap_or_default(),
        info.activity.as_ref(),
    );
    if state == AgentState::Idle {
        let label = &info.status_label.as_ref()?.text;
        return (!label.is_empty()).then(|| LiveCardStatus { state, text: label.clone(), source: "label", question_count });
    }
    if state == AgentState::Working && !text.ends_with('…') {
        text.push('…');
    }
    Some(LiveCardStatus { state, text, source: "state", question_count })
}

fn clamp(text: &str) -> String {
    let spaced: String = text.chars().map(|c| if c < ' ' || c == '\u{7f}' { ' ' } else { c }).collect();
    let flat = collapse_whitespace(&spaced);
    let flat = js_trim(&flat);
    if flat.chars().count() > 80 { flat.chars().take(79).chain(['…']).collect() } else { flat.into() }
}

fn tool_kind(name: &str) -> ActivityKind {
    match name.strip_prefix("mcp__workerdeck__").unwrap_or(name) {
        "Read" | "Grep" | "Glob" | "WebFetch" | "WebSearch" | "ToolSearch" | "CodexWebSearch" | "CodexImageView" | "fs_read"
        | "fs_list" | "web_search" | "web_fetch" | "download" | "read_file" | "view_file" | "list_dir" | "grep_search" | "find_by_name"
        | "search_web" | "read_url_content" | "acp_read" | "acp_search" | "acp_fetch" => ActivityKind::Reading,
        "Edit"
        | "MultiEdit"
        | "Write"
        | "NotebookEdit"
        | "CodexFileChange"
        | "fs_write"
        | "write_file"
        | "write_to_file"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "acp_edit" => ActivityKind::Writing,
        "Bash"
        | "PowerShell"
        | "CodexCommand"
        | "run_command"
        | "acp_execute"
        | "shell_list"
        | "shell_read"
        | "eval_script"
        | "shell_run"
        | "shell_write"
        | "shell_kill"
        | "shell_request_write"
        | "shell_propose" => ActivityKind::Command,
        _ => ActivityKind::Working,
    }
}

pub fn tool_activity(name: &str, input: &Value) -> String {
    let verb = match name {
        "Read" => "Reading",
        "Edit" | "MultiEdit" | "NotebookEdit" => "Editing",
        "Write" => "Writing",
        "Bash" => return "Running a command".into(),
        "Grep" => return "Searching code".into(),
        "Glob" => return "Finding files".into(),
        "WebFetch" => return "Fetching a web page".into(),
        "WebSearch" => return "Searching the web".into(),
        "Task" | "Agent" => return "Running a sub-agent".into(),
        "TodoWrite" => return "Updating the checklist".into(),
        "ToolSearch" => return "Loading tools".into(),
        "Skill" => return "Loading a skill".into(),
        _ => {
            if let Some(title) = builtin_tool_title(name) {
                return title.into();
            }
            let mcp = name
                .strip_prefix("mcp__")
                .and_then(|s| s.get(s.chars().next()?.len_utf8()..)?.split_once("__"))
                .map(|(_, tool)| tool)
                .filter(|s| !s.is_empty() && !name.contains(['\n', '\r', '\u{2028}', '\u{2029}']));
            let text = clamp(mcp.unwrap_or(name));
            return if text.is_empty() { "Using a tool".into() } else { text };
        }
    };
    let path = input.get("file_path").or_else(|| input.get("notebook_path")).and_then(Value::as_str).unwrap_or_default();
    let file = path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default();
    clamp(&format!("{verb} {file}"))
}

pub fn fold_activity(previous: &mut Option<SessionActivity>, event: &Event) {
    match &event.body {
        Body::StatusChanged { status, fresh, .. } => {
            if !is_busy(*status) {
                *previous = None;
            } else if *fresh || previous.is_none() {
                *previous = Some(SessionActivity { kind: Some(ActivityKind::Thinking), text: "Thinking".into(), since: event.ts });
            }
        }
        Body::ConversationReset { .. } | Body::SessionClosed(_) | Body::EngineSleep(_) => *previous = None,
        Body::StreamDelta(delta) if delta.parent_tool_use_id.is_none() && delta.event_type == "content_block_delta" => {
            if let Some(activity) = previous {
                let kind = match delta.delta_type.as_deref() {
                    Some("text_delta") => ActivityKind::Writing,
                    Some("thinking_delta") => ActivityKind::Thinking,
                    _ => return,
                };
                "Thinking".clone_into(&mut activity.text);
                activity.kind = Some(kind);
            }
        }
        Body::AssistantMessage(message) if message.parent_tool_use_id.is_none() => {
            let Some(activity) = previous else {
                return;
            };
            for block in message.content.iter().rev() {
                match block {
                    ContentBlock::ToolUse { name, input, .. } => {
                        activity.text = tool_activity(name, input);
                        activity.kind = Some(tool_kind(name));
                    }
                    ContentBlock::Text(text) if message.string_content && js_trim(text).is_empty() => return,
                    ContentBlock::Text(_) | ContentBlock::Thinking { .. } => {
                        activity.text = "Thinking".into();
                        activity.kind =
                            Some(if matches!(block, ContentBlock::Text(_)) { ActivityKind::Writing } else { ActivityKind::Thinking });
                    }
                    _ => continue,
                }
                break;
            }
        }
        _ => {}
    }
}
