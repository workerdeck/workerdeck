// The sessions list for a native app: every gateway's REST rollup, the read watermarks and the view config go in,
// display-ready groups come out. The rules are `wd_native::vm::session_list`; nothing here decides visibility.
use crate::face::{FaceSpec, face_spec};
use std::sync::Mutex;
use wd_native::planner::fmt_cost;
use wd_native::rest::{ProfileEngine, ProjectEntry, ProjectIcon, SessionInfo};
use wd_native::vm::conversations::{clear_context_offered, new_conversation_gate};
use wd_native::vm::create_form::{AgentSeed as FormSeed, SeedLead};
use wd_native::vm::engine_mark::{EngineMark, engine_mark};
use wd_native::vm::list_drag::{self as drag, DragRow, DragRowKind, DragTarget, Joinable, Slot, Stop, StopContext, team_lane};
use wd_native::vm::mesh::{MeshHost, MeshReport, mesh_list_rows};
use wd_native::vm::session_list::{
    self as vm, FoldableStepKind, GroupOptions, HostProject, SessionGroup, SessionRow, SessionState, SortBy, ViewConfig, filter_projects,
    filter_rows, group_rows, host_project_ref, normalize_view_config, project_key, split_archived, split_archived_projects,
};
use wd_native::vm::steps;
use wd_native::vm::watermarks::{Seen, Watermarks, unseen_count};

#[derive(Debug, uniffi::Error)]
pub enum ListError {
    NotASessionList,
}

impl std::fmt::Display for ListError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the gateway did not answer with a session list")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum RowState {
    Attention,
    Working,
    Idle,
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum StatusBadge {
    Attention,
    Working,
    Failed,
    Closed,
    Asleep,
}

impl From<vm::StatusBadge> for StatusBadge {
    fn from(badge: vm::StatusBadge) -> Self {
        match badge {
            vm::StatusBadge::Attention => StatusBadge::Attention,
            vm::StatusBadge::Working => StatusBadge::Working,
            vm::StatusBadge::Failed => StatusBadge::Failed,
            vm::StatusBadge::Closed => StatusBadge::Closed,
            vm::StatusBadge::Asleep => StatusBadge::Asleep,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum StepKind {
    Agent,
    Task,
    Shell,
}

// The chip a step folds into: a spawned background job is `Bash`, a checklist item `Task`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum StepFold {
    Agent,
    Task,
    Bash,
    Shell,
}

impl From<FoldableStepKind> for StepFold {
    fn from(kind: FoldableStepKind) -> Self {
        match kind {
            FoldableStepKind::Agent => StepFold::Agent,
            FoldableStepKind::Task => StepFold::Task,
            FoldableStepKind::Bash => StepFold::Bash,
            FoldableStepKind::Shell => StepFold::Shell,
        }
    }
}

impl From<StepFold> for FoldableStepKind {
    fn from(fold: StepFold) -> Self {
        match fold {
            StepFold::Agent => FoldableStepKind::Agent,
            StepFold::Task => FoldableStepKind::Task,
            StepFold::Bash => FoldableStepKind::Bash,
            StepFold::Shell => FoldableStepKind::Shell,
        }
    }
}

// One chip on a card's second line: tapping it unfolds that kind's steps under the card.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ListChip {
    pub kind: StepFold,
    pub count: u32,
    pub label: String,
    pub open: bool,
    pub failed: bool,
    pub running: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum StepState {
    Done,
    Running,
    Failed,
    Pending,
}

// A line under a card: an agent opens its takeover, a task its call's row (a checklist item just the session), a
// shell its screen. `killable` offers stop (a task, by `tool_use_id`) or kill (a shell, by `key`).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ListStep {
    pub key: String,
    pub kind: StepKind,
    pub fold: StepFold,
    pub label: String,
    pub state: StepState,
    pub detail: Option<String>,
    pub title: String,
    pub killable: bool,
    pub tool_use_id: Option<String>,
}

impl From<steps::Step> for ListStep {
    fn from(step: steps::Step) -> Self {
        Self {
            key: step.key,
            kind: match step.kind {
                steps::StepKind::Agent => StepKind::Agent,
                steps::StepKind::Task => StepKind::Task,
                steps::StepKind::Shell => StepKind::Shell,
            },
            fold: step.fold.into(),
            label: step.label,
            state: match step.state {
                steps::StepState::Done => StepState::Done,
                steps::StepState::Running => StepState::Running,
                steps::StepState::Failed => StepState::Failed,
                steps::StepState::Pending => StepState::Pending,
            },
            detail: step.detail,
            title: step.title,
            killable: step.killable,
            tool_use_id: step.tool_use_id,
        }
    }
}

impl From<SessionState> for RowState {
    fn from(state: SessionState) -> Self {
        match state {
            SessionState::Attention => RowState::Attention,
            SessionState::Working => RowState::Working,
            SessionState::Idle => RowState::Idle,
            SessionState::Ended => RowState::Ended,
        }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ModelBadge {
    pub letter: String,
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ListRow {
    pub key: String,
    pub host_id: String,
    pub session_id: String,
    pub depth: u8,
    pub title: String,
    pub project: String,
    pub host_name: String,
    pub show_gateway: bool,
    pub engine: String,
    pub mark: Option<Mark>,
    pub mark_tinted: bool,
    pub name_tinted: bool,
    pub state: RowState,
    pub state_label: String,
    pub badge: Option<StatusBadge>,
    pub team_state: Option<RowState>,
    pub context: bool,
    pub unseen: u32,
    pub fresh: bool,
    pub status: Option<String>,
    pub model: Option<String>,
    pub model_label: Option<String>,
    // The model after an agent's name: vendor mark (`mark`, tinted as `mark_tinted`), letter, superscript version.
    pub model_badge: Option<ModelBadge>,
    // An agent card's second line (a Member's status): the label, else the goal, the task in progress, the title, the state.
    pub card_status: String,
    // An agent's own status label or goal draws a step brighter; the fallbacks sit one shade dimmer.
    pub card_status_is_label: bool,
    pub live_detail: String,
    pub question_count: u32,
    pub detail_tone: String,
    pub worktree: Option<String>,
    pub temporary: bool,
    pub remote_gateway: Option<String>,
    pub remote_status: Option<String>,
    pub lead_gateway: Option<String>,
    pub actionable: bool,
    pub agent: Option<String>,
    pub agent_id: Option<String>,
    pub face: Option<FaceSpec>,
    pub asleep: bool,
    pub can_sleep: bool,
    pub viewers: Vec<crate::PresencePerson>,
    pub viewers_more: u32,
    pub members: u32,
    pub team_expanded: bool,
    pub tray: Vec<TrayMember>,
    pub tray_overflow: u32,
    // The expanded kinds' steps, drawn under the card; `chips` covers every step.
    pub steps: Vec<ListStep>,
    pub chips: Vec<ListChip>,
    // The card's tint: it needs a person itself; a lead never tints for its team, whose Member that does is listed.
    pub needs_you: bool,
    // The row a phone counts as selected (the one opened last): its team draws the shared card.
    pub selected: bool,
    // One chip per reason the session needs a person, in `attention_of` order.
    pub reasons: Vec<ReasonChip>,
    // A lead's Members that need a person, and its tray line ("2 need you · 3 working · 1 idle").
    pub team_attention: u32,
    pub team_summary: Option<String>,
    pub last_activity_at: f64,
    pub context_percent: Option<f64>,
    pub context_marker: Option<f64>,
    pub context_strong: bool,
    pub context_fill: Option<String>,
    pub lead: bool,
    pub member: bool,
    // A Member the operator pinned: drawn while its team is in Auto.
    pub pinned: bool,
    pub team: Option<String>,
    // An agent's second line: its team when it is a Member, and which conversation it is on.
    pub agent_detail: Option<String>,
    pub profile: Option<String>,
    pub cost_text: Option<String>,
    pub cwd: String,
    pub cwd_name: String,
    pub project_subpath: Option<String>,
    pub project_icon_hash: Option<String>,
    pub project_glyph: Option<String>,
    // The status label's text without its emoji: what an edit starts from.
    pub status_text: Option<String>,
    pub session_status: String,
    pub pending_permissions: u32,
    pub running_agents: u32,
    // The session's current conversation: the token its card's actions carry.
    pub conversation: i64,
    // New conversation is offered to every live session; `new_conversation_blocked` says why it waits.
    pub can_new_conversation: bool,
    pub new_conversation_blocked: Option<String>,
}

// "Approval", "Failed" or "Blocked"; `danger` draws a failure in the error colour, the rest in the warning one.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ReasonChip {
    pub label: String,
    pub title: String,
    pub danger: bool,
}

// A Member the lead's tray holds in Auto: a picture to tap, which opens that Member.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TrayMember {
    pub remote: bool,
    pub key: String,
    pub host_id: String,
    pub session_id: String,
    pub title: String,
    pub asleep: bool,
    pub face: Option<FaceSpec>,
}

// A row of a lead's fleet strip: a Member that needs a person now. `text` reads the first reason; `retry` is the
// generation Retry start names, set only for a conversation that never started.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FleetMember {
    pub key: String,
    pub host_id: String,
    pub session_id: String,
    pub name: String,
    pub face: Option<FaceSpec>,
    pub reasons: Vec<ReasonChip>,
    pub text: String,
    pub retry: Option<FleetRetry>,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FleetRetry {
    pub n: u32,
    pub at: i64,
}

// The tray draws this many pictures; past it, one slot gives way to a `+n` count.
const TRAY_MAX: usize = 4;

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ListGroup {
    pub key: String,
    // What the heading says: the project's name, else the group label.
    pub label: Option<String>,
    // A project group's gateway, drawn as a badge when the list spans gateways.
    pub gateway: Option<String>,
    pub host_id: Option<String>,
    pub cwd: Option<String>,
    pub earlier: bool,
    // An empty heading whose folder is gone: it can only be removed.
    pub missing: bool,
    pub project_icon_hash: Option<String>,
    pub project_glyph: Option<String>,
    // A folded heading's reading ("2 need you · 1 working"); `fold_attention` draws it in the warning colour.
    pub fold_summary: Option<String>,
    pub fold_attention: bool,
    // The heading can be dragged onto another to reorder the list.
    pub reorderable: bool,
    // The operator archived the project: it is listed apart, and can be restored.
    pub archived: bool,
    pub collapsed: bool,
    pub sessions: u32,
    pub working: u32,
    pub attention: u32,
    pub unseen: u32,
    pub rows: Vec<ListRow>,
    // A folded heading's units that still need a person, drawn under it as cards; empty while unfolded.
    pub folded: Vec<ListRow>,
}

// A drawn card's layout frame, by `ListRow.key`; the dragged card's is its gap's, wherever that shows.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct DragFrame {
    pub key: String,
    pub top: f64,
    pub height: f64,
}

// Where the dragged card lands: before `before` in `lane` (a group key, or `team:<lead key>`), into `join`'s team
// when that is not its own. `gap`: the list shows it there, before the drawn card `gap_before` or at the end of
// project `gap_group`'s cards, as a member (`gap_member`) or not; without one the card keeps the place it rests in.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ListDragTarget {
    pub lane: String,
    pub before: Option<String>,
    pub join: Option<String>,
    pub leave: bool,
    pub refusal: Option<String>,
    pub gap: bool,
    pub gap_before: Option<String>,
    pub gap_group: String,
    pub gap_member: bool,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct SiblingMove {
    pub host_id: String,
    pub agent_id: String,
    pub order: f64,
}

// What a drop asks the gateway for. `Team` joins or reorders: the mover's lead (as the mover's gateway names it) and
// order, then each renumbered sibling on its own gateway. A sibling a paired gateway holds counts but is not listed.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum ListDrop {
    Nothing,
    Team { lead_session_id: String, lead_agent_id: String, order: f64, siblings: Vec<SiblingMove> },
    Leave,
}

