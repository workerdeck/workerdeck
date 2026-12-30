// Every saved gateway's sessions in one list: a task on the engine thread polls `GET /v1/sessions` per gateway with
// nsh's fetch (2 s while anything works or waits, else 5 s) and feeds the bodies to the core's `SessionList`, which
// owns grouping, order and state. TSX reads the drawn result through `Sessions.view()`.

use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    sync::Arc,
    time::Duration,
};

use nsh_core::{prelude::*, storage::Storage};
use wd_native::{
    rest::calls::{
        archive_project, create_project, get_session, list_sessions, mesh_pairs, mesh_rows, meta, new_conversation, reroll_avatar, retire_agent, sleep_session, update_agent, AgentPatch, Edit, HttpCall,
        GENERATION_HEADER,
    },
    rest::error::Answer,
    vm::{
        gateway::answer_error,
        host_files::{Availability, HostBrowser},
    },
};
use wdffi::{DragFrame, ListDrop, ListFacet, ListGroup, ListRow, ListSortBy, Mark, RowState, SessionList};

use crate::face::Face;

use crate::gateways::{records, Record};

// One per surface (`global`), so each app instance, and each headless test, polls its own list.
struct Poll {
    list: Arc<SessionList>,
    started: RefCell<bool>,
    meta_read: RefCell<Vec<String>>,
    saved: RefCell<(String, String)>,
    // Each host's reads are numbered as they start; an answer older than the newest one applied is dropped, so a
    // slow poll cannot bring back what a later one (after an archive, say) already took away.
    issued: Cell<u64>,
    applied: RefCell<HashMap<String, u64>>,
    // Each host's probe as its newest applied read left it: what the published probes are composed from.
    probes: RefCell<HashMap<String, Option<String>>>,
}

// Folds, filters, order and read marks outlive the app, in the device's app storage.
const CONFIG_KEY: &str = "sessions.config";
const MARKS_KEY: &str = "sessions.marks";

#[derive(Clone)]
struct PollState(Rc<Poll>);

impl Default for PollState {
    fn default() -> Self {
        let (config, marks) = (Storage::get_item(CONFIG_KEY), Storage::get_item(MARKS_KEY));
        let list = SessionList::new(config.clone(), marks.clone());
        list.set_search(String::new());
        let saved = RefCell::new((config.unwrap_or_default(), marks.unwrap_or_default()));
        save_into(&list, &saved);
        Self(Rc::new(Poll {
            list,
            started: RefCell::new(false),
            meta_read: RefCell::new(Vec::new()),
            saved,
            issued: Cell::new(0),
            applied: RefCell::new(HashMap::new()),
            probes: RefCell::new(HashMap::new()),
        }))
    }
}

impl PartialEq for PollState {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}

fn poll() -> Rc<Poll> {
    let state = global::<PollState>();
    let current = state.get();
    current.0
}

pub(crate) fn list() -> Arc<SessionList> {
    Arc::clone(&poll().list)
}

/// Why a card needs a person: "Approval", "Failed" or "Blocked".
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct CardReason {
    pub label: String,
    pub title: String,
    /// A failure (the danger colour), else a wait (the warning one).
    pub danger: bool,
}

/// A team member's picture in its lead's tray.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct TrayFace {
    pub remote: bool,
    pub key: String,
    pub host_id: String,
    pub session_id: String,
    pub title: String,
    pub face: Option<Face>,
}

/// One card of the list.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct SessionCard {
    /// `host:session`, unique in the list.
    pub key: String,
    pub host_id: String,
    pub session_id: String,
    /// The agent's name, else the session's title.
    pub title: String,
    /// An agent (named, with a face) rather than a plain session.
    pub agent: bool,
    pub detail: String,
    pub detail_tone: String,
    pub worktree: Option<String>,
    pub temporary: bool,
    pub remote_gateway: Option<String>,
    pub remote_status: Option<String>,
    pub lead_gateway: Option<String>,
    pub actionable: bool,
    pub detail_is_label: bool,
    /// `attention`, `working`, `idle` or `ended`.
    pub state: String,
    /// The state in words ("Working", "Needs approval").
    pub state_label: String,
    /// `claude`, `codex` or another engine name.
    pub engine: String,
    /// The vendor mark to draw (`claude`, `codex`), null for none.
    pub mark: Option<String>,
    /// The model badge in the vendor colour.
    pub mark_tinted: bool,
    /// The model's letter and its raised version ("O", "5.5"), and its full name.
    pub model_letter: Option<String>,
    pub model_version: Option<String>,
    pub model_label: Option<String>,
    pub face: Option<Face>,
    pub asleep: bool,
    /// Turns the reader has not seen.
    pub unseen: u32,
    /// No turn since its last clear or reset.
    pub fresh: bool,
    /// It waits on the reader.
    pub needs_you: bool,
    pub reasons: Vec<CardReason>,
    /// Nesting under its team lead (0 for a top-level card).
    pub depth: u32,
    pub lead: bool,
    pub members: u32,
    pub team_expanded: bool,
    /// A lead's reading of its team ("2 need you · 3 working").
    pub team_summary: Option<String>,
    pub tray: Vec<TrayFace>,
    pub tray_overflow: u32,
    pub pinned: bool,
    /// Context used, 0 to 100.
    pub context_percent: Option<f64>,
    pub context_marker: Option<f64>,
    pub context_strong: bool,
    pub context_fill: Option<String>,
    pub cost: Option<String>,
    /// Unix ms.
    pub last_activity_at: f64,
    pub agent_id: Option<String>,
    /// The conversation the card shows: what its actions name.
    pub conversation: i64,
    pub can_sleep: bool,
    pub can_new_conversation: bool,
    pub cwd: String,
    /// Other people looking at this agent now, this app's person left off.
    pub viewers: Vec<crate::presence::Person>,
    /// How many more look than `viewers` draws.
    pub viewers_more: u32,
}

