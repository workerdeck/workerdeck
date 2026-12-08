// Every saved gateway's sessions in one list: a task on the engine thread polls `GET /v1/sessions` per gateway with
// nsh's fetch (2 s while anything works or waits, else 5 s) and feeds the bodies to the core's `SessionList`, which
// owns grouping, order and state. TSX reads the drawn result through `Sessions.view()`.

use std::{cell::RefCell, rc::Rc, sync::Arc, time::Duration};

use nsh_core::prelude::*;
use wd_native::{
    rest::calls::{list_sessions, meta, HttpCall},
    vm::gateway::answer_error,
};
use wdffi::{ListGroup, ListRow, RowState, SessionList};

use crate::gateways::{records, Record};

// One per surface (`global`), so each app instance, and each headless test, polls its own list.
struct Poll {
    list: Arc<SessionList>,
    started: RefCell<bool>,
    meta_read: RefCell<Vec<String>>,
}

#[derive(Clone)]
struct PollState(Rc<Poll>);

impl Default for PollState {
    fn default() -> Self {
        Self(Rc::new(Poll { list: SessionList::new(None, None), started: RefCell::new(false), meta_read: RefCell::new(Vec::new()) }))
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

fn list() -> Arc<SessionList> {
    Arc::clone(&poll().list)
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
    /// What it is doing, in a few words.
    pub detail: String,
    /// `attention`, `working`, `idle` or `ended`.
    pub state: String,
    /// `claude`, `codex` or another engine name.
    pub engine: String,
    /// Turns the reader has not seen.
    pub unseen: u32,
    /// It waits on the reader.
    pub needs_you: bool,
    /// Nesting under its team lead (0 for a top-level card).
    pub depth: u32,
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
    pub cards: Vec<SessionCard>,
}

/// How one gateway answered the last poll.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct GatewayProbe {
    pub id: String,
    pub name: String,
    /// Null while it answers; else why it does not.
    pub error: Option<String>,
}

/// The list as screens draw it.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct SessionsView {
    /// Every gateway answered at least once since launch (or failed).
    pub loaded: bool,
    pub groups: Vec<SessionGroup>,
    pub probes: Vec<GatewayProbe>,
}

fn state_name(state: RowState) -> &'static str {
    match state {
        RowState::Attention => "attention",
        RowState::Working => "working",
        RowState::Idle => "idle",
        RowState::Ended => "ended",
    }
}

fn card(row: ListRow) -> SessionCard {
    let detail = row.status_text.clone().or(row.status.clone()).unwrap_or_else(|| row.state_label.clone());
    SessionCard {
        key: row.key,
        host_id: row.host_id,
        session_id: row.session_id,
        title: row.agent.unwrap_or(row.title),
        detail,
        state: state_name(row.state).into(),
        engine: row.engine,
        unseen: row.unseen,
        needs_you: row.needs_you,
        depth: u32::from(row.depth),
    }
}

fn group(group: ListGroup) -> SessionGroup {
    SessionGroup {
        label: group.label.unwrap_or_else(|| group.key.clone()),
        key: group.key,
        gateway: group.gateway,
        host_id: group.host_id,
        cwd: group.cwd,
        cards: group.rows.into_iter().map(card).collect(),
    }
}

fn redraw(probes: Vec<GatewayProbe>, loaded: bool) {
    let groups = list().groups(nsh_core::time::unix_ms() as f64).into_iter().map(group).collect();
    global::<SessionsView>().set(SessionsView { loaded, groups, probes });
}

async fn call(record: &Record, call: HttpCall) -> Result<String, String> {
    let mut request = HttpRequest::new(call.method, format!("{}{}", record.api(), call.path));
    if !record.auth_key.is_empty() {
        request = request.header("authorization", format!("Bearer {}", record.auth_key));
    }
    if let Some(body) = call.body {
        request = request.header("content-type", "application/json").body(body.into_bytes());
    }
    let response = fetch(request).await?;
    let body = response.text();
    match answer_error(response.status(), response.header("content-type"), &body) {
        Some(error) => Err(error),
        None => Ok(body),
    }
}

async fn poll_once() {
    let records = records();
    let list = list();
    let mut probes = Vec::new();
    for record in &records {
        let name = record.display_name();
        let error = match call(record, list_sessions()).await {
            Ok(body) => list.set_host(record.id.clone(), name.clone(), record.local(), body).err().map(|e| e.to_string()),
            Err(error) => Some(error),
        };
        if error.is_some() {
            let _ = list.set_host(record.id.clone(), name.clone(), record.local(), r#"{"sessions":[]}"#.into());
        } else if !poll().meta_read.borrow().contains(&record.id)
            && let Ok(body) = call(record, meta()).await
            && list.set_meta(record.id.clone(), body)
        {
            poll().meta_read.borrow_mut().push(record.id.clone());
        }
        probes.push(GatewayProbe { id: record.id.clone(), name, error });
    }
    redraw(probes, true);
}

pub(crate) fn refresh_soon() {
    spawn(poll_once());
}

pub(crate) fn forget(host_id: &str) {
    list().remove_host(host_id.to_owned());
    poll().meta_read.borrow_mut().retain(|id| id != host_id);
    let probes = global::<SessionsView>().get().probes.into_iter().filter(|p| p.id != host_id).collect();
    redraw(probes, true);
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
}