struct Drag {
    key: String,
    origin: Option<Slot>,
    target: Option<DragTarget>,
    member_of: Option<String>,
}

fn to_target(stop: &Stop) -> ListDragTarget {
    let target = &stop.target;
    let place = stop.place.clone().unwrap_or_default();
    ListDragTarget {
        gap: stop.place.is_some(),
        gap_before: place.before,
        gap_group: place.group,
        gap_member: place.member,
        lane: target.slot.lane.clone(),
        before: target.slot.before.clone(),
        join: target.join.clone(),
        leave: target.leave == Some(true),
        refusal: target.refusal.as_ref().map(|r| {
            let mut chars = r.message.chars();
            chars.next().map_or_else(String::new, |first| first.to_uppercase().chain(chars).collect())
        }),
    }
}

// The members a team draws first, whatever their stored order (`vm::team_view`).
fn needs_a_person(row: &SessionRow) -> bool {
    vm::list_state(row) == SessionState::Attention
}

fn verdict(dragged: &SessionRow, lead: &SessionRow) -> Joinable {
    drag::team_drop_refusal(dragged, lead).map_or(Joinable::Yes(true), Joinable::No)
}

#[derive(Clone)]
struct Host {
    mesh: Option<MeshReport>,
    id: String,
    name: String,
    local: bool,
    sessions: Vec<SessionInfo>,
    projects: Vec<ProjectEntry>,
}

// The "you are seeing a subset" line: shown of total, and every cause.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Subset {
    pub shown: u32,
    pub total: u32,
    pub causes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ProjectChoice {
    pub key: String,
    pub label: String,
}

// A session another row could join as a member, for the row menu's "Add to team".
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TeamLead {
    pub session_id: String,
    pub agent_id: String,
    pub name: String,
}

// Where this phone had read a session to, and when: the catch-up seam's whole input.
#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct ReadMark {
    pub item_count: u32,
    pub conversation: Option<u32>,
    pub seen_at: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum ListSortBy {
    Recent,
    Name,
    State,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum ListFacet {
    Gateway,
    Adapter,
    Project,
}

// The filter menu's whole reading. `engaged` fills its funnel: a facet filters.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ListFilter {
    pub search: String,
    pub states: Vec<RowState>,
    pub gateways: Vec<String>,
    pub adapters: Vec<String>,
    pub projects: Vec<String>,
    pub sort_by: ListSortBy,
    pub engaged: bool,
}

// What the create form starts a new agent from on one gateway: the leads it could join and which one is chosen.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NewAgentSeed {
    pub leads: Vec<TeamLead>,
    pub lead: Option<String>,
}

fn sort_by_of(value: SortBy) -> ListSortBy {
    match value {
        SortBy::Recent => ListSortBy::Recent,
        SortBy::Name => ListSortBy::Name,
        SortBy::State => ListSortBy::State,
    }
}

fn session_state_of(state: RowState) -> SessionState {
    match state {
        RowState::Attention => SessionState::Attention,
        RowState::Working => SessionState::Working,
        RowState::Idle => SessionState::Idle,
        RowState::Ended => SessionState::Ended,
    }
}

fn toggle<T: PartialEq>(values: &mut Vec<T>, value: T) {
    match values.iter().position(|v| *v == value) {
        Some(at) => {
            values.remove(at);
        }
        None => values.push(value),
    }
}

#[derive(serde::Deserialize)]
struct MetaResponse {}