/// One heading of the list (a project) and its cards.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct SessionGroup {
    pub key: String,
    /// The project's name, else the group's label.
    pub label: String,
    /// The gateway, when the list spans several.
    pub gateway: Option<String>,
    pub host_id: Option<String>,
    pub cwd: Option<String>,
    /// The project's glyph, a lucide icon name, when it has one.
    pub glyph: Option<String>,
    /// The hash of the project's picture, when it has one; read through `icon_session` (`ProjectIcons.src`).
    pub icon_hash: Option<String>,
    /// A session of the project the picture is read through: a heading with no session has no picture.
    pub icon_session: Option<String>,
    pub collapsed: bool,
    /// Its heading can be moved among the projects (`move_group`); the Earlier group cannot.
    pub reorderable: bool,
    /// A folded heading's reading ("2 need you · 1 working").
    pub fold_summary: Option<String>,
    pub fold_attention: bool,
    pub sessions: u32,
    pub working: u32,
    pub attention: u32,
    pub unseen: u32,
    /// Its folder is gone: the heading can only be removed.
    pub missing: bool,
    /// The operator archived the project: it is listed under Archived, and can be restored.
    pub archived: bool,
    pub cards: Vec<SessionCard>,
    /// A folded heading's cards that still need a person; empty while unfolded.
    pub folded: Vec<SessionCard>,
}

/// One choice of a filter facet.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct FilterChoice {
    pub value: String,
    pub label: String,
    pub selected: bool,
}

/// The filter menu's reading.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ListFilterView {
    pub search: String,
    /// The states shown (`attention`, `working`, `idle`, `ended`); empty shows all.
    pub states: Vec<String>,
    pub gateways: Vec<FilterChoice>,
    pub projects: Vec<FilterChoice>,
    /// `recent`, `name` or `state`.
    pub sort_by: String,
    /// Something filters (the funnel fills).
    pub engaged: bool,
}

/// How one gateway answered the last poll.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct GatewayProbe {
    pub id: String,
    pub name: String,
    /// Null while it answers; else why it does not.
    pub error: Option<String>,
}

/// What the Archived section says while it is closed.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ArchivedSection {
    /// Archived projects (Earlier is none).
    pub projects: u32,
    /// Archived agents that need a person.
    pub attention: u32,
    /// "1 needs you · 2 working", as a folded heading reads.
    pub fold_summary: Option<String>,
    /// The archived agents that need a person, drawn under the closed section.
    pub waiting: Vec<SessionCard>,
}

/// The list as screens draw it.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct SessionsView {
    /// Every gateway answered at least once since launch (or failed).
    pub loaded: bool,
    pub groups: Vec<SessionGroup>,
    /// The archived projects, drawn after the rest under Archived.
    pub archived: Vec<SessionGroup>,
    pub archived_section: ArchivedSection,
    pub probes: Vec<GatewayProbe>,
    pub filter: ListFilterView,
}

fn state_name(state: RowState) -> &'static str {
    match state {
        RowState::Attention => "attention",
        RowState::Working => "working",
        RowState::Idle => "idle",
        RowState::Ended => "ended",
    }
}

fn state_of(name: &str) -> Option<RowState> {
    match name {
        "attention" => Some(RowState::Attention),
        "working" => Some(RowState::Working),
        "idle" => Some(RowState::Idle),
        "ended" => Some(RowState::Ended),
        _ => None,
    }
}

fn mark_name(mark: Mark) -> &'static str {
    match mark {
        Mark::Claude => "claude",
        Mark::Codex => "codex",
    }
}

