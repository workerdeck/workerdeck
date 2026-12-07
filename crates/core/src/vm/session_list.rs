use crate::rest::{
    ChecklistStatus, Entries, GatewayRelayMeta, ProjectEntry, SessionInfo, SessionStatus, SessionWorktree, ShellInfo, ShellStatus,
    SubagentInfo, SubagentStatus,
};
use crate::vm::collate::{locale_compare, locale_compare_base};
use crate::vm::text::{js_trim, utf16_len};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::HashSet;

pub const SHELL_PROMOTE_MS: f64 = 3000.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionState {
    Attention,
    Working,
    Idle,
    Ended,
}

pub const STATE_ORDER: [SessionState; 4] = [SessionState::Attention, SessionState::Working, SessionState::Idle, SessionState::Ended];

impl SessionState {
    pub fn label(self) -> &'static str {
        match self {
            SessionState::Attention => "Needs attention",
            SessionState::Working => "Working",
            SessionState::Idle => "Idle",
            SessionState::Ended => "Ended",
        }
    }

    pub fn rank(self) -> usize {
        self as usize
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Facet {
    Gateway,
    Adapter,
    State,
    Project,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortBy {
    Recent,
    Name,
    State,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewConfig {
    pub search: String,
    pub gateways: Vec<String>,
    pub adapters: Vec<String>,
    pub states: Vec<SessionState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<String>>,
    pub scoped: bool,
    pub sort_by: SortBy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expanded_teams: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_worktrees: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collapsed_groups: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_members: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expanded_steps: Option<Entries<Vec<FoldableStepKind>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_order: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub earlier_open: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FoldableStepKind {
    Agent,
    Shell,
    Bash,
    Task,
}

impl Default for ViewConfig {
    fn default() -> Self {
        ViewConfig {
            search: String::new(),
            gateways: Vec::new(),
            adapters: Vec::new(),
            states: Vec::new(),
            projects: Some(Vec::new()),
            scoped: true,
            sort_by: SortBy::Recent,
            expanded_teams: None,
            open_worktrees: None,
            collapsed_groups: None,
            pinned_members: None,
            expanded_steps: None,
            group_order: None,
            earlier_open: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeRoot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceScope {
    pub label: String,
    pub roots: Vec<ScopeRoot>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRow {
    pub host_id: String,
    pub host_name: String,
    pub local: bool,
    pub adapter: String,
    pub state: SessionState,
    pub info: SessionInfo,
    pub unseen: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<SessionRow>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team_state: Option<SessionState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGroup {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gateway: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    pub rows: Vec<SessionRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub earlier: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupOptions {
    #[serde(default)]
    pub gateway_count: Option<usize>,
    #[serde(default)]
    pub all: Option<Vec<SessionRow>>,
    #[serde(default)]
    pub relay_hosts: Option<Entries<String>>,
    #[serde(default)]
    pub projects: Option<Vec<HostProject>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostProject {
    pub host_id: String,
    pub host_name: String,
    pub local: bool,
    pub entry: ProjectEntry,
}

pub fn host_project_key(project: &HostProject) -> String {
    format!("{}:{}", project.host_id, normalize_path(&project.entry.root))
}

// The registered projects that still draw an empty heading under `config`: none while an adapter or state filter asks
// for sessions. Archived ones are the caller's to split off, as rows are.
pub fn filter_projects(projects: &[HostProject], config: &ViewConfig, scope: Option<&WorkspaceScope>) -> Vec<HostProject> {
    if !config.adapters.is_empty() || !config.states.is_empty() {
        return Vec::new();
    }
    let needle = js_trim(&config.search).to_lowercase();
    let scoping = if scope_active(config, scope) { scope } else { None };
    let keys = projects_filter(config);
    projects
        .iter()
        .filter(|project| {
            (config.gateways.is_empty() || config.gateways.contains(&project.host_id))
                && (keys.is_empty() || keys.contains(&host_project_key(project)))
                && scoping.is_none_or(|scope| {
                    scope.roots.iter().any(|root| {
                        let host = match &root.host_id {
                            Some(host) => host.to_lowercase() == project.host_id.to_lowercase(),
                            None => project.local,
                        };
                        host && is_within(&root.path, &project.entry.root)
                    })
                })
                && (needle.is_empty()
                    || project.entry.name.to_lowercase().contains(&needle)
                    || project.entry.shortcode.as_ref().is_some_and(|s| s.to_lowercase().contains(&needle)))
        })
        .cloned()
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProjectOption {
    pub key: String,
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupSummary {
    pub sessions: u64,
    pub working: u64,
    pub attention: u64,
    pub unseen: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamSummary {
    pub members: u64,
    pub attention: u64,
    pub working: u64,
    pub idle: u64,
    pub unseen: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubsetSummary {
    pub shown: u64,
    pub total: u64,
    pub causes: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AttentionReason {
    Approval,
    Failed,
    Blocked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Attention {
    pub reasons: Vec<AttentionReason>,
}

pub fn attention_of(info: &SessionInfo) -> Attention {
    let reason = if info.pending_permission_count > 0 || info.status == SessionStatus::AwaitingApproval {
        Some(AttentionReason::Approval)
    } else if info.failure.is_some() {
        Some(AttentionReason::Failed)
    } else if info.status_label.as_ref().and_then(|label| label.waiting_on.as_deref()) == Some("human") {
        Some(AttentionReason::Blocked)
    } else {
        None
    };
    Attention { reasons: reason.into_iter().collect() }
}

pub fn attention_label(reason: AttentionReason) -> &'static str {
    match reason {
        AttentionReason::Approval => "Approval",
        AttentionReason::Failed => "Failed",
        AttentionReason::Blocked => "Blocked",
    }
}

// A reason chip's tooltip: the failure's message, the label the agent is blocked on, or how many approvals wait.
pub fn attention_title(reason: AttentionReason, info: &SessionInfo) -> String {
    match reason {
        AttentionReason::Failed => {
            info.failure.as_ref().map(|f| f.message.clone()).filter(|m| !m.is_empty()).unwrap_or_else(|| "Failed".to_owned())
        }
        AttentionReason::Blocked => match info.status_label.as_ref().map(|l| l.text.as_str()).filter(|t| !t.is_empty()) {
            Some(text) => format!("Waiting on you: {text}"),
            None => "Waiting on you".to_owned(),
        },
        AttentionReason::Approval if info.pending_permission_count > 1 => format!("{} approvals waiting", info.pending_permission_count),
        AttentionReason::Approval => "An approval is waiting".to_owned(),
    }
}

// The state a list sorts, filters and groups by: activity, overridden by `attention_of`, so a failed or blocked session
// reads as Needs attention there while its card still draws what it is doing.
pub fn list_state(row: &SessionRow) -> SessionState {
    if attention_of(&row.info).reasons.is_empty() { row.state } else { SessionState::Attention }
}

pub fn session_state(info: &SessionInfo) -> SessionState {
    if info.pending_permission_count > 0 || info.status == SessionStatus::AwaitingApproval {
        return SessionState::Attention;
    }
    if matches!(info.status, SessionStatus::Failed | SessionStatus::Closed) {
        return SessionState::Ended;
    }
    if matches!(info.status, SessionStatus::Running | SessionStatus::Starting) {
        return SessionState::Working;
    }
    if !running_subagents(info).is_empty() {
        return SessionState::Working;
    }
    SessionState::Idle
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CardStatusSource {
    Label,
    Goal,
    Task,
    Title,
    State,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardStatus {
    pub text: String,
    pub source: CardStatusSource,
}

pub fn card_status(info: &SessionInfo, state: SessionState) -> CardStatus {
    if let Some(label) = info.status_label.as_ref().filter(|label| !label.text.is_empty()) {
        return CardStatus { text: label.text.clone(), source: CardStatusSource::Label };
    }
    if let Some(text) = crate::vm::goal::goal_card_text(info.goal.as_ref()) {
        return CardStatus { text, source: CardStatusSource::Goal };
    }
    let task = info.checklist.iter().flatten().find(|item| item.status == ChecklistStatus::InProgress).map(|item| js_trim(&item.text));
    if let Some(task) = task.filter(|task| !task.is_empty()) {
        return CardStatus { text: task.to_owned(), source: CardStatusSource::Task };
    }
    if let Some(title) = info.title.as_deref().map(js_trim).filter(|title| !title.is_empty()) {
        return CardStatus { text: title.to_owned(), source: CardStatusSource::Title };
    }
    CardStatus { text: state_phrase(info, state).to_owned(), source: CardStatusSource::State }
}

fn state_phrase(info: &SessionInfo, state: SessionState) -> &'static str {
    match state {
        SessionState::Attention => "Waiting for you",
        SessionState::Working if info.status == SessionStatus::Starting => "Starting…",
        SessionState::Working => "Working…",
        SessionState::Idle if info.engine_asleep == Some(true) => "Asleep",
        SessionState::Idle => "Idle",
        SessionState::Ended if info.status == SessionStatus::Failed => "Failed",
        SessionState::Ended => "Ended",
    }
}

fn subagents_of(info: &SessionInfo) -> &[SubagentInfo] {
    info.subagents.as_deref().unwrap_or_default()
}

fn shells_of(info: &SessionInfo) -> &[ShellInfo] {
    info.shells.as_deref().unwrap_or_default()
}

pub fn running_subagents(info: &SessionInfo) -> Vec<SubagentInfo> {
    subagents_of(info).iter().filter(|sub| sub.status == SubagentStatus::Running).cloned().collect()
}

fn trimmed(value: Option<&String>) -> &str {
    value.map(|v| js_trim(v)).unwrap_or("")
}

pub fn is_agent_record(sub: &SubagentInfo) -> bool {
    sub.is_agent == Some(true) || !trimmed(sub.agent_type.as_ref()).is_empty()
}

pub fn subagent_label(sub: &SubagentInfo) -> String {
    let agent = trimmed(sub.agent_type.as_ref());
    let description = trimmed(sub.description.as_ref());
    if !agent.is_empty() && !description.is_empty() {
        return format!("{agent} · {description}");
    }
    [agent, description].into_iter().find(|s| !s.is_empty()).unwrap_or("Sub-agent").to_owned()
}

pub fn relay_hosts_of(relays: &Entries<Option<GatewayRelayMeta>>) -> Entries<String> {
    let mut hosts = Entries::new();
    for (host_id, relay) in relays.iter() {
        if let Some(relay) = relay {
            hosts.set(relay.gateway.clone(), host_id.clone());
        }
    }
    hosts
}

pub fn session_key(host_id: &str, session_id: &str) -> String {
    format!("{host_id}:{session_id}")
}

fn row_key(row: &SessionRow) -> String {
    session_key(&row.host_id, &row.info.id)
}

fn parse_enum<T: for<'de> Deserialize<'de>>(stored: &Value, key: &str) -> Option<T> {
    stored.get(key).and_then(|value| serde_json::from_value(value.clone()).ok())
}

pub fn normalize_view_config(stored: Option<&Value>) -> ViewConfig {
    let mut config = ViewConfig::default();
    let Some(stored) = stored.filter(|s| s.is_object()) else {
        return config;
    };
    if let Some(search) = parse_enum(stored, "search") {
        config.search = search;
    }
    if let Some(gateways) = parse_enum(stored, "gateways") {
        config.gateways = gateways;
    }
    if let Some(adapters) = parse_enum(stored, "adapters") {
        config.adapters = adapters;
    }
    if let Some(states) = parse_enum(stored, "states") {
        config.states = states;
    }
    if let Some(projects) = parse_enum(stored, "projects") {
        config.projects = Some(projects);
    }
    if let Some(scoped) = parse_enum(stored, "scoped") {
        config.scoped = scoped;
    }
    if let Some(sort_by) = parse_enum(stored, "sortBy") {
        config.sort_by = sort_by;
    }
    config.expanded_teams = parse_enum(stored, "expandedTeams");
    config.open_worktrees = parse_enum(stored, "openWorktrees");
    config.collapsed_groups = parse_enum(stored, "collapsedGroups");
    config.pinned_members = parse_enum(stored, "pinnedMembers");
    config.expanded_steps = parse_enum(stored, "expandedSteps");
    config.group_order = parse_enum(stored, "groupOrder");
    config.earlier_open = parse_enum(stored, "earlierOpen");
    config
}

pub fn adapters_of(rows: &[SessionRow]) -> Vec<String> {
    let mut out: Vec<String> = rows.iter().map(|r| r.adapter.clone()).collect::<HashSet<_>>().into_iter().collect();
    out.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    out
}

pub fn projects_of(rows: &[SessionRow]) -> Vec<ProjectOption> {
    let mut by_key: Entries<String> = Entries::new();
    for row in rows {
        by_key.set(project_key(row), project_label(&row.info));
    }
    let mut out: Vec<ProjectOption> = by_key.0.into_iter().map(|(key, label)| ProjectOption { key, label }).collect();
    out.sort_by(|a, b| locale_compare(&a.label.to_lowercase(), &b.label.to_lowercase()));
    out
}

pub fn session_label(info: &SessionInfo) -> String {
    info.title.clone().unwrap_or_else(|| info.id.chars().take(8).collect())
}

// What a row and a session header call the session: an agent by its name, anything else by its label.
pub fn display_name(info: &SessionInfo) -> String {
    info.agent.as_ref().map(|a| a.name.clone()).unwrap_or_else(|| session_label(info))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusBadge {
    Attention,
    Working,
    Failed,
    Closed,
    Parked,
    Asleep,
}

// The glyph on an agent's picture (web `SessionStatusIcon`, iOS `AgentAvatarView`): none for an idle, awake session.
pub fn status_badge(state: SessionState, info: &SessionInfo) -> Option<StatusBadge> {
    let asleep = info.engine_asleep == Some(true);
    match state {
        SessionState::Attention => Some(StatusBadge::Attention),
        SessionState::Working => Some(StatusBadge::Working),
        SessionState::Idle if !asleep => None,
        _ => Some(match info.status {
            SessionStatus::Failed => StatusBadge::Failed,
            SessionStatus::Closed => StatusBadge::Closed,
            SessionStatus::Parked => StatusBadge::Parked,
            _ => StatusBadge::Asleep,
        }),
    }
}

// The rule every client's Sleep action uses: an engine that can sleep, idle, and not already asleep.
pub fn can_sleep(info: &SessionInfo) -> bool {
    info.capabilities.as_ref().is_some_and(|c| c.engine_sleep == Some(true))
        && info.status == SessionStatus::Idle
        && info.engine_asleep != Some(true)
        && info.sdk_session_id.is_some()
}

fn project_base(project_root: &str, worktree: Option<&SessionWorktree>) -> String {
    let root = normalize_path(project_root);
    let Some(worktree) = worktree.filter(|w| !w.primary) else {
        return root;
    };
    let main = normalize_path(&worktree.main);
    if root != main && !root.starts_with(&format!("{main}/")) {
        return root;
    }
    format!("{}{}", normalize_path(&worktree.root), &root[main.len()..])
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_owned()
}

pub fn project_key(row: &SessionRow) -> String {
    let root = row.info.project.as_ref().map(|p| p.root.as_str()).unwrap_or(&row.info.cwd);
    format!("{}:{}", row.host_id, normalize_path(root))
}

pub fn project_label(info: &SessionInfo) -> String {
    match info.project.as_ref().and_then(|p| p.shortcode.as_ref()) {
        Some(shortcode) if !shortcode.is_empty() => shortcode.clone(),
        _ => project_name(info),
    }
}

pub fn project_name(info: &SessionInfo) -> String {
    if let Some(project) = info.project.as_ref().filter(|p| !p.name.is_empty()) {
        return project.name.clone();
    }
    let dir = normalize_path(&info.cwd);
    let base = dir.rsplit('/').next().unwrap_or("");
    if base.is_empty() { "No project".to_owned() } else { base.to_owned() }
}

pub fn project_subpath(info: &SessionInfo) -> Option<String> {
    let root = &info.project.as_ref()?.root;
    if info.cwd.is_empty() {
        return None;
    }
    let base = project_base(root, info.worktree.as_ref());
    let dir = normalize_path(&info.cwd);
    if dir == base {
        return None;
    }
    let rest = dir.strip_prefix(&format!("{base}/"))?;
    if rest.is_empty() { None } else { Some(rest.to_owned()) }
}

pub fn visible_shells(info: &SessionInfo, now: f64) -> Vec<ShellInfo> {
    shells_of(info)
        .iter()
        .filter(|shell| shell.status == ShellStatus::Running && now - shell.started_at >= SHELL_PROMOTE_MS)
        .cloned()
        .collect()
}

fn contains_lower(value: Option<&String>, needle: &str) -> bool {
    value.is_some_and(|v| v.to_lowercase().contains(needle))
}

fn matches_search(row: &SessionRow, needle: &str) -> bool {
    if needle.is_empty() {
        return true;
    }
    let info = &row.info;
    let project = info.project.as_ref();
    session_label(info).to_lowercase().contains(needle)
        || contains_lower(info.agent.as_ref().map(|a| &a.name), needle)
        || info.cwd.to_lowercase().contains(needle)
        || contains_lower(project.map(|p| &p.name), needle)
        || contains_lower(project.and_then(|p| p.shortcode.as_ref()), needle)
        || row.host_name.to_lowercase().contains(needle)
        || row.adapter.to_lowercase().contains(needle)
        || info.id.starts_with(needle)
}

fn is_within(root: &str, path: &str) -> bool {
    let base = normalize_path(root);
    let dir = normalize_path(path);
    dir == base || dir.starts_with(&format!("{base}/"))
}

pub fn in_scope(row: &SessionRow, scope: &WorkspaceScope) -> bool {
    scope.roots.iter().any(|root| {
        let host = match &root.host_id {
            Some(host) => host.to_lowercase() == row.host_id.to_lowercase(),
            None => row.local,
        };
        host && is_within(&root.path, &row.info.cwd)
    })
}

pub fn scope_active(config: &ViewConfig, scope: Option<&WorkspaceScope>) -> bool {
    config.scoped && scope.is_some()
}

fn projects_filter(config: &ViewConfig) -> &[String] {
    config.projects.as_deref().unwrap_or_default()
}

pub fn filter_rows(rows: &[SessionRow], config: &ViewConfig, scope: Option<&WorkspaceScope>) -> Vec<SessionRow> {
    let needle = js_trim(&config.search).to_lowercase();
    let scoping = if scope_active(config, scope) { scope } else { None };
    let projects = projects_filter(config);
    rows.iter()
        .filter(|row| {
            (config.gateways.is_empty() || config.gateways.contains(&row.host_id))
                && (config.adapters.is_empty() || config.adapters.contains(&row.adapter))
                && (config.states.is_empty() || config.states.contains(&list_state(row)))
                && (projects.is_empty() || projects.contains(&project_key(row)))
                && scoping.is_none_or(|scope| in_scope(row, scope))
                && matches_search(row, &needle)
        })
        .cloned()
        .collect()
}

fn unit_state(row: &SessionRow) -> SessionState {
    row.team_state.unwrap_or_else(|| list_state(row))
}

fn project_group_label(row: &SessionRow, multi_gateway: bool) -> String {
    if multi_gateway { format!("{} {}", row.host_name, project_label(&row.info)) } else { project_label(&row.info) }
}

fn project_group_rank(row: &SessionRow, multi_gateway: bool) -> String {
    let label = project_label(&row.info).to_lowercase();
    if multi_gateway { format!("{}\u{0}{label}", row.host_name.to_lowercase()) } else { label }
}

fn recency(row: &SessionRow) -> f64 {
    row.info.last_activity_at.unwrap_or(row.info.created_at)
}

fn by_recency(a: &SessionRow, b: &SessionRow) -> Ordering {
    sign(recency(b) - recency(a))
}

fn sign(delta: f64) -> Ordering {
    delta.partial_cmp(&0.0).unwrap_or(Ordering::Equal)
}

fn compare(a: &SessionRow, b: &SessionRow, sort_by: SortBy) -> Ordering {
    match sort_by {
        SortBy::Recent => by_recency(a, b),
        SortBy::Name => locale_compare_base(&session_label(&a.info), &session_label(&b.info)).then_with(|| by_recency(a, b)),
        SortBy::State => unit_state(a).rank().cmp(&unit_state(b).rank()).then_with(|| by_recency(a, b)),
    }
}

fn is_earlier(row: &SessionRow) -> bool {
    row.info.agent.is_none() && list_state(row) == SessionState::Ended
}

fn project_target(row: &SessionRow, group: &mut SessionGroup) {
    group.host_id = Some(row.host_id.clone());
    let cwd = row.info.project.as_ref().map(|p| p.root.as_str()).unwrap_or(&row.info.cwd);
    if !cwd.is_empty() {
        group.cwd = Some(cwd.to_owned());
    }
}

pub fn group_rows(rows: &[SessionRow], config: &ViewConfig, options: &GroupOptions) -> Vec<SessionGroup> {
    let empty = Entries::new();
    let relay_hosts = options.relay_hosts.as_ref().unwrap_or(&empty);
    let mut units = team_units(rows, options.all.as_deref().unwrap_or(rows), relay_hosts);
    units.sort_by(|a, b| compare(a, b, config.sort_by));
    let (earlier, sorted): (Vec<SessionRow>, Vec<SessionRow>) = units.into_iter().partition(is_earlier);
    let trailing: Vec<SessionGroup> = if earlier.is_empty() {
        Vec::new()
    } else {
        vec![SessionGroup {
            key: "earlier".into(),
            label: Some("Earlier".into()),
            rows: earlier,
            earlier: Some(true),
            ..SessionGroup::default()
        }]
    };
    let projects = options.projects.as_deref().unwrap_or_default();
    let gateway_count = options
        .gateway_count
        .unwrap_or_else(|| rows.iter().map(|r| &r.host_id).chain(projects.iter().map(|p| &p.host_id)).collect::<HashSet<_>>().len());
    let multi_gateway = gateway_count > 1;
    let mut groups: Vec<(String, SessionGroup)> = Vec::new();
    for row in sorted {
        let key = project_key(&row);
        if let Some((_, group)) = groups.iter_mut().find(|(_, g)| g.key == key) {
            group.rows.push(row);
            continue;
        }
        let rank = project_group_rank(&row, multi_gateway);
        let mut group = SessionGroup { key: key.clone(), label: Some(project_group_label(&row, multi_gateway)), ..SessionGroup::default() };
        project_target(&row, &mut group);
        if multi_gateway {
            group.gateway = Some(row.host_name.clone());
            group.project = Some(project_label(&row.info));
        }
        group.rows.push(row);
        groups.push((rank, group));
    }
    // Judged on the unfiltered list: a project whose agents a filter hid, or whose only agent draws under a lead
    // elsewhere, has agents. An ended session outside any agent is not one.
    let drawn: HashSet<String> = options.all.as_deref().unwrap_or(rows).iter().filter(|r| !is_earlier(r)).map(project_key).collect();
    for project in projects {
        let key = host_project_key(project);
        if drawn.contains(&key) || groups.iter().any(|(_, g)| g.key == key) {
            continue;
        }
        let label = project.entry.shortcode.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| project.entry.name.clone());
        let rank =
            if multi_gateway { format!("{}\u{0}{}", project.host_name.to_lowercase(), label.to_lowercase()) } else { label.to_lowercase() };
        let mut group = SessionGroup {
            key,
            label: Some(if multi_gateway { format!("{} {label}", project.host_name) } else { label.clone() }),
            host_id: Some(project.host_id.clone()),
            cwd: Some(project.entry.root.clone()),
            ..SessionGroup::default()
        };
        if multi_gateway {
            group.gateway = Some(project.host_name.clone());
            group.project = Some(label);
        }
        groups.push((rank, group));
    }
    groups.sort_by(|a, b| locale_compare(&a.0, &b.0));
    groups.into_iter().map(|(_, g)| g).chain(trailing).collect()
}

pub fn team_key(row: &SessionRow) -> Option<String> {
    row.info.agent.as_ref().map(|agent| format!("{}:{}", row.host_id, agent.id))
}

fn lead_key_of(row: &SessionRow, relay_hosts: &Entries<String>) -> Option<String> {
    let agent = row.info.agent.as_ref()?;
    let lead = agent.lead.as_ref()?;
    let Some(gateway) = &agent.lead_gateway else {
        return Some(format!("{}:{lead}", row.host_id));
    };
    let host = relay_hosts.get(gateway)?;
    let skip = utf16_len(gateway) + 1;
    let local: String = String::from_utf16_lossy(&lead.encode_utf16().skip(skip).collect::<Vec<_>>());
    Some(format!("{host}:{local}"))
}

fn team_units(rows: &[SessionRow], all: &[SessionRow], relay_hosts: &Entries<String>) -> Vec<SessionRow> {
    let mut leads: Entries<&SessionRow> = Entries::new();
    for row in all {
        if let Some(key) = team_key(row).filter(|_| row.info.agent.as_ref().is_some_and(|a| a.lead.is_none())) {
            leads.set(key, row);
        }
    }
    let shown: HashSet<String> = rows.iter().map(row_key).collect();
    let mut members: Entries<Vec<SessionRow>> = Entries::new();
    let mut top: Vec<SessionRow> = Vec::new();
    for row in rows {
        match lead_key_of(row, relay_hosts).filter(|lead| leads.get(lead).is_some()) {
            Some(lead) => match members.0.iter_mut().find(|(k, _)| *k == lead) {
                Some((_, crew)) => crew.push(row.clone()),
                None => members.0.push((lead, vec![row.clone()])),
            },
            None => top.push(row.clone()),
        }
    }
    for lead in members.keys() {
        if let Some(lead_row) = leads.get(lead).filter(|r| !shown.contains(&row_key(r))) {
            top.push(SessionRow { context: Some(true), ..(*lead_row).clone() });
        }
    }
    top.into_iter()
        .map(|row| {
            let Some(crew) = team_key(&row).and_then(|key| members.get(&key)) else {
                return row;
            };
            let mut ordered = crew.clone();
            ordered.sort_by(by_team_order);
            let state = team_state(&std::iter::once(&row).chain(&ordered).cloned().collect::<Vec<_>>());
            SessionRow { members: Some(ordered), team_state: Some(state), ..row }
        })
        .collect()
}

fn by_team_order(a: &SessionRow, b: &SessionRow) -> Ordering {
    let order = |row: &SessionRow| row.info.agent.as_ref().and_then(|agent| agent.order).unwrap_or(9_007_199_254_740_991);
    order(a).cmp(&order(b)).then_with(|| sign(a.info.created_at - b.info.created_at))
}

pub fn team_state(rows: &[SessionRow]) -> SessionState {
    rows.iter().map(list_state).min_by_key(|state| state.rank()).unwrap_or(SessionState::Ended)
}

pub fn is_team_expanded(config: &ViewConfig, row: &SessionRow) -> bool {
    team_key(row).is_some_and(|key| config.expanded_teams.as_deref().unwrap_or_default().contains(&key))
}

fn toggled(held: Option<&Vec<String>>, key: &str) -> Vec<String> {
    let held = held.cloned().unwrap_or_default();
    if held.iter().any(|k| k == key) {
        held.into_iter().filter(|k| k != key).collect()
    } else {
        held.into_iter().chain(std::iter::once(key.to_owned())).collect()
    }
}

pub fn toggle_team_expanded(config: &ViewConfig, row: &SessionRow) -> ViewConfig {
    match team_key(row) {
        Some(key) => ViewConfig { expanded_teams: Some(toggled(config.expanded_teams.as_ref(), &key)), ..config.clone() },
        None => config.clone(),
    }
}

pub fn is_member_pinned(config: &ViewConfig, row: &SessionRow) -> bool {
    let key = row_key(row);
    config.pinned_members.as_deref().unwrap_or_default().contains(&key)
}

pub fn toggle_member_pinned(config: &ViewConfig, row: &SessionRow) -> ViewConfig {
    ViewConfig { pinned_members: Some(toggled(config.pinned_members.as_ref(), &row_key(row))), ..config.clone() }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TeamView {
    pub expanded: bool,
    pub shown: Vec<SessionRow>,
    pub tray: Vec<SessionRow>,
}

// Auto draws a member that needs a person (`attention_of`), is pinned or is selected; the rest sit in the lead's tray. An expanded
// team, or one under a search or facet filter, draws every member.
pub fn team_view(lead: &SessionRow, config: &ViewConfig, selected: Option<&str>) -> TeamView {
    let members = lead.members.clone().unwrap_or_default();
    let expanded = is_team_expanded(config, lead);
    if expanded || has_facet_filter(config) {
        return TeamView { expanded, shown: attention_first(members), tray: Vec::new() };
    }
    let (shown, tray) = members.into_iter().partition(|member| {
        let state = list_state(member);
        state == SessionState::Attention
            || state == SessionState::Working
            || selected == Some(row_key(member).as_str())
            || is_member_pinned(config, member)
    });
    TeamView { expanded, shown: attention_first(shown), tray }
}

fn attention_first(rows: Vec<SessionRow>) -> Vec<SessionRow> {
    let (mut first, rest): (Vec<_>, Vec<_>) = rows.into_iter().partition(|row| list_state(row) == SessionState::Attention);
    first.extend(rest);
    first
}

pub fn is_group_collapsed(config: &ViewConfig, group_key: &str) -> bool {
    config.collapsed_groups.as_deref().unwrap_or_default().iter().any(|k| k == group_key)
}

pub fn toggle_group_collapsed(config: &ViewConfig, group_key: &str) -> ViewConfig {
    ViewConfig { collapsed_groups: Some(toggled(config.collapsed_groups.as_ref(), group_key)), ..config.clone() }
}

// A group the stored order does not name lands after its nearest ranked predecessor; the Earlier fold stays last.
pub fn order_groups(groups: &[SessionGroup], config: &ViewConfig) -> Vec<SessionGroup> {
    let Some(stored) = config.group_order.as_ref().filter(|keys| !keys.is_empty()) else {
        return groups.to_vec();
    };
    let ranked: Vec<&SessionGroup> = groups.iter().filter(|g| g.earlier != Some(true)).collect();
    let mut out: Vec<&SessionGroup> = stored.iter().filter_map(|key| ranked.iter().copied().find(|g| &g.key == key)).collect();
    for (i, group) in ranked.iter().enumerate() {
        if out.iter().any(|placed| std::ptr::eq(*placed, *group)) {
            continue;
        }
        let at = (0..i).rev().find_map(|j| out.iter().position(|placed| std::ptr::eq(*placed, ranked[j]))).map_or(0, |placed| placed + 1);
        out.insert(at, group);
    }
    out.into_iter().cloned().chain(groups.iter().filter(|g| g.earlier == Some(true)).cloned()).collect()
}

// Puts `key` before `before` (or last) in the drawn order; keys of groups a filter hides keep their place at the end.
pub fn place_group(config: &ViewConfig, drawn: &[SessionGroup], key: &str, before: Option<&str>) -> ViewConfig {
    let keys: Vec<&str> = drawn.iter().filter(|g| g.earlier != Some(true)).map(|g| g.key.as_str()).collect();
    if !keys.contains(&key) {
        return config.clone();
    }
    let mut order: Vec<String> = keys.iter().filter(|k| **k != key).map(|k| (*k).to_owned()).collect();
    let at = before.and_then(|before| order.iter().position(|k| k == before)).unwrap_or(order.len());
    order.insert(at, key.to_owned());
    let hidden = config.group_order.iter().flatten().filter(|k| !keys.contains(&k.as_str())).cloned();
    order.extend(hidden);
    ViewConfig { group_order: Some(order), ..config.clone() }
}

pub fn reset_group_order(config: &ViewConfig) -> ViewConfig {
    ViewConfig { group_order: None, ..config.clone() }
}

pub fn expanded_steps_of(config: &ViewConfig, host_id: &str, session_id: &str) -> Vec<FoldableStepKind> {
    config.expanded_steps.as_ref().and_then(|held| held.get(&session_key(host_id, session_id)).cloned()).unwrap_or_default()
}

pub fn toggle_steps_expanded(config: &ViewConfig, host_id: &str, session_id: &str, kind: FoldableStepKind) -> ViewConfig {
    let key = session_key(host_id, session_id);
    let held = expanded_steps_of(config, host_id, session_id);
    let next: Vec<FoldableStepKind> =
        if held.contains(&kind) { held.into_iter().filter(|k| *k != kind).collect() } else { held.into_iter().chain([kind]).collect() };
    let mut expanded = config.expanded_steps.clone().unwrap_or_default();
    if next.is_empty() {
        expanded.0.retain(|(k, _)| *k != key);
    } else {
        expanded.set(key, next);
    }
    ViewConfig { expanded_steps: Some(expanded), ..config.clone() }
}

fn count_state(rows: &[&SessionRow], state: SessionState) -> u64 {
    rows.iter().filter(|row| list_state(row) == state).count() as u64
}

pub fn group_summary(rows: &[SessionRow]) -> GroupSummary {
    let all: Vec<&SessionRow> = rows.iter().flat_map(|row| std::iter::once(row).chain(row.members.iter().flatten())).collect();
    GroupSummary {
        sessions: all.len() as u64,
        working: count_state(&all, SessionState::Working),
        attention: count_state(&all, SessionState::Attention),
        unseen: all.iter().map(|row| row.unseen).sum(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupFoldSummary {
    pub text: String,
    pub attention: u64,
}

// A folded group heading's reading: "2 need you · 1 working · 3 unread", None when there is nothing to say.
pub fn group_fold_summary(rows: &[SessionRow]) -> Option<GroupFoldSummary> {
    let summary = group_summary(rows);
    let parts: Vec<String> = [
        (summary.attention > 0).then(|| format!("{} need{} you", summary.attention, if summary.attention == 1 { "s" } else { "" })),
        (summary.working > 0).then(|| format!("{} working", summary.working)),
        (summary.unseen > 0).then(|| format!("{} unread", summary.unseen)),
    ]
    .into_iter()
    .flatten()
    .collect();
    (!parts.is_empty()).then(|| GroupFoldSummary { text: parts.join(" \u{00B7} "), attention: summary.attention })
}

pub fn team_summary(lead: &SessionRow) -> TeamSummary {
    let members: Vec<&SessionRow> = lead.members.iter().flatten().collect();
    let attention = count_state(&members, SessionState::Attention);
    let working = count_state(&members, SessionState::Working);
    TeamSummary {
        members: members.len() as u64,
        attention,
        working,
        idle: members.len() as u64 - attention - working,
        unseen: members.iter().map(|row| row.unseen).sum(),
    }
}

// The lead's tray line: "2 need you · 3 working · 1 idle", None for a lead without members.
pub fn team_summary_text(lead: &SessionRow) -> Option<String> {
    let summary = team_summary(lead);
    let parts: Vec<String> = [
        (summary.attention > 0).then(|| format!("{} need{} you", summary.attention, if summary.attention == 1 { "s" } else { "" })),
        (summary.working > 0).then(|| format!("{} working", summary.working)),
        (summary.idle > 0).then(|| format!("{} idle", summary.idle)),
    ]
    .into_iter()
    .flatten()
    .collect();
    (!parts.is_empty()).then(|| parts.join(" \u{00B7} "))
}

// A lead's fleet strip row: a same-gateway member that needs a person now. `retry` is the generation Retry start names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FleetRow {
    pub key: String,
    pub id: String,
    pub name: String,
    pub reasons: Vec<AttentionReason>,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry: Option<FleetRetry>,
}

// The failed start Retry repeats: its generation, and `at` so the gateway refuses once a later attempt replaced it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FleetRetry {
    pub n: u32,
    pub at: i64,
}

// Recomputed from the rows the client holds on every render, never kept: a row leaves when its reason clears.
pub fn lead_fleet(lead: &SessionRow, rows: &[SessionRow]) -> Vec<FleetRow> {
    let Some(agent) = lead.info.agent.as_ref().filter(|agent| agent.lead.is_none()) else {
        return Vec::new();
    };
    let mut members: Vec<&SessionRow> = rows
        .iter()
        .filter(|row| {
            row.host_id == lead.host_id
                && row.info.agent.as_ref().is_some_and(|a| a.lead.as_deref() == Some(agent.id.as_str()) && a.lead_gateway.is_none())
        })
        .collect();
    members.sort_by(|a, b| by_team_order(a, b));
    members
        .into_iter()
        .filter_map(|row| {
            let reasons = attention_of(&row.info).reasons;
            let first = *reasons.first()?;
            let retry = row
                .info
                .failure
                .as_ref()
                .filter(|f| f.start == Some(true))
                .and_then(|f| Some(FleetRetry { n: f.conversation?, at: f.at as i64 }));
            Some(FleetRow {
                key: row_key(row),
                id: row.info.id.clone(),
                name: row.info.agent.as_ref().map(|a| a.name.clone()).unwrap_or_default(),
                text: attention_title(first, &row.info),
                reasons,
                retry,
            })
        })
        .collect()
}

pub fn subset_summary(config: &ViewConfig, scope: Option<&WorkspaceScope>, shown: u64, total: u64) -> Option<SubsetSummary> {
    if shown >= total {
        return None;
    }
    let mut causes = Vec::new();
    if let Some(scope) = scope.filter(|s| scope_active(config, Some(s))) {
        causes.push(scope.label.clone());
    }
    let facets = facet_filter_count(config);
    if facets > 0 {
        causes.push(format!("{facets} filter{}", if facets == 1 { "" } else { "s" }));
    }
    if !js_trim(&config.search).is_empty() {
        causes.push("search".to_owned());
    }
    Some(SubsetSummary { shown, total, causes })
}

pub fn has_facet_filter(config: &ViewConfig) -> bool {
    !js_trim(&config.search).is_empty() || facet_filter_count(config) > 0
}

pub fn facet_filter_count(config: &ViewConfig) -> u32 {
    [config.gateways.is_empty(), config.adapters.is_empty(), config.states.is_empty(), projects_filter(config).is_empty()]
        .iter()
        .filter(|empty| !**empty)
        .count() as u32
}

pub fn clear_filters(config: &ViewConfig) -> ViewConfig {
    ViewConfig {
        scoped: false,
        sort_by: config.sort_by,
        expanded_teams: config.expanded_teams.clone(),
        open_worktrees: config.open_worktrees.clone(),
        collapsed_groups: config.collapsed_groups.clone(),
        pinned_members: config.pinned_members.clone(),
        group_order: config.group_order.clone(),
        earlier_open: config.earlier_open,
        ..ViewConfig::default()
    }
}

// Top-level agents on the row's gateway that could take it as a member: leads first, then solo agents. The web's
// `teamLeads` (`SessionCardActions.tsx`), for the row menu's "Add to team". Only a solo agent moves; an unnamed
// session never joins a team.
pub fn team_leads<'a>(rows: &'a [SessionRow], row: &SessionRow) -> Vec<&'a SessionRow> {
    let Some(agent) = row.info.agent.as_ref() else { return Vec::new() };
    if agent.lead.is_some() || agent.leads == Some(true) {
        return Vec::new();
    }
    let open: Vec<&SessionRow> = rows
        .iter()
        .filter(|other| {
            other.info.agent.as_ref().is_some_and(|candidate| {
                other.host_id == row.host_id && other.info.id != row.info.id && candidate.lead.is_none() && agent.id != candidate.id
            })
        })
        .collect();
    let (mut leads, solo): (Vec<&SessionRow>, Vec<&SessionRow>) =
        open.into_iter().partition(|r| r.info.agent.as_ref().and_then(|a| a.leads) == Some(true));
    leads.extend(solo);
    leads
}

// A new agent's lead choices on one gateway: its top-level agents, leads first, then solo agents.
pub fn agent_leads<'a>(rows: &'a [SessionRow], host_id: &str) -> Vec<&'a SessionRow> {
    let open = rows.iter().filter(|r| r.host_id == host_id && r.info.agent.as_ref().is_some_and(|a| a.lead.is_none()));
    let (mut leads, solo): (Vec<&SessionRow>, Vec<&SessionRow>) =
        open.partition(|r| r.info.agent.as_ref().and_then(|a| a.leads) == Some(true));
    leads.extend(solo);
    leads
}

// The members whose lead is this row's agent, on its gateway.
pub fn team_members<'a>(row: &SessionRow, rows: &'a [SessionRow]) -> Vec<&'a SessionRow> {
    let Some(id) = row.info.agent.as_ref().map(|a| a.id.as_str()) else { return Vec::new() };
    rows.iter().filter(|r| r.host_id == row.host_id && r.info.agent.as_ref().and_then(|a| a.lead.as_deref()) == Some(id)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rest::{EngineCapabilities, ProfileEngine};

    fn agent_row(host: &str, id: &str, agent: serde_json::Value) -> SessionRow {
        let info: SessionInfo = serde_json::from_value(serde_json::json!({
            "id": id, "status": "idle", "cwd": "/w", "createdAt": 0, "lastSeq": 0, "pendingPermissionCount": 0,
            "agent": agent,
        }))
        .unwrap();
        SessionRow {
            host_id: host.into(),
            host_name: host.into(),
            local: false,
            adapter: "claude".into(),
            state: session_state(&info),
            info,
            unseen: 0,
            members: None,
            team_state: None,
            context: None,
        }
    }

    #[test]
    fn team_leads_offer_a_solo_agent_leads_on_the_same_gateway() {
        let rows = vec![
            agent_row("h", "solo", serde_json::json!({ "id": "a-solo", "name": "Solo" })),
            agent_row("h", "lead", serde_json::json!({ "id": "a-lead", "name": "Lead", "leads": true })),
            agent_row("h", "member", serde_json::json!({ "id": "a-m", "name": "M", "lead": "a-lead" })),
            agent_row("other", "far", serde_json::json!({ "id": "a-far", "name": "Far", "leads": true })),
        ];
        let plain = agent_row("h", "plain", serde_json::Value::Null);
        assert!(team_leads(&rows, &plain).is_empty());
        let ids: Vec<&str> = team_leads(&rows, &rows[0]).iter().map(|r| r.info.id.as_str()).collect();
        assert_eq!(ids, ["lead"]);
        assert!(team_leads(&rows, &rows[1]).is_empty());
        assert!(team_leads(&rows, &rows[2]).is_empty());
        let members: Vec<&str> = team_members(&rows[1], &rows).iter().map(|r| r.info.id.as_str()).collect();
        assert_eq!(members, ["member"]);
    }

    #[test]
    fn sleep_needs_the_capability_an_idle_session_and_an_awake_engine() {
        let info = |status: &str, sleeps: bool, asleep: bool| -> SessionInfo {
            let capabilities = EngineCapabilities { engine_sleep: Some(sleeps), ..ProfileEngine::Claude.capabilities() };
            serde_json::from_value(serde_json::json!({
                "id": "s", "status": status, "cwd": "/w", "createdAt": 0, "lastSeq": 0, "pendingPermissionCount": 0,
                "capabilities": capabilities, "engineAsleep": asleep, "sdkSessionId": "sdk",
            }))
            .unwrap()
        };
        assert!(can_sleep(&info("idle", true, false)));
        assert!(!can_sleep(&info("running", true, false)));
        assert!(!can_sleep(&info("idle", false, false)));
        assert!(!can_sleep(&info("idle", true, true)));
        assert!(!can_sleep(&SessionInfo { sdk_session_id: None, ..info("idle", true, false) }));
    }

    #[test]
    fn a_badge_is_drawn_for_everything_but_an_idle_awake_session() {
        let info = |status: &str, asleep: bool| -> SessionInfo {
            serde_json::from_value(serde_json::json!({
                "id": "s", "status": status, "cwd": "/w", "createdAt": 0, "lastSeq": 0, "pendingPermissionCount": 0,
                "engineAsleep": asleep,
            }))
            .unwrap()
        };
        assert_eq!(status_badge(SessionState::Idle, &info("idle", false)), None);
        assert_eq!(status_badge(SessionState::Idle, &info("idle", true)), Some(StatusBadge::Asleep));
        assert_eq!(status_badge(SessionState::Working, &info("idle", true)), Some(StatusBadge::Working));
        assert_eq!(status_badge(SessionState::Attention, &info("awaiting_approval", false)), Some(StatusBadge::Attention));
        assert_eq!(status_badge(SessionState::Ended, &info("failed", false)), Some(StatusBadge::Failed));
        assert_eq!(status_badge(SessionState::Ended, &info("closed", false)), Some(StatusBadge::Closed));
        assert_eq!(status_badge(SessionState::Ended, &info("parked", false)), Some(StatusBadge::Parked));
    }
}