struct State {
    hosts: Vec<Host>,
    config: ViewConfig,
    marks: Watermarks,
    selected: Option<String>,
    drag: Option<Drag>,
    metas: Vec<String>,
    lifted: Lifted,
    polled: Option<Polled>,
    drawn_at: f64,
}

// What is off the list under a finger: a card (until its drop's asks are out, `drop_sent`) or a project heading.
// While either is, the list draws the hosts it had, as of the time it last drew, and polls land in `State.polled`.
#[derive(Default)]
struct Lifted {
    card: bool,
    group: bool,
}

struct Polled {
    hosts: Vec<Host>,
    metas: Vec<String>,
    // Hosts removed meanwhile: their read marks go when the list does, since the cards still drawn read them.
    forgotten: Vec<String>,
}

impl State {
    fn held(&self) -> bool {
        self.lifted.card || self.lifted.group
    }

    // Where a poll's answer goes: the list, or the copy a held list does not draw (the latest answer wins there too).
    fn incoming(&mut self) -> (&mut Vec<Host>, &mut Vec<String>) {
        if !self.held() {
            return (&mut self.hosts, &mut self.metas);
        }
        let polled =
            self.polled.get_or_insert_with(|| Polled { hosts: self.hosts.clone(), metas: self.metas.clone(), forgotten: Vec::new() });
        (&mut polled.hosts, &mut polled.metas)
    }

    // Once nothing is lifted the list takes what the polls brought meanwhile, in one step.
    fn settle(&mut self) {
        if !self.held()
            && let Some(polled) = self.polled.take()
        {
            self.hosts = polled.hosts;
            self.metas = polled.metas;
            for host in &polled.forgotten {
                self.marks.forget_host(host);
            }
        }
    }

    // Trades the drawn hosts for the polled ones and back, for a reading of the list as the gateways have it.
    fn swap_polled(&mut self) {
        if let Some(polled) = self.polled.as_mut() {
            std::mem::swap(&mut self.hosts, &mut polled.hosts);
        }
    }

    fn drawing_at(&mut self, now_ms: f64) -> f64 {
        if !self.held() {
            self.drawn_at = now_ms;
        }
        self.drawn_at
    }

    fn rows(&self) -> Vec<SessionRow> {
        let mut out = Vec::new();
        for host in &self.hosts {
            for info in &host.sessions {
                let mark = self.marks.get(&host.id, &info.id);
                out.push(SessionRow {
                    host_id: host.id.clone(),
                    host_name: host.name.clone(),
                    local: host.local,
                    adapter: info.engine.map_or_else(|| "claude".to_owned(), engine_name),
                    state: vm::session_state(info),
                    info: info.clone(),
                    unseen: unseen_count(mark, info.prose_count.map(|n| n as f64), info.prose_base.map(|n| n as f64)) as u64,
                    gateway_id: None,
                    remote: None,
                    lead_gateway: None,
                    members: None,
                    team_state: None,
                    context: None,
                });
            }
        }
        out
    }

    fn list_rows(&self) -> Vec<SessionRow> {
        let hosts: Vec<_> =
            self.hosts.iter().map(|h| MeshHost { host_id: h.id.clone(), host_name: h.name.clone(), local: h.local }).collect();
        let mesh = self.hosts.iter().filter_map(|h| Some((h.id.as_str(), h.mesh.as_ref()?))).collect();
        mesh_list_rows(self.rows(), &hosts, &mesh)
    }

    fn host_projects(&self) -> Vec<HostProject> {
        self.hosts
            .iter()
            .flat_map(|host| {
                host.projects.iter().map(|entry| HostProject {
                    host_id: host.id.clone(),
                    host_name: host.name.clone(),
                    local: host.local,
                    entry: entry.clone(),
                })
            })
            .collect()
    }

    // The list as drawn, archived projects left out: what the drag and the order read.
    fn drawn(&self, rows: &[SessionRow]) -> Vec<SessionGroup> {
        self.drawn_part(rows, false)
    }

    // The projects the operator archived (`SessionInfo.project_archived`, `ProjectEntry.archived`), grouped alone.
    fn drawn_part(&self, rows: &[SessionRow], archived: bool) -> Vec<SessionGroup> {
        let (active, put_aside) = split_archived(rows);
        let rows = if archived { put_aside } else { active };
        let (active, put_aside) = split_archived_projects(&self.host_projects());
        let projects = if archived { put_aside } else { active };
        let filtered = filter_rows(&rows, &self.config);
        let options = GroupOptions {
            gateway_count: Some(self.hosts.len()),
            all: Some(rows.clone()),
            projects: Some(filter_projects(&projects, &self.config)),
        };
        let groups = group_rows(&filtered, &self.config, &options);
        if archived { vm::sort_groups_by_name(&groups) } else { vm::order_groups(&groups, &self.config) }
    }

    fn row(&self, host_id: &str, session_id: &str) -> Option<SessionRow> {
        self.rows().into_iter().find(|r| r.host_id == host_id && r.info.id == session_id)
    }

    fn find(&self, host_id: &str, session_id: &str) -> Option<&SessionInfo> {
        self.hosts.iter().find(|h| h.id == host_id)?.sessions.iter().find(|s| s.id == session_id)
    }
}

pub(crate) fn engine_name(engine: ProfileEngine) -> String {
    serde_json::to_value(engine).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Mark {
    Claude,
    Codex,
}

impl From<EngineMark> for Mark {
    fn from(mark: EngineMark) -> Self {
        match mark {
            EngineMark::Claude => Mark::Claude,
            EngineMark::Codex => Mark::Codex,
        }
    }
}

fn tray_member(row: &SessionRow) -> TrayMember {
    let info = &row.info;
    TrayMember {
        remote: row.remote.is_some(),
        key: vm::session_key(&row.host_id, &info.id),
        host_id: row.host_id.clone(),
        session_id: info.id.clone(),
        title: vm::display_name(info),
        asleep: info.engine_asleep == Some(true),
        face: face_spec(row),
    }
}

struct CardSteps {
    shown: Vec<ListStep>,
    chips: Vec<ListChip>,
}

fn steps_of(row: &SessionRow, config: &ViewConfig, now_ms: f64) -> CardSteps {
    let all = steps::session_steps(&row.info, now_ms);
    let expanded = vm::expanded_steps_of(config, &row.host_id, &row.info.id);
    let folds: Vec<steps::FoldStep> = all.iter().map(Into::into).collect();
    let chips = steps::step_chips(&folds, &expanded, None)
        .into_iter()
        .map(|chip| ListChip {
            kind: chip.kind.into(),
            count: chip.count,
            label: chip.label,
            open: chip.open,
            failed: chip.failed,
            running: chip.running,
        })
        .collect();
    let shown = all.into_iter().filter(|step| expanded.contains(&step.fold)).map(Into::into).collect();
    CardSteps { shown, chips }
}

struct RowLook<'a> {
    show_gateway: bool,
    selected: Option<&'a str>,
    config: &'a ViewConfig,
}