fn card(row: ListRow) -> SessionCard {
    let agent = row.agent.is_some();
    let sleeping = !agent && row.asleep && row.state == RowState::Idle;
    let state_label = if sleeping { "Asleep".into() } else { row.state_label };
    let detail = if agent {
        row.live_detail
    } else {
        match row.status_text.or(row.status) {
            Some(label) if sleeping => format!("{state_label} · {label}"),
            Some(label) => label,
            None => state_label.clone(),
        }
    };
    SessionCard {
        key: row.key,
        host_id: row.host_id,
        session_id: row.session_id,
        title: row.agent.unwrap_or(row.title),
        agent,
        detail,
        detail_is_label: agent && row.detail_tone == "label",
        detail_tone: if agent { row.detail_tone } else { "quiet".into() },
        worktree: row.worktree,
        temporary: row.temporary,
        remote_gateway: row.remote_gateway,
        remote_status: row.remote_status,
        lead_gateway: row.lead_gateway,
        actionable: row.actionable,
        state: state_name(row.state).into(),
        state_label,
        engine: row.engine,
        mark: row.mark.map(|m| mark_name(m).into()),
        mark_tinted: row.mark_tinted,
        model_letter: row.model_badge.as_ref().map(|b| b.letter.clone()),
        model_version: row.model_badge.and_then(|b| b.version),
        model_label: row.model_label,
        face: row.face.map(Face::from),
        asleep: row.asleep,
        unseen: row.unseen,
        fresh: row.fresh,
        needs_you: row.needs_you,
        reasons: row.reasons.into_iter().map(|r| CardReason { label: r.label, title: r.title, danger: r.danger }).collect(),
        depth: u32::from(row.depth),
        lead: row.lead,
        members: row.members,
        team_expanded: row.team_expanded,
        team_summary: row.team_summary,
        tray: row
            .tray
            .into_iter()
            .map(|m| TrayFace { remote: m.remote, key: m.key, host_id: m.host_id, session_id: m.session_id, title: m.title, face: m.face.map(Face::from) })
            .collect(),
        tray_overflow: row.tray_overflow,
        pinned: row.pinned,
        context_percent: row.context_percent,
        context_marker: row.context_marker,
        context_strong: row.context_strong,
        context_fill: row.context_fill,
        cost: row.cost_text,
        last_activity_at: row.last_activity_at,
        agent_id: row.agent_id,
        conversation: row.conversation,
        can_sleep: row.can_sleep && !row.asleep,
        can_new_conversation: row.can_new_conversation,
        cwd: row.cwd,
        viewers: row.viewers.into_iter().map(Into::into).collect(),
        viewers_more: row.viewers_more,
    }
}

fn group(group: ListGroup) -> SessionGroup {
    let sessions = group.rows.iter().chain(&group.folded).map(|row| row.session_id.as_str());
    let (icon_hash, icon_session) = icon_of(group.project_icon_hash, sessions);
    SessionGroup {
        label: group.label.unwrap_or_else(|| group.key.clone()),
        key: group.key,
        gateway: group.gateway,
        host_id: group.host_id,
        cwd: group.cwd,
        glyph: group.project_glyph,
        icon_hash,
        icon_session,
        collapsed: group.collapsed,
        reorderable: group.reorderable,
        fold_summary: group.fold_summary,
        fold_attention: group.fold_attention,
        sessions: group.sessions,
        working: group.working,
        attention: group.attention,
        unseen: group.unseen,
        missing: group.missing,
        archived: group.archived,
        cards: group.rows.into_iter().map(card).collect(),
        folded: group.folded.into_iter().map(card).collect(),
    }
}

// A project's picture is read through one of its sessions, so a heading with none draws no picture.
fn icon_of<'a>(hash: Option<String>, mut sessions: impl Iterator<Item = &'a str>) -> (Option<String>, Option<String>) {
    match (hash, sessions.next()) {
        (Some(hash), Some(session)) => (Some(hash), Some(session.to_owned())),
        _ => (None, None),
    }
}

fn filter_view(list: &SessionList, probes: &[GatewayProbe]) -> ListFilterView {
    let filter = list.filter();
    let gateways = probes
        .iter()
        .map(|p| FilterChoice { value: p.id.clone(), label: p.name.clone(), selected: filter.gateways.contains(&p.id) })
        .collect();
    let projects = list
        .projects()
        .into_iter()
        .map(|p| FilterChoice { selected: filter.projects.contains(&p.key), value: p.key, label: p.label })
        .collect();
    ListFilterView {
        search: filter.search,
        states: filter.states.into_iter().map(|s| state_name(s).to_owned()).collect(),
        gateways,
        projects,
        sort_by: match filter.sort_by {
            ListSortBy::Recent => "recent",
            ListSortBy::Name => "name",
            ListSortBy::State => "state",
        }
        .into(),
        engaged: filter.engaged,
    }
}

// While the list is held (a card or a heading is up) the probes drawn stay too: a warning that came or went would
// move every heading under the finger. `redraw_released` draws the newest ones once it is let go.
fn probes_to_draw(held: bool, drawn: Vec<GatewayProbe>, newest: Vec<GatewayProbe>) -> Vec<GatewayProbe> {
    if held { drawn } else { newest }
}

fn redraw(probes: Vec<GatewayProbe>, loaded: bool) {
    let list = list();
    let probes = probes_to_draw(list.held(), global::<SessionsView>().get().probes, probes);
    let now = nsh_core::time::unix_ms() as f64;
    let groups = list.groups(now).into_iter().map(group).collect();
    let archived = list.archived_groups(now).into_iter().map(group).collect();
    let section = list.archived_section(now);
    let archived_section = ArchivedSection {
        projects: section.projects,
        attention: section.attention,
        fold_summary: section.fold_summary,
        waiting: section.waiting.into_iter().map(card).collect(),
    };
    let filter = filter_view(&list, &probes);
    global::<SessionsView>().set(SessionsView { loaded, groups, archived, archived_section, probes, filter });
    save(&list);
}

fn save(list: &SessionList) {
    save_into(list, &poll().saved);
}

fn save_into(list: &SessionList, saved: &RefCell<(String, String)>) {
    let mut saved = saved.borrow_mut();
    let (config, marks) = (list.config_json(), list.marks_json());
    if config != saved.0 && Storage::set_item(CONFIG_KEY, config.clone()).is_ok() {
        saved.0 = config;
    }
    if marks != saved.1 && Storage::set_item(MARKS_KEY, marks.clone()).is_ok() {
        saved.1 = marks;
    }
}

fn redraw_now() {
    let view = global::<SessionsView>().get();
    redraw(view.probes, view.loaded);
}

// The list was let go: it draws what the polls brought meanwhile, their probes included.
fn redraw_released() {
    redraw(published_probes(), global::<SessionsView>().get().loaded);
}

// Lets the list go once a card's drop is through, and when the drop's future is dropped half way.
struct Sent(Arc<SessionList>);

impl Drop for Sent {
    fn drop(&mut self) {
        self.0.drop_sent();
    }
}

pub(crate) async fn call(record: &Record, call: impl Into<Req>) -> Result<String, String> {
    let (status, kind, body) = answer(record, call).await?;
    match answer_error(status, kind.as_deref(), &body) {
        Some(error) => Err(error),
        None => Ok(body),
    }
}

// The raw answer: status, content type and body; only a request that never got one fails.
pub(crate) struct Req {
    method: String,
    path: String,
    body: Option<String>,
    generation: Option<i64>,
}

impl From<HttpCall> for Req {
    fn from(call: HttpCall) -> Self {
        Self { method: call.method.to_owned(), path: call.path, body: call.body, generation: call.generation }
    }
}

impl From<wdffi::HttpCall> for Req {
    fn from(call: wdffi::HttpCall) -> Self {
        Self { method: call.method, path: call.path, body: call.body, generation: call.generation }
    }
}

pub(crate) async fn answer(record: &Record, call: impl Into<Req>) -> Result<(u16, Option<String>, String), String> {
    let call: Req = call.into();
    let mut request = HttpRequest::new(call.method, format!("{}{}", record.api(), call.path));
    if !record.auth_key.is_empty() {
        request = request.header("authorization", format!("Bearer {}", record.auth_key));
    }
    if let Some(generation) = call.generation {
        request = request.header(GENERATION_HEADER, generation.to_string());
    }
    if let Some(body) = call.body {
        request = request.header("content-type", "application/json").body(body.into_bytes());
    }
    let response = fetch(request).await?;
    let kind = response.header("content-type").map(str::to_owned);
    Ok((response.status(), kind, response.text()))
}

pub(crate) async fn poll_once() {
    poll_hosts(false).await;
}