fn list_row(row: &SessionRow, depth: u8, look: &RowLook, team: Option<&vm::TeamView>, card: CardSteps) -> ListRow {
    let show_gateway = look.show_gateway;
    let info = &row.info;
    let mark = engine_mark(&row.adapter);
    let status = info.status_label.as_ref().map(|label| match &label.emoji {
        Some(emoji) => format!("{emoji} {}", label.text),
        None => label.text.clone(),
    });
    let state = row.state;
    let asleep = info.engine_asleep == Some(true);
    let model_label = info.model_name.clone().or_else(|| wd_native::vm::model_name::friendly_model(info.model.as_deref()));
    let card_status = vm::card_status(info, state);
    use wd_native::vm::agent_status::{AgentState, live_card_status};
    let live = live_card_status(info);
    let detail_tone = match live.as_ref().map(|l| l.state) {
        Some(AgentState::Attention) => "attention",
        Some(AgentState::Working) => "working",
        Some(AgentState::Idle) => "label",
        None => "quiet",
    };
    let (worktree, temporary) = vm::card_chips(info);
    let viewers = info
        .agent
        .as_ref()
        .map(|_| wd_native::vm::presence::card_viewers(info, wd_native::vm::presence::CARD_FACES))
        .unwrap_or(wd_native::vm::presence::CardViewers { faces: Vec::new(), more: 0 });
    let gauge = wd_native::vm::face::context_gauge(info.context_usage.as_ref());
    let tray = team.map_or(&[][..], |t| &t.tray[..]);
    let drawn = if tray.len() > TRAY_MAX { TRAY_MAX - 1 } else { tray.len() };
    ListRow {
        key: vm::session_key(&row.host_id, &info.id),
        host_id: row.host_id.clone(),
        session_id: info.id.clone(),
        depth,
        title: vm::display_name(info),
        project: vm::project_label(info),
        host_name: row.host_name.clone(),
        show_gateway,
        engine: row.adapter.clone(),
        mark: mark.map(Into::into),
        mark_tinted: mark.is_some(),
        name_tinted: mark.is_some_and(EngineMark::tints_name),
        state: state.into(),
        state_label: state.label().to_owned(),
        badge: vm::status_badge(state, info).map(Into::into),
        team_state: row.team_state.map(Into::into),
        context: row.context == Some(true),
        unseen: row.unseen as u32,
        fresh: info.fresh == Some(true),
        status,
        model: info.model.clone(),
        model_badge: model_label
            .as_deref()
            .and_then(wd_native::vm::model_menu::model_badge)
            .map(|badge| ModelBadge { letter: badge.letter, version: badge.version }),
        model_label,
        card_status_is_label: matches!(card_status.source, vm::CardStatusSource::Label | vm::CardStatusSource::Goal),
        card_status: card_status.text,
        live_detail: live.map(|l| l.text).unwrap_or_default(),
        question_count: info.pending_question_count.unwrap_or_default().saturating_add(info.open_questions.unwrap_or_default()),
        detail_tone: detail_tone.into(),
        worktree,
        temporary,
        actionable: row.remote.is_none(),
        remote_gateway: row.remote.as_ref().map(|r| r.gateway.clone()),
        remote_status: row
            .remote
            .as_ref()
            .filter(|r| !r.online)
            .map(|r| if r.unpaired == Some(true) { "Unavailable".into() } else { "Offline".into() }),
        lead_gateway: if depth == 0 { row.lead_gateway.clone() } else { None },
        agent: info.agent.as_ref().map(|a| a.name.clone()),
        agent_id: info.agent.as_ref().map(|a| a.id.clone()),
        face: face_spec(row),
        asleep,
        can_sleep: vm::can_sleep(info),
        viewers: viewers.faces.iter().map(Into::into).collect(),
        viewers_more: viewers.more as u32,
        members: row.members.as_ref().map_or(0, |m| m.len() as u32),
        team_expanded: team.is_some_and(|t| t.expanded),
        tray: tray[..drawn].iter().map(tray_member).collect(),
        tray_overflow: (tray.len() - drawn) as u32,
        steps: card.shown,
        chips: card.chips,
        needs_you: vm::list_state(row) == SessionState::Attention,
        selected: look.selected == Some(vm::session_key(&row.host_id, &info.id).as_str()),
        reasons: vm::attention_of(info)
            .reasons
            .into_iter()
            .map(|reason| ReasonChip {
                label: vm::attention_label(reason).to_owned(),
                title: vm::attention_title(reason, info),
                danger: reason == vm::AttentionReason::Failed,
            })
            .collect(),
        team_attention: if row.members.is_some() { vm::team_summary(row).attention as u32 } else { 0 },
        team_summary: if row.members.is_some() { vm::team_summary_text(row) } else { None },
        last_activity_at: info.last_activity_at.unwrap_or(info.created_at),
        context_percent: gauge.percent,
        context_marker: gauge.marker,
        context_strong: gauge.percent.is_some_and(|p| p / 100.0 >= wd_native::vm::face::CONTEXT_VISIBLE),
        context_fill: gauge.fill.map(str::to_owned),
        lead: info.agent.as_ref().is_some_and(|a| a.leads == Some(true)),
        member: info.agent.as_ref().is_some_and(|a| a.lead.is_some()),
        pinned: vm::is_member_pinned(look.config, row),
        team: info.agent.as_ref().and_then(|a| a.team.clone()),
        agent_detail: info.agent.as_ref().map(|a| {
            let team = a.lead.as_ref().and(a.team.as_ref()).map(|t| format!("{t} team"));
            let conversation = format!("conversation {}", a.conversation.map(i64::from).or(info.conversation).unwrap_or(1));
            team.into_iter().chain([conversation]).collect::<Vec<_>>().join(" \u{00B7} ")
        }),
        profile: info.profile.clone(),
        cost_text: info.cost_usd.or(info.total_cost_usd).filter(|usd| *usd > 0.0).map(|usd| fmt_cost(Some(usd))),
        cwd: info.cwd.clone(),
        cwd_name: info.cwd.rsplit('/').find(|part| !part.is_empty()).unwrap_or(&info.cwd).to_owned(),
        project_subpath: vm::project_subpath(info),
        project_icon_hash: info.project.as_ref().and_then(|p| match &p.icon {
            Some(ProjectIcon::Image { hash, .. }) => Some(hash.clone()),
            _ => None,
        }),
        project_glyph: info.project.as_ref().and_then(|p| match &p.icon {
            Some(ProjectIcon::Glyph { name }) => Some(name.clone()),
            _ => None,
        }),
        status_text: info.status_label.as_ref().map(|label| label.text.clone()),
        session_status: serde_json::to_value(info.status).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default(),
        pending_permissions: info.pending_permission_count,
        running_agents: vm::running_subagents(info).len() as u32,
        conversation: info.conversation.unwrap_or(1),
        can_new_conversation: clear_context_offered(info),
        new_conversation_blocked: new_conversation_gate(Some(info)).reason,
    }
}

#[derive(serde::Deserialize)]
struct SessionAnswer {
    session: SessionInfo,
}

#[derive(serde::Deserialize)]
struct SessionsResponse {
    sessions: Vec<serde_json::Value>,
    #[serde(default)]
    projects: Vec<serde_json::Value>,
}

// A peer agent a session's speaker lane can name: `session:<id>` keys its face.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CastPeer {
    pub session_id: String,
    pub name: String,
    pub hue: u16,
    pub face: Option<FaceSpec>,
}

// What the closed Archived section still says: how many projects it holds (Earlier is no project), the fold
// reading of every archived agent, and the ones that need a person, drawn under it as a folded heading's are.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ArchivedSection {
    pub projects: u32,
    pub attention: u32,
    pub fold_summary: Option<String>,
    pub waiting: Vec<ListRow>,
}

// Prefixes an archived heading's key (`ListGroup.key`); `toggle_group` takes it as it comes.
const ARCHIVED_KEY: &str = "archived:";

impl State {
    fn waiting_rows(&self, rows: &[SessionRow], look: &RowLook<'_>, now_ms: f64) -> Vec<ListRow> {
        vm::folded_rows(rows)
            .iter()
            .map(|row| {
                let team = row.members.as_ref().map(|_| vm::team_view(row, &self.config, self.selected.as_deref()));
                list_row(row, 0, look, team.as_ref(), steps_of(row, &self.config, now_ms))
            })
            .collect()
    }