// With `keep`, a host that does not answer keeps its last reading (a refresh after a change that went through);
// otherwise its cards go. Either way its probe says why. Each host's reads are numbered as they start: a read applies
// nothing once a later one has been applied (its sessions, meta, mesh and probe alike), and the probes published are
// each host's newest, whichever read publishes. A read whose gateway was edited (address or key) or removed while it
// was out applies nothing either.
async fn poll_hosts(keep: bool) {
    let list = list();
    let ids: Vec<String> = records().into_iter().map(|r| r.id).collect();
    for id in &ids {
        // Read now, not when the pass began: an edit while an earlier host was asked moves this one's address.
        let Some(record) = current(id) else { continue };
        let name = record.display_name();
        let seq = poll().issued.get() + 1;
        poll().issued.set(seq);
        let answer = call(&record, list_sessions()).await;
        if !still(&record) || poll().applied.borrow().get(id).is_some_and(|newest| *newest > seq) {
            continue;
        }
        poll().applied.borrow_mut().insert(id.clone(), seq);
        let error = match answer {
            Ok(body) => list.set_host(id.clone(), name.clone(), record.local(), body).err().map(|e| e.to_string()),
            Err(error) => Some(error),
        };
        poll().probes.borrow_mut().insert(id.clone(), error.clone());
        if error.is_some() {
            if !keep {
                let _ = list.set_host(id.clone(), name, record.local(), r#"{"sessions":[]}"#.into());
                list.set_mesh(id.clone(), None, None);
            }
            continue;
        }
        // Before each follow-up request as after it: an edit or a later read while one was out stops the rest.
        let live = || still(&record) && newest(id, seq);
        if !poll().meta_read.borrow().contains(id)
            && live()
            && let Ok(body) = call(&record, meta()).await
            && live()
            && list.set_meta(id.clone(), body)
        {
            poll().meta_read.borrow_mut().push(id.clone());
        }
        let pairs = if live() { call(&record, mesh_pairs()).await.ok() } else { None };
        let rows = if pairs.is_some() && live() { call(&record, mesh_rows()).await.ok() } else { None };
        if live() {
            list.set_mesh(id.clone(), pairs, rows);
        }
    }
    redraw(published_probes(), true);
    crate::cast::recast();
}

fn current(id: &str) -> Option<Record> {
    records().into_iter().find(|r| r.id == id)
}

// The gateway is still saved at the address and with the key `asked` was read with.
fn still(asked: &Record) -> bool {
    current(&asked.id).is_some_and(|now| now.base_url == asked.base_url && now.auth_key == asked.auth_key)
}

// No read of `host` started after `seq` has been applied.
fn newest(host: &str, seq: u64) -> bool {
    poll().applied.borrow().get(host).is_none_or(|newest| *newest == seq)
}

fn published_probes() -> Vec<GatewayProbe> {
    let held = poll().probes.borrow().clone();
    records()
        .into_iter()
        .filter_map(|record| {
            let error = held.get(&record.id)?.clone();
            Some(GatewayProbe { name: record.display_name(), id: record.id, error })
        })
        .collect()
}

/// What a card action acts on, held from the moment the reader chose it: a poll that moves the list or a cut that
/// moves the agent to its next conversation does not retarget it.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ActionTarget {
    pub host_id: String,
    pub session_id: String,
    pub agent_id: Option<String>,
    pub conversation: i64,
}

fn action_call(action: &str, target: &ActionTarget, text: Option<&str>) -> Option<HttpCall> {
    let (session, conversation, agent) = (target.session_id.as_str(), target.conversation, target.agent_id.as_deref());
    match action {
        "new-conversation" => Some(new_conversation(session, conversation, None)),
        "sleep" => Some(sleep_session(session, conversation)),
        "new-face" => agent.map(|id| reroll_avatar(id, None)),
        "rename" => agent.zip(text.map(str::trim).filter(|t| !t.is_empty())).map(|(id, name)| {
            update_agent(id, &AgentPatch { name: Some(name.to_owned()), ..AgentPatch::default() })
        }),
        "delete" => agent.map(|id| retire_agent(id, None, conversation)),
        _ => None,
    }
}

async fn act(target: ActionTarget, action: String, text: Option<String>) -> Result<(), String> {
    let record = records().into_iter().find(|r| r.id == target.host_id).ok_or("That gateway is gone")?;
    let request = action_call(&action, &target, text.as_deref()).ok_or("Not available for this agent")?;
    let outcome = call(&record, request).await.map(|_| ());
    poll_once().await;
    outcome
}

fn drag_frames(frames: Vec<CardFrame>) -> Vec<DragFrame> {
    frames.into_iter().map(|f| DragFrame { key: f.key, top: f.top, height: f.height }).collect()
}

/// A drawn card's frame while a card is dragged: `top` along the list's content, the unit `card_drag_move`'s `top` is in.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct CardFrame {
    /// The card's `key`.
    pub key: String,
    pub top: f64,
    pub height: f64,
}

/// Where a dragged card would land.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct CardDragTarget {
    /// A project's key, or `team:<lead card key>` for a place among a team's members.
    pub lane: String,
    /// The card it lands before; null at the lane's end.
    pub before: Option<String>,
    /// The card whose team it joins.
    pub join: Option<String>,
    /// It leaves its team.
    pub leave: bool,
    /// Why the card it would join cannot take it.
    pub refusal: Option<String>,
    /// The list shows the card there: before the drawn card `gap_before`, or at the end of project `gap_group`'s
    /// cards, as a team's member (`gap_member`) or not. Without a gap it keeps the place it rests in.
    pub gap: bool,
    pub gap_before: Option<String>,
    pub gap_group: String,
    pub gap_member: bool,
}

/// How a drop went. `committed` is `yes`, `no` (the gateway refused) or `unknown`: the mover's gateway never gave a
/// definite answer, so the move may still have gone through.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct CardDropOutcome {
    pub committed: String,
    /// What to tell the reader; null when the drop simply went through or asked for nothing.
    pub message: Option<String>,
}

enum Step {
    Done,
    Refused(String),
    Unknown(String),
}

// As `runTeamMove`: only a 4xx or the gateway's own 504 is a definite no.
async fn step(record: &Record, request: HttpCall) -> Step {
    match answer(record, request).await {
        Err(error) => Step::Unknown(error),
        Ok((status, kind, body)) => match answer_error(status, kind.as_deref(), &body) {
            None => Step::Done,
            Some(error) if (400..500).contains(&status) || status == 504 => Step::Refused(error),
            Some(error) => Step::Unknown(error),
        },
    }
}

fn sentence(text: &str) -> String {
    let trimmed = text.trim();
    let mut chars = trimmed.chars();
    let capital: String = chars.next().map_or_else(String::new, |first| first.to_uppercase().chain(chars).collect());
    if capital.ends_with(['.', '!', '?']) { capital } else { format!("{capital}.") }
}

// The mover's own change decides the move; a sibling whose order did not save only leaves the team's order off.
async fn team_move(target: ActionTarget, drop: ListDrop) -> CardDropOutcome {
    let (lead, order, siblings) = match drop {
        ListDrop::Nothing => return CardDropOutcome { committed: "no".into(), message: None },
        ListDrop::Leave => (Edit::Clear, None, Vec::new()),
        ListDrop::Team { lead_agent_id, order, siblings, .. } => (Edit::Set(lead_agent_id), Some(order), siblings),
    };
    let refused = |why: &str| CardDropOutcome { committed: "no".into(), message: Some(sentence(why)) };
    let records = records();
    let Some(record) = records.iter().find(|r| r.id == target.host_id) else { return refused("That gateway is gone") };
    let Some(agent) = target.agent_id else { return refused("Only an agent can join a team") };
    let moved = step(record, update_agent(&agent, &AgentPatch { lead: Some(lead), order, ..AgentPatch::default() })).await;
    let mut unordered = 0;
    if matches!(moved, Step::Done) {
        for sibling in siblings {
            let patch = AgentPatch { order: Some(sibling.order), ..AgentPatch::default() };
            let saved = match records.iter().find(|r| r.id == sibling.host_id) {
                Some(theirs) => matches!(step(theirs, update_agent(&sibling.agent_id, &patch)).await, Step::Done),
                None => false,
            };
            if !saved {
                unordered += 1;
            }
        }
    }
    poll_once().await;
    match moved {
        Step::Refused(error) => refused(&error),
        Step::Unknown(error) => CardDropOutcome {
            committed: "unknown".into(),
            message: Some(format!("The gateway did not answer, so the move may still have gone through ({error}).")),
        },
        Step::Done => CardDropOutcome {
            committed: "yes".into(),
            message: match unordered {
                0 => None,
                1 => Some("The team order of 1 agent was not saved; drag again to reorder.".into()),
                n => Some(format!("The team order of {n} agents was not saved; drag again to reorder.")),
            },
        },
    }
}

pub(crate) fn refresh_soon() {
    spawn(poll_once());
}

pub(crate) fn forget(host_id: &str) {
    list().remove_host(host_id.to_owned());
    poll().meta_read.borrow_mut().retain(|id| id != host_id);
    poll().probes.borrow_mut().remove(host_id);
    let probes = global::<SessionsView>().get().probes.into_iter().filter(|p| p.id != host_id).collect();
    redraw(probes, true);
}

/// One step of the folder picker: the gateway's roots (`path` null) or a folder's subfolders.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Folder {
    pub path: Option<String>,
    pub entries: Vec<FolderEntry>,
    /// The gateway serves no files (started without a file root).
    pub unavailable: bool,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct FolderEntry {
    pub name: String,
    pub path: String,
}

async fn folder(record: &Record, path: Option<String>) -> Result<Folder, String> {
    let mut browser = HostBrowser::folders();
    let roots = browser.load().ok_or("The folder picker did not start")?;
    let (status, kind, body) = answer(record, roots).await?;
    browser.roots_answered(Answer::new(status, kind.as_deref(), &body));
    match browser.availability() {
        Availability::Unavailable => return Ok(Folder { unavailable: true, ..Folder::default() }),
        Availability::Failed(message) => return Err(message.clone()),
        _ => {}
    }
    let Some(path) = path else {
        let entries = browser.roots().iter().map(|r| FolderEntry { name: r.name.clone(), path: r.path.clone() }).collect();
        return Ok(Folder { path: None, entries, unavailable: false });
    };
    if let Some(list) = browser.list(&path, true) {
        let (status, kind, body) = answer(record, list).await?;
        browser.listed(&path, Answer::new(status, kind.as_deref(), &body));
    }
    if let Some(error) = browser.error() {
        return Err(error.to_owned());
    }
    let listing = browser.listing(&path).ok_or("The folder could not be read")?;
    let entries = listing.entries.iter().map(|e| FolderEntry { name: e.name.clone(), path: e.path.clone() }).collect();
    Ok(Folder { path: Some(listing.path.clone()), entries, unavailable: false })
}

/// The session list across every saved gateway.
#[module]
pub struct Sessions;

#[module]
impl Sessions {
    /// The drawn list; starts polling the first time it is asked for.
    pub fn view(_cx: &mut ModuleCx) -> Signal<SessionsView> {
        if !poll().started.replace(true) {
            crate::gateways::load();
            spawn(async {
                loop {
                    poll_once().await;
                    let pause = if list().busy() { 2 } else { 5 };
                    timer(Duration::from_secs(pause)).await;
                }
            });
        }
        global::<SessionsView>()
    }