    fn archived_section(&self, now_ms: f64) -> ArchivedSection {
        let rows = self.list_rows();
        let drawn = self.drawn_part(&rows, true);
        let all: Vec<SessionRow> = drawn.iter().flat_map(|g| g.rows.iter().cloned()).collect();
        let fold = vm::group_fold_summary(&all);
        let look = RowLook { show_gateway: false, selected: self.selected.as_deref(), config: &self.config };
        ArchivedSection {
            projects: drawn.iter().filter(|g| g.earlier != Some(true)).count() as u32,
            attention: vm::group_summary(&all).attention as u32,
            fold_summary: fold.map(|f| f.text),
            waiting: self.waiting_rows(&all, &look, now_ms),
        }
    }

    fn list_groups(&self, archived: bool, now_ms: f64) -> Vec<ListGroup> {
        let rows = self.list_rows();
        let drawn = self.drawn_part(&rows, archived);
        let config = self.config.clone();
        let selected = self.selected.clone();
        let multi_gateway = self.hosts.len() > 1;
        let projects = self.host_projects();
        drawn
            .into_iter()
            .map(|group| {
                let summary = vm::group_summary(&group.rows);
                let earlier = group.earlier == Some(true);
                // Archived headings fold under keys of their own, so a project or Earlier drawn in both parts never
                // shares a fold (or a cell) with its other half; an archived Earlier folds as a project does.
                let key = if archived { format!("{ARCHIVED_KEY}{}", group.key) } else { group.key.clone() };
                let plain_earlier = earlier && !archived;
                // Archived headings start folded, so a held key means opened there.
                let collapsed =
                    if plain_earlier { config.earlier_open != Some(true) } else { vm::is_group_collapsed(&config, &key) != archived };
                let fold = if collapsed && !plain_earlier { vm::group_fold_summary(&group.rows) } else { None };
                let look = RowLook { show_gateway: earlier && multi_gateway, selected: selected.as_deref(), config: &config };
                let mut out = Vec::new();
                for row in &group.rows {
                    if row.members.is_none() {
                        out.push(list_row(row, 0, &look, None, steps_of(row, &config, now_ms)));
                        continue;
                    }
                    let team = vm::team_view(row, &config, selected.as_deref());
                    out.push(list_row(row, 0, &look, Some(&team), steps_of(row, &config, now_ms)));
                    out.extend(team.shown.iter().map(|m| list_row(m, 1, &look, None, steps_of(m, &config, now_ms))));
                }
                let folded = if collapsed && !plain_earlier { self.waiting_rows(&group.rows, &look, now_ms) } else { Vec::new() };
                let entry =
                    if group.rows.is_empty() { projects.iter().find(|p| project_key(&host_project_ref(p)) == group.key) } else { None };
                let icon = match group.rows.first() {
                    Some(row) => row.info.project.as_ref().and_then(|p| p.icon.clone()),
                    None => entry.and_then(|p| p.entry.icon.clone()),
                };
                let shortcode = group
                    .rows
                    .first()
                    .and_then(|r| r.info.project.as_ref())
                    .and_then(|p| p.shortcode.as_deref())
                    .or_else(|| entry.and_then(|p| p.entry.shortcode.as_deref()));
                let root = group.project_ref.as_ref().map(|r| r.root.as_str());
                ListGroup {
                    label: group.project.as_ref().or(group.label.as_ref()).map(|label| vm::human_project_name(label, root, shortcode)),
                    gateway: group.gateway.clone(),
                    host_id: group.project_ref.as_ref().map(|r| r.host_id.clone()),
                    cwd: group.project_ref.as_ref().map(|r| r.root.clone()).filter(|root| !root.is_empty()),
                    earlier,
                    missing: entry.is_some_and(|p| p.entry.missing == Some(true)),
                    project_icon_hash: match &icon {
                        Some(ProjectIcon::Image { hash, .. }) => Some(hash.clone()),
                        _ => None,
                    },
                    project_glyph: match &icon {
                        Some(ProjectIcon::Glyph { name }) => Some(name.clone()),
                        _ => None,
                    },
                    fold_summary: fold.as_ref().map(|f| f.text.clone()),
                    fold_attention: fold.is_some_and(|f| f.attention > 0),
                    reorderable: !earlier && !archived,
                    archived,
                    key,
                    collapsed,
                    sessions: summary.sessions as u32,
                    working: summary.working as u32,
                    attention: summary.attention as u32,
                    unseen: summary.unseen as u32,
                    rows: out,
                    folded,
                }
            })
            .collect()
    }
}

impl State {
    fn drop_of(&mut self, commit: bool) -> ListDrop {
        let Some(Drag { key, origin, target, member_of }) = self.drag.take() else { return ListDrop::Nothing };
        let (Some(origin), Some(target)) = (origin, target) else { return ListDrop::Nothing };
        if !commit || target.refusal.is_some() {
            return ListDrop::Nothing;
        }
        let rows = self.list_rows();
        let drawn = self.drawn(&rows);
        let grouped: Vec<&SessionRow> =
            drawn.iter().flat_map(|g| g.rows.iter()).flat_map(|r| std::iter::once(r).chain(r.members.iter().flatten())).collect();
        let row_of = |k: &str| grouped.iter().copied().find(|r| vm::session_key(&r.host_id, &r.info.id) == k);
        let Some(dragged) = row_of(&key).filter(|r| r.remote.is_none()) else { return ListDrop::Nothing };
        let own = member_of
            .as_deref()
            .and_then(row_of)
            .filter(|lead| lead.members.iter().flatten().any(|m| vm::session_key(&m.host_id, &m.info.id) == key));
        // `place`: the member the list showed the mover landing before; without one it lands last.
        let team_move = |lead: &SessionRow, lead_agent_id: String, place: Option<Option<&str>>| -> ListDrop {
            let others: Vec<&SessionRow> =
                lead.members.iter().flatten().filter(|m| vm::session_key(&m.host_id, &m.info.id) != key).collect();
            let index = place.map_or(others.len(), |before| {
                let kinds: Vec<(String, bool)> =
                    others.iter().map(|m| (vm::session_key(&m.host_id, &m.info.id), needs_a_person(m))).collect();
                drag::stored_place(&kinds, needs_a_person(dragged), before)
            });
            let orders: Vec<Option<f64>> = others.iter().map(|m| m.info.agent.as_ref().and_then(|a| a.order).map(|o| o as f64)).collect();
            let place = drag::place_member(&orders, index);
            ListDrop::Team {
                lead_session_id: lead.info.id.clone(),
                lead_agent_id,
                order: place.order,
                siblings: place
                    .siblings
                    .iter()
                    .map(|s| (others[s.index], s.order))
                    .filter(|(row, _)| row.remote.is_none())
                    .filter_map(|(row, order)| {
                        Some(SiblingMove { host_id: row.host_id.clone(), agent_id: row.info.agent.as_ref()?.id.clone(), order })
                    })
                    .collect(),
            }
        };
        if let Some(join) = &target.join {
            let Some(lead) = row_of(join).filter(|lead| drag::team_drop_refusal(dragged, lead).is_none()) else {
                return ListDrop::Nothing;
            };
            let place = (target.slot.lane == team_lane(join)).then_some(target.slot.before.as_deref());
            return lead.info.agent.as_ref().map_or(ListDrop::Nothing, |agent| team_move(lead, agent.id.clone(), place));
        }
        let held = dragged.info.agent.as_ref().and_then(|a| a.lead.clone());
        if target.leave == Some(true) {
            return if own.is_some() && held.is_some() { ListDrop::Leave } else { ListDrop::Nothing };
        }
        if drag::same_slot(&target.slot, &origin) {
            return ListDrop::Nothing;
        }
        if let (Some(lead), Some(held)) = (own, held)
            && target.slot.lane == team_lane(member_of.as_deref().unwrap_or_default())
        {
            return team_move(lead, held, Some(target.slot.before.as_deref()));
        }
        ListDrop::Nothing
    }
}