    /// Polls every gateway now (pull to refresh, a gateway saved).
    pub fn refresh(_cx: &mut ModuleCx) {
        refresh_soon();
    }

    /// Shows only the cards matching `text` (name, status, project).
    pub fn search(text: String, _cx: &mut ModuleCx) {
        list().set_search(text);
        redraw_now();
    }

    /// Folds a project heading, or unfolds it.
    pub fn toggle_group(key: String, _cx: &mut ModuleCx) {
        list().toggle_group(key);
        redraw_now();
    }

    /// A project heading lifted by its grip: until `end_group_drag` the list draws as it does now, and what the
    /// polls bring waits.
    pub fn begin_group_drag(_cx: &mut ModuleCx) {
        list().lift_group();
    }

    /// Puts the lifted heading `key` down. With `onto` it is dropped onto that heading: further down lands after it,
    /// further up before it, and the order is kept with the list's other view settings. Then the list takes what the
    /// polls brought while it was up, in the same drawing.
    pub fn end_group_drag(key: String, onto: Option<String>, _cx: &mut ModuleCx) {
        let list = list();
        if let Some(onto) = onto {
            list.move_group(key, onto);
        }
        list.drop_group();
        redraw_released();
    }

    /// A card lifted by its grip: until `end_card_drag` the list reads the finger's place for it. The list draws as
    /// it did and keeps doing so, whatever the polls bring, until `end_card_drag` has answered.
    pub fn begin_card_drag(key: String, _cx: &mut ModuleCx) {
        list().begin_drag(key);
        redraw_now();
    }

    /// The stop of the lifted card with its top edge at `top`, over the frames of the cards drawn now (its own being
    /// its gap's): a place among a team's members, its own or one it joins, or out of every team. Null when nothing
    /// is lifted or no other card has a frame.
    pub fn card_drag_move(frames: Vec<CardFrame>, top: f64, _cx: &mut ModuleCx) -> Option<CardDragTarget> {
        list().drag_move(drag_frames(frames), top).map(|t| CardDragTarget {
            lane: t.lane,
            before: t.before,
            join: t.join,
            leave: t.leave,
            refusal: t.refusal,
            gap: t.gap,
            gap_before: t.gap_before,
            gap_group: t.gap_group,
            gap_member: t.gap_member,
        })
    }

    /// Puts the lifted card down. With `commit` its stop is read once more, with its top edge at `top` over `frames`
    /// (the cards as they are drawn at the drop, as `card_drag_move` takes them), and the gateway is asked for what
    /// that stop means: join or leave a team, a new team order. Without frames nothing is asked. A card that refuses
    /// the drop answers `no` with its reason as the message, unpunctuated as `CardDragTarget.refusal`. Then the list
    /// is read again, and only then drawn with that and everything the polls brought while the card was up.
    pub async fn end_card_drag(target: ActionTarget, frames: Vec<CardFrame>, top: f64, commit: bool) -> CardDropOutcome {
        let list = list();
        let place = if commit { list.drag_move(drag_frames(frames), top) } else { None };
        let asked = list.end_drag(place.is_some());
        let sent = Sent(Arc::clone(&list));
        let outcome = match place.and_then(|p| p.refusal) {
            Some(refusal) => CardDropOutcome { committed: "no".into(), message: Some(refusal) },
            None => team_move(target, asked).await,
        };
        drop(sent);
        redraw_released();
        outcome
    }

    /// Puts a lifted card back and lets the list go, asking the gateway for nothing: for a drop `end_card_drag`
    /// never answered. Does nothing when no card is up and no drop is out.
    pub fn cancel_card_drag(_cx: &mut ModuleCx) {
        let list = list();
        list.end_drag(false);
        list.drop_sent();
        redraw_released();
    }

    /// Shows a lead's whole team, or only its active members.
    pub fn toggle_team(host_id: String, session_id: String, _cx: &mut ModuleCx) {
        list().toggle_team(host_id, session_id);
        redraw_now();
    }

    /// Shows or hides cards in a state (`attention`, `working`, `idle`, `ended`).
    pub fn toggle_state(state: String, _cx: &mut ModuleCx) {
        if let Some(state) = state_of(&state) {
            list().toggle_state(state);
            redraw_now();
        }
    }

    /// Shows or hides a gateway's cards (`facet` `gateway`) or a project's (`project`).
    pub fn toggle_facet(facet: String, value: String, _cx: &mut ModuleCx) {
        let facet = match facet.as_str() {
            "gateway" => ListFacet::Gateway,
            "project" => ListFacet::Project,
            _ => ListFacet::Adapter,
        };
        list().toggle_facet(facet, value);
        redraw_now();
    }

    /// Orders cards by `recent`, `name` or `state`.
    pub fn sort_by(by: String, _cx: &mut ModuleCx) {
        list().set_sort_by(match by.as_str() {
            "name" => ListSortBy::Name,
            "state" => ListSortBy::State,
            _ => ListSortBy::Recent,
        });
        redraw_now();
    }

    /// Drops every filter but the search.
    pub fn clear_filters(_cx: &mut ModuleCx) {
        list().clear_filters();
        redraw_now();
    }

    /// Runs a card's action on `target`: `new-conversation`, `sleep`, `new-face`, `rename` (to `text`) or `delete`;
    /// answers why it failed, if it did.
    pub async fn act(target: ActionTarget, action: String, text: Option<String>) -> Result<(), String> {
        act(target, action, text).await
    }

    /// The gateway's folder roots (`path` null), or the subfolders of `path`, for the New project picker.
    pub async fn folders(host_id: String, path: Option<String>) -> Result<Folder, String> {
        let record = records().into_iter().find(|r| r.id == host_id).ok_or("That gateway is gone")?;
        folder(&record, path).await
    }

    /// Registers the project at `dir` (a `.workerdeck.json` is written when the folder has none); an empty `name`
    /// takes the folder's.
    pub async fn create_project(host_id: String, dir: String, name: String) -> Result<(), String> {
        let record = records().into_iter().find(|r| r.id == host_id).ok_or("That gateway is gone")?;
        call(&record, create_project(&dir, Some(&name), None)).await?;
        poll_once().await;
        Ok(())
    }

    /// Archives the project at `root` (`archived` true), or restores it; answers why it failed, if it did.
    pub async fn archive_project(host_id: String, root: String, archived: bool) -> Result<(), String> {
        let record = records().into_iter().find(|r| r.id == host_id).ok_or("That gateway is gone")?;
        call(&record, archive_project(&root, archived)).await?;
        poll_hosts(true).await;
        Ok(())
    }

    /// Opens the New agent form for a project at `cwd` on a gateway.
    pub async fn agent_form(host_id: String, cwd: String) -> Result<crate::agent_form::AgentForm, String> {
        crate::agent_form::open(host_id, cwd).await
    }

    /// Sets one field of a New agent form (`name`, `prompt`, `profile`, `model`, `effort`, `mode`); answers the form.
    pub fn agent_form_set(id: u32, field: String, value: Option<String>) -> Result<crate::agent_form::AgentForm, String> {
        crate::agent_form::set(id, &field, value)
    }

    /// Drops a New agent form left without creating.
    pub fn agent_form_close(id: u32) {
        crate::agent_form::close(id);
    }

    /// Creates the agent the form describes.
    pub async fn create_agent(id: u32) -> Result<(), String> {
        crate::agent_form::create(id).await
    }

    /// The reader left a session: its mark trues up from a fresh read of it, so what came in while it was on screen
    /// does not read unread. `conversation` and `items` are what the screen last rendered: after a cut the fresh
    /// read counts the next conversation, which was never on screen.
    pub async fn mark_read(host_id: String, session_id: String, conversation: Option<u32>, items: Option<u32>) {
        let Some(record) = records().into_iter().find(|r| r.id == host_id) else { return };
        if let Ok(body) = call(&record, get_session(&session_id)).await {
            list().mark_session(host_id, session_id, items, conversation, body, nsh_core::time::unix_ms() as f64);
            redraw_now();
        }
    }

    /// The reader opened a session: its unseen turns are read.
    pub fn mark_seen(host_id: String, session_id: String, _cx: &mut ModuleCx) {
        let list = list();
        list.select(host_id.clone(), session_id.clone());
        list.mark_seen(host_id, session_id, nsh_core::time::unix_ms() as f64);
        redraw_now();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_held_list_keeps_the_probes_it_drew_through_a_failure_and_a_recovery() {
        let probe = |error: Option<&str>| vec![GatewayProbe { id: "h1".into(), name: "mac".into(), error: error.map(str::to_owned) }];
        let drawn = probe(None);
        let failing = probes_to_draw(true, drawn.clone(), probe(Some("no answer")));
        assert_eq!(failing, drawn, "no warning arrives above a lifted heading");
        assert_eq!(probes_to_draw(true, failing, probe(None)), drawn);
        assert_eq!(probes_to_draw(false, drawn, probe(Some("no answer"))), probe(Some("no answer")), "let go, the newest are drawn");
        let warned = probe(Some("no answer"));
        assert_eq!(probes_to_draw(true, warned.clone(), probe(None)), warned, "nor does a warning leave while it is up");
    }

    #[test]
    fn a_project_picture_is_read_through_its_first_session() {
        assert_eq!(icon_of(Some("h1".into()), ["s1", "s2"].into_iter()), (Some("h1".into()), Some("s1".into())));
        assert_eq!(icon_of(Some("h1".into()), std::iter::empty()), (None, None), "no session, no route to the bytes");
        assert_eq!(icon_of(None, ["s1"].into_iter()), (None, None));
    }
}