#[derive(uniffi::Object)]
pub struct SessionList {
    inner: Mutex<State>,
}

impl SessionList {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn form_seed(&self, host_id: &str) -> Option<FormSeed> {
        let seed = self.agent_seed(host_id.to_owned(), None)?;
        let leads = seed.leads.into_iter().map(|lead| SeedLead { agent_id: lead.agent_id, name: lead.name }).collect();
        Some(FormSeed { leads })
    }
}

#[uniffi::export]
impl SessionList {
    // Both inputs are what `config_json` / `marks_json` handed back last time; anything unreadable starts fresh.
    #[uniffi::constructor]
    pub fn new(config_json: Option<String>, marks_json: Option<String>) -> std::sync::Arc<Self> {
        let stored = config_json.and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok());
        std::sync::Arc::new(SessionList {
            inner: Mutex::new(State {
                hosts: Vec::new(),
                config: normalize_view_config(stored.as_ref()),
                marks: Watermarks::from_json(marks_json.as_deref()),
                selected: None,
                drag: None,
                metas: Vec::new(),
                lifted: Lifted::default(),
                polled: None,
                drawn_at: 0.0,
            }),
        })
    }

    // The body of `GET /v1/sessions`, as received. A wrong key falls through to the dashboard's HTML, which lands
    // here as `NotASessionList` and leaves the host's last reading in place. Answers how many sessions did not decode
    // and were left out, so the app can say so instead of losing them silently. While anything is lifted the answer
    // is kept and not drawn (`Lifted`).
    pub fn set_host(&self, host_id: String, host_name: String, local: bool, body: String) -> Result<u32, ListError> {
        let body = serde_json::from_str::<SessionsResponse>(&body).map_err(|_| ListError::NotASessionList)?;
        let projects: Vec<ProjectEntry> = body.projects.into_iter().filter_map(|p| serde_json::from_value(p).ok()).collect();
        let raw = body.sessions;
        let total = raw.len();
        let sessions: Vec<SessionInfo> = raw.into_iter().filter_map(|s| serde_json::from_value(s).ok()).collect();
        let skipped = (total - sessions.len()) as u32;
        let mut state = self.state();
        let (hosts, _) = state.incoming();
        match hosts.iter_mut().find(|h| h.id == host_id) {
            Some(host) => {
                host.name = host_name;
                host.local = local;
                host.sessions = sessions;
                host.projects = projects;
            }
            None => hosts.push(Host { id: host_id, name: host_name, local, sessions, projects, mesh: None }),
        }
        Ok(skipped)
    }

    pub fn set_mesh(&self, host_id: String, pairs: Option<String>, rows: Option<String>) {
        let mut state = self.state();
        if let Some(host) = state.incoming().0.iter_mut().find(|h| h.id == host_id) {
            host.mesh = pairs.zip(rows).and_then(|(pairs, rows)| MeshReport::decode(&pairs, &rows));
        }
    }

    // Drops the host and its read marks; answers whether the marks changed, so the app knows to save them. While
    // anything is lifted both wait (`Lifted`) and the answer is false: the marks change when the list is let go.
    pub fn remove_host(&self, host_id: String) -> bool {
        let mut state = self.state();
        let (hosts, metas) = state.incoming();
        hosts.retain(|h| h.id != host_id);
        metas.retain(|host| *host != host_id);
        match state.polled.as_mut() {
            Some(polled) => {
                polled.forgotten.push(host_id);
                false
            }
            None => state.marks.forget_host(&host_id),
        }
    }

    // A card or a heading is up, or a card's drop is still out: the list draws what it drew when that began.
    pub fn held(&self) -> bool {
        self.state().held()
    }

    // `now_ms` dates the cards' steps (a shell's promotion window). Archived projects are left out
    // (`archived_groups`).
    pub fn groups(&self, now_ms: f64) -> Vec<ListGroup> {
        let mut state = self.state();
        let now_ms = state.drawing_at(now_ms);
        state.list_groups(false, now_ms)
    }

    // The archived projects' headings and cards, drawn as `groups` draws the rest; never reorderable.
    pub fn archived_groups(&self, now_ms: f64) -> Vec<ListGroup> {
        let mut state = self.state();
        let now_ms = state.drawing_at(now_ms);
        state.list_groups(true, now_ms)
    }

    // The closed Archived section's reading: its project count, its fold summary and its waiting cards.
    pub fn archived_section(&self, now_ms: f64) -> ArchivedSection {
        let mut state = self.state();
        let now_ms = state.drawing_at(now_ms);
        state.archived_section(now_ms)
    }

    // A project heading lifted: until `drop_group` the list draws as it does now, whatever the polls bring.
    pub fn lift_group(&self) {
        self.state().lifted.group = true;
    }

    // The heading is down, its `move_group` done if it moved.
    pub fn drop_group(&self) {
        let mut state = self.state();
        state.lifted.group = false;
        state.settle();
    }

    // Drops heading `key` onto heading `onto`: further down lands after it, further up before it.
    pub fn move_group(&self, key: String, onto: String) {
        let mut state = self.state();
        let rows = state.rows();
        let drawn = state.drawn(&rows);
        let keys: Vec<&str> = drawn.iter().filter(|g| g.earlier != Some(true)).map(|g| g.key.as_str()).collect();
        let (Some(from), Some(to)) = (keys.iter().position(|k| *k == key), keys.iter().position(|k| *k == onto)) else {
            return;
        };
        if from == to {
            return;
        }
        let before = if from < to { keys.get(to + 1).copied() } else { Some(onto.as_str()) };
        state.config = vm::place_group(&state.config, &drawn, &key, before);
    }

    // Back to the default project order.
    pub fn reset_group_order(&self) {
        let mut state = self.state();
        state.config = vm::reset_group_order(&state.config);
    }

    pub fn group_order_customized(&self) -> bool {
        let state = self.state();
        vm::reset_group_order(&state.config) != state.config
    }

    // A card's chip: show or hide that kind's steps under it, remembered per session like the dashboard.
    pub fn toggle_steps(&self, host_id: String, session_id: String, kind: StepFold) {
        let mut state = self.state();
        state.config = vm::toggle_steps_expanded(&state.config, &host_id, &session_id, kind.into());
    }

    // A card lifted: until `end_drag` the list reads the finger's place for it. Nothing folds or moves, and the list
    // draws as it does now, whatever the polls bring, until its drop is through (`end_drag`, `drop_sent`).
    pub fn begin_drag(&self, key: String) {
        let mut state = self.state();
        let rows = state.list_rows();
        let drawn = state.drawn(&rows);
        let member_of = drawn
            .iter()
            .flat_map(|g| g.rows.iter())
            .find(|r| r.members.as_ref().is_some_and(|m| m.iter().any(|m| vm::session_key(&m.host_id, &m.info.id) == key)))
            .map(|lead| vm::session_key(&lead.host_id, &lead.info.id));
        state.drag = Some(Drag { key, origin: None, target: None, member_of });
        state.lifted.card = true;
    }

    // The stop of the dragged card whose top edge is at `top`, over the frames of the cards drawn now (its own being
    // its gap's). Without the frame of one other card the list knows, there is no target.
    pub fn drag_move(&self, frames: Vec<DragFrame>, top: f64) -> Option<ListDragTarget> {
        let mut state = self.state();
        let rows = state.list_rows();
        let drawn = state.drawn(&rows);
        let drag_state = state.drag.as_ref()?;
        let key = drag_state.key.clone();
        let own = drag_state.member_of.clone();
        let key_of = |row: &SessionRow| vm::session_key(&row.host_id, &row.info.id);
        let dragged = rows.iter().find(|r| key_of(r) == key)?;
        let mut lanes: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        let mut ctx = StopContext { dragged: key.clone(), own: own.clone(), ..StopContext::default() };
        let mut home = None;
        for group in &drawn {
            for (at, row) in group.rows.iter().enumerate() {
                let row_key = key_of(row);
                let shown =
                    row.members.as_ref().map(|_| vm::team_view(row, &state.config, state.selected.as_deref()).shown).unwrap_or_default();
                for (place, member) in shown.iter().enumerate() {
                    let member_key = key_of(member);
                    if member_key == key {
                        home = Some((group.key.clone(), Slot { lane: team_lane(&row_key), before: shown.get(place + 1).map(key_of) }));
                    }
                    lanes.insert(member_key, team_lane(&row_key));
                }
                if row_key == key {
                    home = Some((group.key.clone(), Slot { lane: group.key.clone(), before: group.rows.get(at + 1).map(key_of) }));
                } else {
                    ctx.joinable.insert(row_key.clone(), verdict(dragged, row));
                }
                ctx.groups.insert(row_key.clone(), group.key.clone());
                lanes.insert(row_key, group.key.clone());
            }
        }
        ctx.urgent = rows.iter().filter(|r| needs_a_person(r)).map(key_of).collect();
        let layout: Vec<DragRow> = frames
            .iter()
            .filter_map(|f| {
                let lane = lanes.get(&f.key)?.clone();
                Some(DragRow { key: f.key.clone(), lane, kind: DragRowKind::Row, top: f.top, height: f.height })
            })
            .collect();
        // A card measured where the lifted one is that the rows do not hold is not a gap.
        let lifted = frames.iter().find(|f| f.key == key).map(|f| (f.top, f.height));
        let gone = frames.iter().filter(|f| f.key != key && !lanes.contains_key(&f.key)).any(|f| {
            let rest = lifted.filter(|(at, _)| f.top > *at).map_or(f.top, |(_, height)| f.top - height);
            top >= rest && top < rest + f.height
        });
        let Some((group, origin)) = home.filter(|_| !gone && layout.iter().any(|r| r.key != key)) else {
            state.drag.as_mut()?.target = None;
            return None;
        };
        ctx.group = group;
        ctx.origin = origin.clone();
        let stop = drag::stop_at(&layout, top, &ctx);
        let out = to_target(&stop);
        if let Some(d) = state.drag.as_mut() {
            d.origin = Some(origin);
            d.target = Some(stop.target);
        }
        Some(out)
    }

    // Ends the drag; with `commit` it reads what the last target asks for, judged again against the rows as the
    // polls have them now, so a session or a team that went while the card was up is asked for nothing. A drop that
    // asks for nothing lets the list go; one that asks keeps it as drawn until `drop_sent`.
    pub fn end_drag(&self, commit: bool) -> ListDrop {
        let mut state = self.state();
        state.swap_polled();
        let drop = state.drop_of(commit);
        state.swap_polled();
        if drop == ListDrop::Nothing {
            state.lifted.card = false;
            state.settle();
        }
        drop
    }

    // The gateway was asked for what the drop meant and read again: the list takes that and all it missed at once.
    pub fn drop_sent(&self) {
        let mut state = self.state();
        state.lifted.card = false;
        state.settle();
    }

    // The Member a phone counts as selected: the one opened last, since nothing stays highlighted on a phone.
    pub fn select(&self, host_id: String, session_id: String) {
        self.state().selected = Some(vm::session_key(&host_id, &session_id));
    }

    // The icon badge counts what the list draws: a Member's unread once its turn stopped, never a top-level row's.
    pub fn unseen_total(&self) -> u32 {
        let state = self.state();
        filter_rows(&state.rows(), &state.config)
            .iter()
            .filter(|r| r.info.agent.as_ref().is_some_and(|a| a.lead.is_some()) && r.state != SessionState::Working)
            .map(|r| r.unseen as u32)
            .sum()
    }

    // Poll faster while anything is running or waiting on the reader.
    pub fn busy(&self) -> bool {
        self.state().rows().iter().any(|r| matches!(r.state, SessionState::Attention | SessionState::Working))
    }

    pub fn toggle_group(&self, key: String) {
        let mut state = self.state();
        state.config = if key == "earlier" {
            ViewConfig { earlier_open: Some(state.config.earlier_open != Some(true)), ..state.config.clone() }
        } else {
            vm::toggle_group_collapsed(&state.config, &key)
        };
    }

    pub fn toggle_team(&self, host_id: String, session_id: String) {
        let mut state = self.state();
        let Some(row) = state.list_rows().into_iter().find(|r| r.host_id == host_id && r.info.id == session_id) else { return };
        state.config = vm::toggle_team_expanded(&state.config, &row);
    }

    pub fn toggle_pin(&self, host_id: String, session_id: String) {
        let mut state = self.state();
        let Some(row) = state.rows().into_iter().find(|r| r.host_id == host_id && r.info.id == session_id) else { return };
        state.config = vm::toggle_member_pinned(&state.config, &row);
    }

    pub fn set_search(&self, search: String) {
        self.state().config.search = search;
    }

    // A whole config, as the filter menu edited it; normalized like a stored one, so an unknown value degrades.
    pub fn set_config_json(&self, json: String) {
        let value = serde_json::from_str::<serde_json::Value>(&json).ok();
        self.state().config = normalize_view_config(value.as_ref());
    }

    // Every filter off; the layout choices survive.
    pub fn clear_filters(&self) {
        let mut state = self.state();
        state.config = vm::clear_filters(&state.config);
    }

    pub fn filter(&self) -> ListFilter {
        let config = &self.state().config;
        ListFilter {
            search: config.search.clone(),
            states: config.states.iter().map(|s| RowState::from(*s)).collect(),
            gateways: config.gateways.clone(),
            adapters: config.adapters.clone(),
            projects: config.projects.clone().unwrap_or_default(),
            sort_by: sort_by_of(config.sort_by),
            engaged: vm::facet_filter_count(config) > 0,
        }
    }

    pub fn toggle_state(&self, state: RowState) {
        toggle(&mut self.state().config.states, session_state_of(state));
    }

    pub fn toggle_facet(&self, facet: ListFacet, value: String) {
        let config = &mut self.state().config;
        match facet {
            ListFacet::Gateway => toggle(&mut config.gateways, value),
            ListFacet::Adapter => toggle(&mut config.adapters, value),
            ListFacet::Project => toggle(config.projects.get_or_insert_with(Vec::new), value),
        }
    }

    pub fn set_sort_by(&self, sort_by: ListSortBy) {
        self.state().config.sort_by = match sort_by {
            ListSortBy::Recent => SortBy::Recent,
            ListSortBy::Name => SortBy::Name,
            ListSortBy::State => SortBy::State,
        };
    }

    // The body of `GET /v1/meta`, read only as proof the host answered it. False when the body is not a meta answer,
    // which leaves the host's last reading in place.
    pub fn set_meta(&self, host_id: String, body: String) -> bool {
        if serde_json::from_str::<MetaResponse>(&body).is_err() {
            return false;
        }
        let mut state = self.state();
        let (_, metas) = state.incoming();
        if !metas.contains(&host_id) {
            metas.push(host_id);
        }
        true
    }

    // None until the host's meta has been read: an operator's view of a gateway that runs agents.
    pub fn agent_seed(&self, host_id: String, lead_session_id: Option<String>) -> Option<NewAgentSeed> {
        let state = self.state();
        if !state.metas.contains(&host_id) {
            return None;
        }
        let rows = state.rows();
        let leads = vm::agent_leads(&rows, &host_id)
            .into_iter()
            .filter_map(|lead| {
                let agent = lead.info.agent.as_ref()?;
                Some(TeamLead { session_id: lead.info.id.clone(), agent_id: agent.id.clone(), name: agent.name.clone() })
            })
            .collect();
        let lead = lead_session_id.and_then(|id| state.find(&host_id, &id)?.agent.as_ref().map(|a| a.id.clone()));
        Some(NewAgentSeed { leads, lead })
    }

    pub fn subset(&self) -> Option<Subset> {
        let state = self.state();
        let rows = state.rows();
        let shown = filter_rows(&rows, &state.config).len() as u64;
        vm::subset_summary(&state.config, shown, rows.len() as u64).map(|s| Subset {
            shown: s.shown as u32,
            total: s.total as u32,
            causes: s.causes,
        })
    }

    // The engines and projects present, for the filter menu's chips.
    pub fn adapters(&self) -> Vec<String> {
        vm::adapters_of(&self.state().rows())
    }

    pub fn projects(&self) -> Vec<ProjectChoice> {
        vm::projects_of(&self.state().rows()).into_iter().map(|p| ProjectChoice { key: p.key, label: p.label }).collect()
    }

    pub fn team_leads(&self, host_id: String, session_id: String) -> Vec<TeamLead> {
        let state = self.state();
        let rows = state.rows();
        let Some(row) = rows.iter().find(|r| r.host_id == host_id && r.info.id == session_id) else { return Vec::new() };
        vm::team_leads(&rows, row)
            .into_iter()
            .filter_map(|lead| {
                let agent = lead.info.agent.as_ref()?;
                Some(TeamLead { session_id: lead.info.id.clone(), agent_id: agent.id.clone(), name: agent.name.clone() })
            })
            .collect()
    }

    // Whether an open session may draw a fleet strip, over every row whatever the filters: an agent that is no one's
    // member (it can gain members while open), or a session the list has not read yet. False for members and plain sessions.
    pub fn may_lead(&self, host_id: String, session_id: String) -> bool {
        let state = self.state();
        state.find(&host_id, &session_id).is_none_or(|info| info.agent.as_ref().is_some_and(|agent| agent.lead.is_none()))
    }

    // The lead's fleet strip, recomputed from the current rows on every call; empty for anything but a lead.
    pub fn fleet(&self, host_id: String, session_id: String) -> Vec<FleetMember> {
        let state = self.state();
        let rows = state.rows();
        let Some(lead) = state.row(&host_id, &session_id) else { return Vec::new() };
        vm::lead_fleet(&lead, &rows)
            .into_iter()
            .filter_map(|entry| {
                let row = rows.iter().find(|r| r.host_id == host_id && r.info.id == entry.id)?;
                Some(FleetMember {
                    key: entry.key,
                    host_id: host_id.clone(),
                    session_id: entry.id,
                    name: entry.name,
                    face: face_spec(row),
                    reasons: entry
                        .reasons
                        .into_iter()
                        .map(|reason| ReasonChip {
                            label: vm::attention_label(reason).to_owned(),
                            title: vm::attention_title(reason, &row.info),
                            danger: reason == vm::AttentionReason::Failed,
                        })
                        .collect(),
                    text: entry.text,
                    retry: entry.retry.map(|r| FleetRetry { n: r.n, at: r.at }),
                })
            })
            .collect()
    }

    pub fn cast_identity(&self, host_id: String, session_id: String) -> Option<FaceSpec> {
        crate::face::session_face(self.state().find(&host_id, &session_id)?, crate::FaceState::Idle, None)
    }

    // The other agents on a session's gateway, for its speaker lane: who its transcript can name, their hue and face.
    pub fn cast_peers(&self, host_id: String, session_id: String) -> Vec<CastPeer> {
        let state = self.state();
        state
            .rows()
            .iter()
            .filter(|row| row.host_id == host_id && row.info.id != session_id)
            .filter_map(|row| {
                let agent = row.info.agent.as_ref()?;
                Some(CastPeer {
                    session_id: row.info.id.clone(),
                    name: agent.name.clone(),
                    hue: wd_native::vm::face::agent_hue(&row.info),
                    face: face_spec(row),
                })
            })
            .collect()
    }

    // The agent ids of a lead's members, for dissolving the team.
    pub fn team_members(&self, host_id: String, session_id: String) -> Vec<String> {
        let state = self.state();
        let rows = state.rows();
        let Some(row) = state.row(&host_id, &session_id) else { return Vec::new() };
        vm::team_members(&row, &rows).into_iter().filter_map(|m| m.info.agent.as_ref().map(|a| a.id.clone())).collect()
    }

    // Marks the session read up to its rollup counters; true when the mark moved and `marks_json` is worth saving.
    pub fn mark_seen(&self, host_id: String, session_id: String, now_ms: f64) -> bool {
        let mut state = self.state();
        let Some(info) = state.find(&host_id, &session_id) else { return false };
        let seen = Seen {
            item_count: None,
            conversation: None,
            activity: info.activity_count.map(|n| n as f64),
            prose: info.prose_count.map(|n| n as f64),
        };
        state.marks.mark(&host_id, &session_id, &seen, now_ms)
    }

    // Leaving a session trues its mark up once from a fresh `GET /v1/sessions/:id` body: the in-view marks ran off the
    // attach snapshot's counters, so anything counted since would read unread although it was on screen.
    // `conversation` is the one the screen rendered `item_count` in, never the body's: after a cut the body names n+1.
    pub fn mark_session(
        &self,
        host_id: String,
        session_id: String,
        item_count: Option<u32>,
        conversation: Option<u32>,
        body: String,
        now_ms: f64,
    ) -> bool {
        let Ok(answer) = serde_json::from_str::<SessionAnswer>(&body) else { return false };
        let info = answer.session;
        // The counters are lifetime: a body from after a cut counts what the next conversation said, never on screen.
        let cut_since = conversation.is_some() && info.conversation.is_some_and(|n| Some(n) != conversation.map(i64::from));
        let seen = Seen {
            item_count: item_count.map(f64::from),
            conversation: conversation.map(f64::from),
            activity: info.activity_count.filter(|_| !cut_since).map(|n| n as f64),
            prose: info.prose_count.filter(|_| !cut_since).map(|n| n as f64),
        };
        self.state().marks.mark(&host_id, &session_id, &seen, now_ms)
    }

    // A session screen's mark: rows it rendered plus the rollup counters it last read. True when the mark moved.
    #[allow(clippy::too_many_arguments)]
    pub fn mark(
        &self,
        host_id: String,
        session_id: String,
        item_count: Option<u32>,
        conversation: Option<u32>,
        activity: Option<u32>,
        prose: Option<u32>,
        now_ms: f64,
    ) -> bool {
        let seen = Seen {
            item_count: item_count.map(f64::from),
            conversation: conversation.map(f64::from),
            activity: activity.map(f64::from),
            prose: prose.map(f64::from),
        };
        self.state().marks.mark(&host_id, &session_id, &seen, now_ms)
    }

    pub fn since(&self, host_id: String, session_id: String) -> Option<ReadMark> {
        let state = self.state();
        let mark = state.marks.get(&host_id, &session_id)?;
        Some(ReadMark { item_count: mark.item_count as u32, conversation: mark.conversation.map(|n| n as u32), seen_at: mark.seen_at })
    }

    pub fn forget(&self, host_id: String, session_id: String) -> bool {
        self.state().marks.forget(&host_id, &session_id)
    }

    pub fn session_json(&self, host_id: String, session_id: String) -> Option<String> {
        serde_json::to_string(self.state().find(&host_id, &session_id)?).ok()
    }

    pub fn config_json(&self) -> String {
        serde_json::to_string(&self.state().config).unwrap_or_default()
    }

    pub fn marks_json(&self) -> String {
        serde_json::to_string(self.state().marks.all()).unwrap_or_default()
    }
}
