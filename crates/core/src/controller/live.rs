use crate::controller::replay::{ReplayHold, initial_replay_target};
use crate::controller::seq_index::TranscriptSeqIndex;
use crate::controller::session::{self as connection, SessionConnection, Signal, Undelivered};
use crate::controller::shell::{ShellAction, ShellSession};
use crate::controller::transcript::{self as view, Navigation, TranscriptView, Update};
use crate::expansion::TermPress;
use crate::planner::{Metrics, SubagentStripLine, TermLine, prompt_markdown, subagent_strip_line};
use crate::protocol::{AttachedFrame, Body, Event, ReactionsFrame};
use crate::rest::{ModelOption, PermissionMode, SessionInfo, ShellInfo, encode_component, shell_record, tool_result_text};
use crate::row_menu::{RowMenu, row_menu};
use crate::rows::{subagent_items, subagent_task, tool_call_item_index};
use crate::scrubber::{Cluster, Peek};
use crate::speakers::{Cast, CastAgent, author_of, peer_names_of};
use crate::transcript::{
    Item, TranscriptState, apply_event, hydrate_shell_output, hydrate_shell_row, hydrate_tool_result, live_thought_ids,
    seed_from_session_info,
};
use crate::vm::composer_lists::{Skill, SlashCommand, skills, slash_commands};
use crate::vm::conversations::{CurrentConversation, PastView, SessionAddress, clear_context_offered, new_conversation_gate, past_view};
use crate::vm::face::agent_hue;
use crate::vm::pickers::{ModePicker, ModelPicker, PickerSource, mode_picker, model_picker};
use crate::vm::presence::{DraftTracker, Hint, LiveBarPresence, Publisher, Room, live_bar_presence};
use crate::vm::prompt::{Prompt, PromptBody, Selection, ShellRequest, answered_input, prompt_for, shell_proposal_input, shell_proposal_of};
use crate::vm::reactions::{
    REACTION_EMOJI, ReactionGroup, ReactionMenu, ReactionTarget, Reactions, RowActions, reaction_groups, reaction_menu, row_targets,
    target_kind, valid_reaction_id,
};
use crate::vm::session_chrome::{SessionChrome, session_chrome};
use crate::vm::session_list::subagent_label;
use crate::vm::watermarks::catch_up_items;
use crate::vt::VtKey;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

pub const OFFLINE_AFTER_ATTEMPTS: u32 = 3;
pub const PROGRESS_INTERVAL_SECONDS: f64 = 0.1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectionState {
    Connecting,
    Live,
    Reconnecting,
    Offline,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Changed {
    pub transcript: bool,
    pub chrome: bool,
    pub progress: bool,
    pub shells: bool,
    pub frames: bool,
    pub prompt: bool,
    pub presence: bool,
    pub fresh_allows: Vec<u16>,
    // The marks under rows, or whether this client may react, or who it reacts as.
    pub reactions: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Effect {
    Open { after_seq: i64 },
    Send { id: u64, text: String },
    Close,
    WakeAt(f64),
    // A REST call the platform answers with `responded`; `path` is under the session's own (`/sessions/:id`) when
    // `scoped`, else under the API base. `generation` rides as the conversation header on a mutating call.
    // `body`, when set, is JSON.
    Request { id: u64, method: &'static str, path: String, scoped: bool, generation: Option<i64>, body: Option<String> },
    OpenSubagent { task_id: String },
    OpenShell { shell_id: String },
    Changed(Changed),
}

#[derive(Debug, Clone, PartialEq)]
enum Pending {
    Result(String),
    ShellOutput(String),
    Verify(String),
    Kill(String),
    Catalog(String),
    // The key of the (target, emoji) a set is in flight for, its body, the conversation it was written for, and the
    // marks epoch it belongs to: an answer from before a teardown or attach is never taken.
    React(String, String, i64, u64),
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct ReadMark {
    items: usize,
    conversation: Option<u32>,
    since_ms: Option<f64>,
}

// A closed session's reduced transcript, kept by the host so the next open resumes after `state.last_seq` instead of
// replaying the log. Only ever restored through `LiveSession::resume`, whose first attach still runs `stale`.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct TranscriptSnapshot {
    state: TranscriptState,
    seq_index: TranscriptSeqIndex,
    init_model: Option<String>,
}

// Bump on any change to what a snapshot holds or means (the reducer's item shapes included): a stored snapshot of
// another format is dropped, never read.
const SNAPSHOT_FORMAT: u32 = 1;

#[derive(serde::Serialize)]
struct StoredRef<'a> {
    format: u32,
    build: &'a str,
    key: &'a str,
    snapshot: &'a TranscriptSnapshot,
}

#[derive(serde::Deserialize)]
struct Stored {
    format: u32,
    build: String,
    key: String,
    snapshot: TranscriptSnapshot,
}

impl TranscriptSnapshot {
    // `build` names the app build that wrote it and `key` the session, so a file from another build or a hash
    // collision reads as nothing.
    pub fn encode(&self, build: &str, key: &str) -> Vec<u8> {
        serde_json::to_vec(&StoredRef { format: SNAPSHOT_FORMAT, build, key, snapshot: self }).unwrap_or_default()
    }

    pub fn decode(bytes: &[u8], build: &str, key: &str) -> Option<Self> {
        let stored: Stored = serde_json::from_slice(bytes).ok()?;
        (stored.format == SNAPSHOT_FORMAT && stored.build == build && stored.key == key).then_some(stored.snapshot)
    }

    pub fn last_seq(&self) -> i64 {
        self.state.last_seq
    }

    pub fn items(&self) -> usize {
        self.state.items.len()
    }
}

pub struct LiveSession {
    conn: SessionConnection,
    state: TranscriptState,
    buffer: Option<TranscriptState>,
    hold: Option<ReplayHold>,
    progress: Option<(i64, i64)>,
    progress_published_at: f64,
    seq_index: TranscriptSeqIndex,
    view: TranscriptView,
    connection: ConnectionState,
    attached: Option<Box<AttachedFrame>>,
    live_after: Option<i64>,
    celebrated_tools: HashSet<String>,
    activity: Option<crate::rest::SessionActivity>,
    protocol_mismatch: Option<i64>,
    protocol_error: Option<String>,
    init_model: Option<String>,
    verifying: HashSet<String>,
    requests: HashMap<u64, Pending>,
    next_request: u64,
    shells: HashMap<String, ShellSession>,
    frames: HashMap<String, TranscriptView>,
    hide_thinking: bool,
    speaker_lane: Option<Vec<CastAgent>>,
    speaker_color: Option<(String, String)>,
    read_mark: Option<ReadMark>,
    navigation: Navigation,
    metrics: Metrics,
    dirty: bool,
    now: f64,
    now_ms: f64,
    wake: Option<f64>,
    changed: Changed,
    published_chrome: SessionChrome,
    published_questions: Vec<crate::vm::prompt::ParkedQuestion>,
    published_prompt: Option<Prompt>,
    published_asked_at: Option<f64>,
    published_pickers: (ModelPicker, ModePicker),
    published_usage: UsageMark,
    published_lists: (usize, usize),
    published_presence: Option<LiveBarPresence>,
    published_picture_version: Option<i64>,
    published_reactions: (bool, Option<String>, u64),
    room: Room,
    reactions: Reactions,
    reactions_seq: u64,
    marks_epoch: u64,
    publisher: Publisher,
    focused: bool,
    draft: DraftTracker,
    sleep_sent_at: Option<i64>,
    catalog: Vec<ModelOption>,
    catalog_requested: bool,
    finished: bool,
    history: Option<i64>,
    // Started from a snapshot and not attached yet: the first attach holds the catch-up like a replay from zero.
    resumed: bool,
    undelivered: Vec<Undelivered>,
    effects: Vec<Effect>,
}

impl LiveSession {
    // `history`: a past conversation's number, shown read-only; None is the session's current conversation.
    pub fn new(after_seq: i64, reconnect: bool, nonce: String, metrics: Metrics, history: Option<i64>) -> Self {
        let mut session = LiveSession {
            conn: SessionConnection::new(after_seq, reconnect, nonce, history),
            state: TranscriptState::default(),
            buffer: None,
            hold: None,
            progress: None,
            progress_published_at: 0.0,
            seq_index: TranscriptSeqIndex::new(),
            view: TranscriptView::new(metrics, None),
            connection: ConnectionState::Connecting,
            attached: None,
            live_after: None,
            celebrated_tools: HashSet::new(),
            activity: None,
            protocol_mismatch: None,
            protocol_error: None,
            init_model: None,
            verifying: HashSet::new(),
            requests: HashMap::new(),
            next_request: 0,
            shells: HashMap::new(),
            frames: HashMap::new(),
            hide_thinking: false,
            speaker_lane: None,
            speaker_color: None,
            read_mark: None,
            navigation: Navigation::default(),
            metrics,
            dirty: false,
            now: 0.0,
            now_ms: 0.0,
            wake: None,
            changed: Changed::default(),
            published_chrome: SessionChrome::default(),
            published_questions: Vec::new(),
            published_prompt: None,
            published_asked_at: None,
            published_pickers: Default::default(),
            published_usage: UsageMark::default(),
            published_lists: (0, 0),
            published_presence: None,
            published_picture_version: None,
            published_reactions: (false, None, 0),
            reactions_seq: 0,
            marks_epoch: 0,
            room: Room::default(),
            reactions: Reactions::default(),
            publisher: Publisher::default(),
            focused: false,
            draft: DraftTracker::default(),
            sleep_sent_at: None,
            catalog: Vec::new(),
            catalog_requested: false,
            finished: false,
            history,
            resumed: false,
            undelivered: Vec::new(),
            effects: Vec::new(),
        };
        session.pump();
        session
    }

    // Opens after the snapshot's last seq with its transcript drawn at once. A log the gateway renumbered since (a cut,
    // a dormant wake) fails `stale` on attach, which drops the snapshot and replays from zero.
    pub fn resume(snapshot: TranscriptSnapshot, reconnect: bool, nonce: String, metrics: Metrics) -> Self {
        let mut session = LiveSession::new(snapshot.state.last_seq, reconnect, nonce, metrics, None);
        session.state = snapshot.state;
        session.seq_index = snapshot.seq_index;
        session.init_model = snapshot.init_model;
        session.dirty = true;
        session.changed.chrome = true;
        session.resumed = true;
        session.progress = Some((session.state.last_seq, 0));
        session.changed.progress = true;
        session
    }

    // The newest consistent transcript (a replay's buffer while one is held), or None when there is nothing a resume
    // could check: a past conversation, an empty log, or no session info to compare epochs with.
    pub fn snapshot(&self) -> Option<TranscriptSnapshot> {
        let state = self.buffer.as_ref().unwrap_or(&self.state);
        if self.history.is_some() || state.last_seq == 0 || state.session.is_none() {
            return None;
        }
        Some(TranscriptSnapshot { state: state.clone(), seq_index: self.seq_index.clone(), init_model: self.init_model.clone() })
    }

    pub fn state(&self) -> &TranscriptState {
        &self.state
    }

    pub fn view(&self) -> &TranscriptView {
        &self.view
    }

    pub fn connection(&self) -> ConnectionState {
        self.connection
    }

    pub fn replaying(&self) -> bool {
        self.hold.is_some()
    }

    // `(seq, target)`; a target of 0 is a resume still waiting for the gateway to say how far the log goes.
    pub fn replay_progress(&self) -> Option<(i64, i64)> {
        self.progress
    }

    pub fn session_info(&self) -> Option<&SessionInfo> {
        self.attached.as_ref().map(|frame| &frame.session)
    }

    // The operator's rate overrides from the attach frame, for merging over the bundled table.
    pub fn pricing_overrides(&self) -> Option<&Value> {
        self.attached.as_ref().and_then(|frame| frame.pricing_overrides.as_ref())
    }

    // The person the gateway takes this client for, by name.
    pub fn you(&self) -> Option<String> {
        let you = self.attached.as_ref()?.you.as_ref()?;
        you.get("name").and_then(Value::as_str).filter(|name| !name.is_empty()).map(str::to_owned)
    }

    pub fn can_run_shell(&self) -> bool {
        self.attached.as_ref().is_some_and(|frame| frame.shell == Some(true))
    }

    pub fn protocol_mismatch(&self) -> Option<i64> {
        self.protocol_mismatch
    }

    pub fn take_protocol_error(&mut self) -> Option<String> {
        self.protocol_error.take()
    }

    fn init_model(&self) -> Option<&str> {
        self.init_model.as_deref()
    }

    pub fn item_for_seq(&self, seq: i64) -> Option<usize> {
        self.seq_index.item_for_seq(seq)
    }

    // The row holding a tool call, for a route that lands on it (a task line on the sessions list).
    pub fn row_for_tool_call(&self, tool_use_id: &str) -> Option<usize> {
        tool_call_item_index(&self.state.items, tool_use_id).map(|item| self.view.row_index_for_item(item))
    }

    // A long-press on a row: what it bookmarks, copies and moves to the background. `None` past the end.
    pub fn row_menu(&self, row: usize) -> Option<RowMenu> {
        self.view.row(row).map(|row| row_menu(row, self.can_background_tasks()))
    }

    pub fn frame_row_menu(&self, task_id: &str, row: usize) -> Option<RowMenu> {
        self.frames.get(task_id)?.row(row).map(|row| row_menu(row, self.can_background_tasks()))
    }

    // The overview rail of the session (`task_id` none) or a takeover. A takeover's rail draws no bookmarks, as on the web.
    pub fn scrubber(&self, task_id: Option<&str>, bookmarks: &[String], rail_h: f64, viewport_h: f64) -> Option<Vec<Cluster>> {
        let (view, bookmarks) = match task_id {
            Some(id) => (self.frames.get(id)?, &[][..]),
            None => (&self.view, bookmarks),
        };
        Some(view.scrubber(self.state.pending_approvals.len(), bookmarks, rail_h, viewport_h, false))
    }

    pub fn scrubber_peek(&self, task_id: Option<&str>, cluster: &Cluster, y: f64) -> Option<Peek> {
        let view = match task_id {
            Some(id) => self.frames.get(id)?,
            None => &self.view,
        };
        Some(view.scrubber_peek(cluster, y, self.state.pending_approvals.first().map(|request| &**request)))
    }

    fn can_background_tasks(&self) -> bool {
        self.state.capabilities.as_ref().is_some_and(|c| c.background_tasks == Some(true))
    }

    // The head of the approval queue: approvals are answered in order, so only the first is ever drawn.
    pub fn prompt(&self) -> Option<Prompt> {
        let pending = &self.state.pending_approvals;
        prompt_for(pending.first()?, pending.len())
    }

    // When the head prompt's tool call started (epoch ms), for the card's "asked Ns ago".
    pub fn prompt_asked_at(&self) -> Option<f64> {
        let id = self.state.pending_approvals.first()?.get("toolUseId")?.as_str()?;
        match self.state.items.get(tool_call_item_index(&self.state.items, id)?)? {
            Item::ToolCall(call) => call.ts,
            _ => None,
        }
    }

    // The agent cleared its context and nothing followed yet: the empty state carries the reset line.
    pub fn reset_notice(&self) -> Option<String> {
        match self.state.items.as_slice() {
            [Item::Notice { id, text, .. }] if id.starts_with("reset-") => Some(text.to_string()),
            _ => None,
        }
    }

    pub fn prompt_plan_lines(&self) -> Vec<TermLine> {
        match self.prompt().map(|prompt| prompt.body) {
            Some(PromptBody::Permission { model, .. }) => model.plan.map(|plan| prompt_markdown(&plan, &self.metrics)).unwrap_or_default(),
            _ => Vec::new(),
        }
    }

    pub fn chrome(&self) -> SessionChrome {
        let effort = self.picker_source().shown_effort();
        let mut chrome = session_chrome(&self.state, self.init_model(), self.can_run_shell(), self.queued() as u32, effort);
        chrome.can_sleep &= self.sleep_sent_at != Some(self.state.last_seq);
        chrome.historical = self.historical();
        chrome.enabled &= !chrome.historical;
        chrome.conversation = self.conversation();
        if let Some(info) = self.session_info() {
            let status = if chrome.status.is_empty() {
                info.status
            } else {
                serde_json::from_value(Value::String(chrome.status.clone())).unwrap_or(info.status)
            };
            if !chrome.historical {
                let pending = &self.state.pending_approvals;
                let asking =
                    pending.iter().filter(|request| request.get("toolName").and_then(Value::as_str) == Some("AskUserQuestion")).count();
                chrome.activity_kind = self.activity.as_ref().and_then(|activity| activity.kind.clone());
                chrome.live = Some(crate::vm::agent_status::agent_status(
                    status,
                    pending.len() as u32,
                    asking as u32,
                    self.state.questions.len() as u32,
                    self.activity.as_ref(),
                ));
            }
            let live = SessionInfo {
                status,
                sdk_session_id: self.state.sdk_session_id.clone().or_else(|| info.sdk_session_id.clone()),
                ..info.clone()
            };
            chrome.can_new_conversation = !chrome.historical && clear_context_offered(&live);
            chrome.agent_name = info.agent.as_ref().map(|agent| agent.name.clone());
            chrome.agent_id = info.agent.as_ref().filter(|_| !chrome.historical).map(|agent| agent.id.clone());
            if chrome.can_new_conversation {
                chrome.new_conversation_blocked = new_conversation_gate(Some(&live)).reason;
            }
        }
        chrome
    }

    // `current` is the session's own conversations list once read: None never calls the session closed.
    pub fn past_view(&self, current: Option<&CurrentConversation>) -> Option<PastView> {
        let info = self.session_info()?;
        past_view(&SessionAddress { id: info.id.clone(), conversation: self.history }, Some(info), current)
    }

    pub fn historical(&self) -> bool {
        self.history.is_some()
    }

    pub fn history(&self) -> Option<i64> {
        self.history
    }

    // The token every mutating call for this session carries: the conversation this screen attached to.
    pub fn conversation(&self) -> Option<i64> {
        self.conn.conversation()
    }

    // Prompts the gateway refused before the engine saw them, oldest first: the sender's to resubmit.
    pub fn take_undelivered(&mut self) -> Vec<Undelivered> {
        std::mem::take(&mut self.undelivered)
    }

    pub fn commands(&self) -> Vec<SlashCommand> {
        slash_commands(self.state.commands.as_deref())
    }

    pub fn skills(&self) -> Vec<Skill> {
        skills(self.state.skills.as_deref())
    }

    fn lists_mark(&self) -> (usize, usize) {
        let mark = |list: &Option<Arc<Value>>| list.as_ref().map_or(0, |list| Arc::as_ptr(list) as usize);
        (mark(&self.state.commands), mark(&self.state.skills))
    }

    fn picker_source(&self) -> PickerSource<'_> {
        PickerSource { state: &self.state, init_model: self.init_model(), catalog: &self.catalog }
    }

    pub fn model_picker(&self) -> ModelPicker {
        model_picker(&self.picker_source())
    }

    // The mode the session reported when it attached stands in for the one it started on.
    pub fn mode_picker(&self) -> ModePicker {
        let info = self.session_info();
        mode_picker(&self.state, info.and_then(|info| info.permission_mode), info.and_then(|info| info.can_bypass_permissions))
    }

    pub fn queued(&self) -> usize {
        self.conn.queued()
    }

    pub fn shell(&self, shell_id: &str) -> Option<&ShellSession> {
        self.shells.get(shell_id)
    }

    pub fn frame(&self, task_id: &str) -> Option<&TranscriptView> {
        self.frames.get(task_id)
    }

    // A subagent's own transcript: the items it spawned, opened by the brief its task was given. Never a recap seam,
    // which is a full-transcript index. Folds with the session's metrics; a frame drawn at another width is a P3 call.
    pub fn open_frame(&mut self, task_id: &str) {
        if self.frames.contains_key(task_id) {
            return;
        }
        let mut frame = TranscriptView::new(self.metrics, Some(task_id.to_owned()));
        frame.set_live_thoughts(live_thought_ids(self.state.status, &self.state.items));
        self.fold_frame(task_id, &mut frame);
        self.frames.insert(task_id.to_owned(), frame);
        self.changed.frames = true;
    }

    pub fn close_frame(&mut self, task_id: &str) {
        if self.frames.remove(task_id).is_some() {
            self.changed.frames = true;
        }
    }

    // The spawning call names the agent; the session's rollup may only name one the transcript does not have.
    pub fn frame_strip(&self, task_id: &str) -> SubagentStripLine {
        let items = subagent_items(&self.state.items, task_id);
        let task = subagent_task(&self.state.items, task_id);
        let fallback = self
            .session_info()
            .and_then(|info| info.subagents.as_deref()?.iter().find(|sub| sub.tool_use_id == task_id).map(subagent_label))
            .unwrap_or_else(|| "Sub-agent".to_owned());
        subagent_strip_line(task.as_deref(), &items, &fallback)
    }

    // No takeover from a takeover: a nested task inside a frame expands in place, as on the web.
    pub fn frame_press(&mut self, task_id: &str, press: &TermPress, row: usize) {
        let Some(frame) = self.frames.get_mut(task_id) else { return };
        let effects = frame.press(press, row, Navigation { subagents: false, ..self.navigation });
        self.changed.frames = true;
        self.push_view_effects(effects);
    }

    // A native renderer only knows a line was pressable; the core re-plans the row to recover what the press means.
    pub fn press_line(&mut self, row: usize, line: usize) {
        if let Some(press) = self.view.lines(row).get(line).and_then(|line| line.press.clone()) {
            self.press(&press, row);
        }
    }

    pub fn frame_press_line(&mut self, task_id: &str, row: usize, line: usize) {
        let press = self.frames.get(task_id).and_then(|frame| frame.lines(row).get(line)?.press.clone());
        if let Some(press) = press {
            self.frame_press(task_id, &press, row);
        }
    }

    // Drained after every call. Folds whatever changed into one view update and one `Changed`.
    pub fn take_effects(&mut self) -> Vec<Effect> {
        self.settle();
        std::mem::take(&mut self.effects)
    }

    pub fn opened(&mut self) {
        self.conn.opened();
        self.pump();
    }

    pub fn received(&mut self, text: &str, now: f64) {
        self.now = now;
        self.conn.received(text);
        self.pump();
    }

    pub fn closed(&mut self, now: f64) {
        self.now = now;
        self.conn.closed(now);
        self.pump();
    }

    pub fn send_done(&mut self, id: u64, ok: bool) {
        self.conn.send_done(id, ok);
        self.pump();
    }

    pub fn tick(&mut self, now: f64) {
        self.now = now;
        self.conn.tick(now);
        let hints = self.publisher.tick(now);
        self.hint(hints);
        if self.hold.is_some_and(|hold| hold.expired(now)) {
            self.end_hold();
        }
        self.pump();
    }

    pub fn set_wall_clock(&mut self, now_ms: f64) {
        self.now_ms = now_ms;
    }

    pub fn resize(&mut self, metrics: Metrics) {
        if self.metrics != metrics {
            self.metrics = metrics;
            self.dirty = true;
        }
    }

    pub fn set_hide_thinking(&mut self, hide: bool) {
        if self.hide_thinking != hide {
            self.hide_thinking = hide;
            self.dirty = true;
        }
    }

    // The speaker lane of the main transcript: on with the peer agents it can name (`None` turns it off). The session's
    // own agent and the reader come from the attach frame, so the lane starts with the first one.
    pub fn set_speaker_lane(&mut self, agents: Option<Vec<CastAgent>>) {
        if self.speaker_lane != agents {
            self.speaker_lane = agents;
            self.dirty = true;
        }
    }

    pub fn set_speaker_color(&mut self, color: Option<(String, String)>) {
        self.changed.chrome = true;
        if self.speaker_color != color {
            self.speaker_color = color;
            self.dirty = true;
        }
    }

    pub fn speaker_hue(&self, info: &SessionInfo) -> u16 {
        match &self.speaker_color {
            Some((phase, color)) if info.agent.as_ref().is_some_and(|agent| agent.id == *phase) => crate::vm::face::hue(color) as u16,
            _ => agent_hue(info),
        }
    }

    fn cast(&self) -> Option<Cast> {
        let agents = self.speaker_lane.clone()?;
        let info = self.session_info()?;
        let you = self.attached.as_ref().and_then(|frame| author_of(frame.you.as_ref()));
        let self_name = info.agent.as_ref().map_or_else(|| "Agent".to_owned(), |agent| agent.name.clone());
        Some(Cast { self_name, self_hue: self.speaker_hue(info), you, agents, peer_names: peer_names_of(&self.state.items) })
    }

    pub fn set_navigation(&mut self, navigation: Navigation) {
        self.navigation = navigation;
    }

    // `conversation` is the one the mark's item count was taken in: the boundary only holds in that conversation, so
    // against any other attached one the recap starts from the top.
    pub fn set_recap(&mut self, boundary: Option<usize>, conversation: Option<u32>, since_ms: Option<f64>) {
        self.read_mark = boundary.map(|items| ReadMark { items, conversation, since_ms });
        if self.read_mark.is_none() {
            self.view.set_recap(None, since_ms);
        }
        self.dirty = true;
    }

    pub fn expand_everything(&mut self) {
        self.view.expand_everything();
        self.changed.transcript = true;
    }

    pub fn press(&mut self, press: &TermPress, row: usize) {
        let effects = self.view.press(press, row, self.navigation);
        self.changed.transcript = true;
        self.push_view_effects(effects);
    }

    fn push_view_effects(&mut self, effects: Vec<view::Effect>) {
        for effect in effects {
            match effect {
                view::Effect::FetchResult { call_id } => self.request(Pending::Result(call_id)),
                view::Effect::FetchShellOutput { shell_id } => self.request(Pending::ShellOutput(shell_id)),
                view::Effect::KillShell { shell_id } => self.request(Pending::Kill(shell_id)),
                view::Effect::OpenSubagent { task_id } => self.effects.push(Effect::OpenSubagent { task_id }),
                view::Effect::OpenShell { shell_id } => self.effects.push(Effect::OpenShell { shell_id }),
            }
        }
    }

    fn request(&mut self, pending: Pending) {
        let mut scoped = true;
        let mut generation = matches!(pending, Pending::Kill(_)).then(|| self.conversation()).flatten();
        let mut body = None;
        let (method, path) = match &pending {
            Pending::Result(call_id) => {
                let Some(seq) = self.result_seq(call_id) else {
                    return self.result_fetched(call_id, None);
                };
                ("GET", format!("/events/{seq}/result?toolUseId={}&imageRefs=1", encode_component(call_id)))
            }
            Pending::ShellOutput(id) => ("GET", format!("/shells/{}/output?view=text", encode_component(id))),
            Pending::Verify(id) => ("GET", format!("/shells/{}", encode_component(id))),
            Pending::Kill(id) => ("POST", format!("/shells/{}/kill", encode_component(id))),
            Pending::Catalog(_) => {
                scoped = false;
                ("GET", "/profiles".to_owned())
            }
            Pending::React(_, json, conversation, _) => {
                generation = Some(*conversation);
                body = Some(json.clone());
                ("PUT", "/reactions".to_owned())
            }
        };
        self.next_request += 1;
        self.requests.insert(self.next_request, pending);
        self.effects.push(Effect::Request { id: self.next_request, method, path, scoped, generation, body });
    }

    // A 404 on a shell means the gateway no longer knows it; any other failure leaves the row as it was, and a
    // failed result fetch lets a later press try again. Status 0 is a request that got no answer at all.
    pub fn responded(&mut self, id: u64, status: u16, body: &str) {
        let Some(pending) = self.requests.remove(&id) else { return };
        let ok = (200..300).contains(&status);
        match pending {
            Pending::Result(call_id) => {
                let text = if ok { tool_result_text(body) } else { None };
                self.result_fetched(&call_id, text.as_deref());
            }
            Pending::ShellOutput(shell_id) if ok => self.shell_output_fetched(&shell_id, body),
            Pending::ShellOutput(shell_id) | Pending::Verify(shell_id) if status == 404 => self.shell_verified(&shell_id, None),
            Pending::Verify(shell_id) | Pending::Kill(shell_id) if ok => match shell_record(body) {
                Some(shell) => self.shell_verified(&shell_id, Some(shell)),
                None => {
                    self.verifying.remove(&shell_id);
                }
            },
            Pending::Verify(shell_id) => {
                self.verifying.remove(&shell_id);
            }
            Pending::ShellOutput(_) | Pending::Kill(_) => {}
            Pending::Catalog(profile) if ok => self.catalog = profile_models(body, &profile),
            Pending::Catalog(_) if status == 404 => {}
            Pending::Catalog(_) => self.catalog_requested = false,
            Pending::React(_, _, _, epoch) => {
                let answer = if ok && epoch == self.marks_epoch { serde_json::from_str::<ReactionsFrame>(body).ok() } else { None };
                if let Some(frame) = answer
                    && self.conn.can_react()
                    && Some(frame.conversation) == self.conn.conversation()
                    && self.reactions.apply_answer(&frame)
                {
                    self.reactions_moved();
                }
            }
        }
    }

    fn result_seq(&self, call_id: &str) -> Option<i64> {
        let states = std::iter::once(&self.state).chain(self.buffer.as_ref());
        states.flat_map(|state| state.items.iter()).find_map(|item| match item {
            Item::ToolCall(call) if &*call.id == call_id => call.result.as_ref().and_then(|result| result.source_seq),
            _ => None,
        })
    }

    // `None` is a failed fetch: the row returns to its head and a later press may try again.
    pub fn result_fetched(&mut self, call_id: &str, text: Option<&str>) {
        match text {
            Some(text) => self.hydrate(|state| hydrate_tool_result(state, call_id, text)),
            None => {
                self.view.fetch_failed(call_id);
                self.changed.transcript = true;
                for frame in self.frames.values_mut() {
                    frame.fetch_failed(call_id);
                }
                self.changed.frames |= !self.frames.is_empty();
            }
        }
    }

    pub fn shell_output_fetched(&mut self, shell_id: &str, text: &str) {
        self.hydrate(|state| hydrate_shell_output(state, shell_id, text));
    }

    // `None` is the 404: the gateway no longer knows the shell, so the row stops claiming it runs.
    pub fn shell_verified(&mut self, shell_id: &str, shell: Option<Value>) {
        self.verifying.remove(shell_id);
        if let Some(open) = self.shells.get_mut(shell_id) {
            open.set_record(shell.clone().and_then(|shell| serde_json::from_value::<ShellInfo>(shell).ok()));
            self.changed.shells = true;
        }
        let shell = shell.map(Arc::new);
        self.hydrate(|state| hydrate_shell_row(state, shell_id, shell.clone()));
    }

    pub fn send(&mut self, text: String, attachment_ids: Vec<String>) {
        let hints = self.publisher.prompt_sent();
        self.hint(hints);
        self.act(|c| c.send(text, attachment_ids));
    }

    pub fn presence(&self) -> Option<LiveBarPresence> {
        live_bar_presence(self.room.viewers(), &self.room.typing(self.now), self.conn.presence_key())
    }

    pub fn presence_key(&self) -> Option<&str> {
        self.conn.presence_key()
    }

    // Whether this client may react here: a Claude or provider session whose gateway knows who this client is.
    pub fn reactions_allowed(&self) -> bool {
        self.conn.can_react()
    }

    // A row's targets and their groups, the last target the one a new reaction lands on (master's `RowReactions`).
    pub fn row_reactions(&self, row: usize) -> Vec<(ReactionTarget, Vec<ReactionGroup>)> {
        let Some(row) = self.view.row(row) else { return Vec::new() };
        let self_key = self.conn.presence_key();
        row_targets(row)
            .into_iter()
            .map(|target| {
                let groups = reaction_groups(self.reactions.marks(&target), self_key);
                (target, groups)
            })
            .collect()
    }

    // Adds or takes back this client's `emoji` on `target` (a row's last target is where a new one lands). False when
    // it cannot: reacting is not allowed here, the emoji is not one of the four, or the same set is still in flight.
    // A refusal (409 after an identity change, 429) changes nothing; the room's next frame says what is true.
    pub fn set_reaction(&mut self, target: &ReactionTarget, emoji: &str, present: bool) -> bool {
        let (Some(self_key), Some(conversation)) = (self.conn.presence_key(), self.conn.conversation()) else { return false };
        if !self.conn.can_react() || !REACTION_EMOJI.contains(&emoji) {
            return false;
        }
        let key = format!("{}\u{0}{}\u{0}{emoji}", target.kind, target.id);
        let epoch = self.marks_epoch;
        if self.requests.values().any(|pending| matches!(pending, Pending::React(k, _, _, e) if *k == key && *e == epoch)) {
            return false;
        }
        let json =
            serde_json::json!({"kind": target.kind, "id": target.id, "emoji": emoji, "present": present, "expectedSelfKey": self_key});
        self.request(Pending::React(key, json.to_string(), conversation, epoch));
        true
    }

    // A menu's emoji on a row: takes this client's mark back where the row's last target has it, else adds it there.
    pub fn toggle_reaction(&mut self, row: usize, emoji: &str) -> bool {
        let Some((target, _)) = self.row_reactions(row).pop() else { return false };
        self.toggle_target(&target, emoji)
    }

    // A menu entry's own target, as the menu named it: whether this client's mark is there is read now, not when the
    // menu opened, so a frame that landed in between is honoured. Refused when the menu came from another epoch.
    pub fn toggle_target_reaction(&mut self, epoch: u64, kind: &str, id: &str, emoji: &str) -> bool {
        if epoch != self.marks_epoch {
            return false;
        }
        let Some(kind) = target_kind(kind).filter(|_| valid_reaction_id(id)) else { return false };
        self.toggle_target(&ReactionTarget { kind, id: id.to_owned() }, emoji)
    }

    fn toggle_target(&mut self, target: &ReactionTarget, emoji: &str) -> bool {
        let groups = reaction_groups(self.reactions.marks(target), self.conn.presence_key());
        let mine = groups.iter().any(|group| group.emoji == emoji && group.mine);
        self.set_reaction(target, emoji, !mine)
    }

    // Moves on every attach and teardown: a menu offered before one may not act after it.
    pub fn menu_epoch(&self) -> u64 {
        self.marks_epoch
    }

    // A long-press on `row` as the host drew it: `None` when the row there is no longer the one under `key`.
    pub fn row_actions(&self, row: usize, key: &str) -> Option<RowActions> {
        let shown = self.view.row(row)?;
        if shown.key() != key {
            return None;
        }
        let menu = row_menu(shown, self.can_background_tasks());
        let react = self.row_reaction_menu(row);
        Some(RowActions {
            row,
            key: key.to_owned(),
            epoch: self.marks_epoch,
            copy: menu.copy_text,
            background: menu.background_call_id,
            react,
        })
    }

    // A menu's Run in Background, refused when the menu came from another epoch.
    pub fn background_from_menu(&mut self, epoch: u64, tool_use_id: String) -> bool {
        if epoch != self.marks_epoch {
            return false;
        }
        self.background_task(Some(tool_use_id));
        true
    }

    // A row menu's reactions, none where this client may not react or the row has no target.
    pub fn row_reaction_menu(&self, row: usize) -> Option<ReactionMenu> {
        if !self.reactions_allowed() {
            return None;
        }
        reaction_menu(self.row_reactions(row))
    }

    pub fn picture_version(&self) -> Option<i64> {
        self.room.picture_version()
    }

    pub fn set_focused(&mut self, focused: bool, now: f64) {
        self.now = now;
        self.focused = focused;
        self.sync_presence();
        self.pump();
    }

    pub fn draft_changed(&mut self, text: &str, shell_mode: bool, now: f64) {
        self.now = now;
        let Some(length) = self.draft.update(text, shell_mode, true) else { return };
        let hints = self.publisher.draft(length, self.now);
        self.hint(hints);
        self.pump();
    }

    pub fn draft_gone(&mut self, now: f64) {
        self.now = now;
        let Some(length) = self.draft.dispose() else { return };
        let hints = self.publisher.draft(length, self.now);
        self.hint(hints);
        self.pump();
    }

    fn sync_presence(&mut self) {
        let hints = self.publisher.update(self.conn.presence_key().is_some(), self.focused, self.now);
        self.hint(hints);
    }

    fn hint(&mut self, hints: Vec<Hint>) {
        for hint in hints {
            match hint {
                Hint::Viewing(focused) => self.conn.set_viewing(focused),
                Hint::Typing(length) => self.conn.typing(length),
            }
        }
    }

    pub fn approve(&mut self, request_id: String, updated_input: Option<Map<String, Value>>) {
        self.act(|c| c.approve(request_id, updated_input));
    }

    pub fn deny(&mut self, request_id: String, message: Option<String>, interrupt: Option<bool>) {
        self.act(|c| c.deny(request_id, message, interrupt));
    }

    pub fn answer(&mut self, request_id: String, selections: &[Selection]) {
        let Some(request) = self.state.pending_approvals.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(request_id.as_str()))
        else {
            return;
        };
        let Some(Prompt { body: PromptBody::Question { questions, .. }, .. }) = prompt_for(request, 1) else {
            return;
        };
        let updated = answered_input(request.get("input").unwrap_or(&Value::Null), &questions, selections);
        self.approve(request_id, Some(updated));
    }

    // Run on a shell_propose card: an emptied command runs nothing, an unchanged one rides on a bare allow.
    pub fn run_proposal(&mut self, request_id: String, command: &str, stdin: &str) {
        let Some(request) = self.state.pending_approvals.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(request_id.as_str()))
        else {
            return;
        };
        let Some(ShellRequest::Propose { command: proposed, .. }) = shell_proposal_of(request) else {
            return;
        };
        if command.trim().is_empty() {
            return;
        }
        let updated = shell_proposal_input(&proposed, command, stdin);
        self.approve(request_id, updated);
    }

    pub fn dismiss_question(&mut self, request_id: String) {
        self.deny(request_id, Some("Question dismissed by user".into()), None);
    }

    pub fn interrupt(&mut self) {
        self.act(SessionConnection::interrupt);
    }

    pub fn clear_context(&mut self) {
        self.act(SessionConnection::clear_context);
    }

    // Sleep stays off until the session answers: the next event either moves the status or puts the engine asleep.
    pub fn sleep(&mut self) {
        self.sleep_sent_at = Some(self.state.last_seq);
        self.act(SessionConnection::sleep);
    }

    pub fn background_task(&mut self, tool_use_id: Option<String>) {
        self.act(|c| c.background_task(tool_use_id));
    }

    pub fn run_shell(&mut self, command: String) {
        self.act(|c| c.run_shell(command));
    }

    // Opening a screen subscribes this socket to the PTY; the `shell_attached` answer and every `shell_output`
    // after it land in the shell's emulator inside the core, never on the platform.
    pub fn open_shell(&mut self, shell_id: &str, shell: Option<ShellInfo>, cols: u32, rows: u32) {
        self.shells.entry(shell_id.to_owned()).or_insert_with(|| ShellSession::new(shell_id.to_owned(), shell, cols, rows));
        self.shell_act(shell_id, ShellSession::start);
        self.changed.shells = true;
        self.pump();
    }

    pub fn close_shell(&mut self, shell_id: &str) {
        self.shell_act(shell_id, ShellSession::stop);
        if self.shells.remove(shell_id).is_some() {
            self.changed.shells = true;
        }
        self.pump();
    }

    pub fn shell_resize(&mut self, shell_id: &str, cols: u32, rows: u32) {
        self.shell_act(shell_id, |shell| shell.resize(cols, rows));
        self.pump();
    }

    pub fn shell_key(&mut self, shell_id: &str, key: VtKey) {
        self.shell_act(shell_id, |shell| {
            shell.follow();
            shell.key(key)
        });
        self.pump();
    }

    // Scrolling is a view change only: no frame goes out, the platform re-reads the window after it.
    pub fn shell_scroll(&mut self, shell_id: &str, lines: i64) {
        if let Some(shell) = self.shells.get_mut(shell_id) {
            shell.scroll(lines);
        }
    }

    pub fn shell_text(&mut self, shell_id: &str, text: &str) {
        self.shell_act(shell_id, |shell| {
            shell.follow();
            shell.text(text)
        });
        self.pump();
    }

    pub fn shell_paste(&mut self, shell_id: &str, text: &str) {
        self.shell_act(shell_id, |shell| {
            shell.follow();
            shell.paste(text)
        });
        self.pump();
    }

    pub fn kill_shell(&mut self, shell_id: &str) {
        self.request(Pending::Kill(shell_id.to_owned()));
    }

    pub fn set_permission_mode(&mut self, mode: PermissionMode) {
        self.act(|c| c.set_permission_mode(mode));
    }

    pub fn set_model(&mut self, model: Option<String>) {
        self.act(|c| c.set_model(model));
    }

    pub fn set_effort(&mut self, effort: Option<String>) {
        self.act(|c| c.set_effort(effort));
    }

    pub fn close_session(&mut self) {
        self.act(SessionConnection::close_session);
    }

    pub fn reconnect_now(&mut self) {
        self.act(SessionConnection::reconnect_now);
    }

    pub fn detach(&mut self) {
        self.act(SessionConnection::detach);
        self.end_hold();
    }

    fn act(&mut self, action: impl FnOnce(&mut SessionConnection)) {
        action(&mut self.conn);
        self.pump();
    }

    // Never pumps: it also runs inside `signal`, whose caller is already pumping.
    fn shell_act(&mut self, shell_id: &str, action: impl FnOnce(&mut ShellSession) -> Option<ShellAction>) {
        let Some(shell) = self.shells.get_mut(shell_id) else { return };
        let before = shell.revision();
        let action = action(shell);
        self.changed.shells |= shell.revision() != before;
        let Some(action) = action else { return };
        let id = shell_id.to_owned();
        match action {
            ShellAction::Attach { cols, rows } => self.conn.attach_shell(id, cols, rows),
            ShellAction::Write(data) => self.conn.write_shell(&id, &data),
            ShellAction::Resize { cols, rows } => self.conn.resize_shell(id, cols, rows),
            ShellAction::Detach => self.conn.detach_shell(id),
        }
    }

    fn hydrate(&mut self, apply: impl Fn(&mut TranscriptState) -> bool) {
        self.dirty |= apply(&mut self.state);
        if let Some(buffer) = &mut self.buffer {
            apply(buffer);
        }
    }

    // Loops because a signal can act on the connection again (a stale attach resyncs it).
    fn pump(&mut self) {
        loop {
            let effects = self.conn.take_effects();
            let signals = self.conn.take_signals();
            if effects.is_empty() && signals.is_empty() {
                return;
            }
            for effect in effects {
                match effect {
                    connection::Effect::Open { after_seq } => self.effects.push(Effect::Open { after_seq }),
                    connection::Effect::Send { id, text } => self.effects.push(Effect::Send { id, text }),
                    connection::Effect::Close => self.effects.push(Effect::Close),
                    connection::Effect::WakeAt(_) => {}
                }
            }
            for signal in signals {
                self.signal(signal);
            }
            self.sync_presence();
        }
    }

    fn signal(&mut self, signal: Signal) {
        match signal {
            Signal::Attached(frame) => {
                self.room.set(None, self.now);
                self.attach(frame);
            }
            Signal::Event(event) => self.event(event),
            Signal::Presence(frame) => {
                if frame.is_none() {
                    self.clear_reactions();
                }
                self.room.set(frame.map(|frame| *frame), self.now)
            }
            Signal::Reactions(frame) => {
                if self.reactions.apply(&frame) {
                    self.reactions_moved();
                }
            }
            Signal::ConnectionChange(open) => {
                self.live_after = None;
                if !open {
                    self.room.set(None, self.now);
                    self.clear_reactions();
                }
                self.set_connection(if open { ConnectionState::Live } else { ConnectionState::Reconnecting });
                if open {
                    let ids: Vec<String> = self.shells.keys().cloned().collect();
                    for id in ids {
                        self.shell_act(&id, |shell| shell.reconnected());
                    }
                }
            }
            Signal::ReconnectAttempt(attempts) => {
                let down = attempts >= OFFLINE_AFTER_ATTEMPTS;
                self.set_connection(match (self.conn.ever_connected(), down) {
                    (true, true) => ConnectionState::Offline,
                    (true, false) => ConnectionState::Reconnecting,
                    (false, true) => ConnectionState::Unreachable,
                    (false, false) => ConnectionState::Connecting,
                });
            }
            Signal::ProtocolError(message) => {
                self.protocol_error = Some(message);
                self.changed.chrome = true;
            }
            Signal::ProtocolMismatch { server_version } => {
                self.protocol_mismatch = Some(server_version);
                self.changed.chrome = true;
            }
            Signal::ShellAttached(frame) => self.shell_act(&frame.shell_id, |shell| shell.attached(&frame)),
            Signal::ShellOutput { shell_id, data } => self.shell_act(&shell_id, |shell| shell.output(&data)),
            Signal::ShellDetached { shell_id, reason } => {
                if self.shells.contains_key(&shell_id) {
                    self.shell_act(&shell_id, |shell| {
                        shell.detached(reason);
                        None
                    });
                    self.verify(shell_id);
                }
            }
            Signal::Undelivered(prompt) => {
                self.undelivered.push(prompt);
                self.changed.chrome = true;
            }
            Signal::Finished => {
                self.clear_reactions();
                self.finished = true;
                self.changed.chrome = true;
            }
        }
    }

    // Every teardown and attach: the sets in flight belong to the marks before it.
    fn clear_reactions(&mut self) {
        self.marks_epoch += 1;
        if self.reactions.clear() {
            self.reactions_moved();
        }
    }

    fn reactions_moved(&mut self) {
        self.reactions_seq += 1;
        self.dirty = true;
    }

    fn set_connection(&mut self, state: ConnectionState) {
        if self.connection != state {
            self.connection = state;
            self.changed.chrome = true;
        }
    }

    // A gateway whose log restarted (a dormant wake) or was replaced answers a resume with a seq this client never
    // saw; the held transcript then belongs to another log and is dropped for a replay from zero.
    fn stale(&self, frame: &AttachedFrame) -> bool {
        let held = self.buffer.as_ref().unwrap_or(&self.state);
        if frame.replaying_from == 0 || held.last_seq == 0 {
            return false;
        }
        if frame.session.last_seq < held.last_seq {
            return true;
        }
        let held = held.session.as_deref();
        let epoch = held.and_then(|session| session.epoch);
        if frame.session.epoch.is_some() && epoch.is_some() && frame.session.epoch != epoch {
            return true;
        }
        held.is_some_and(|session| session.created_at != frame.session.created_at)
    }

    fn attach(&mut self, frame: Box<AttachedFrame>) {
        if self.stale(&frame) {
            self.end_hold();
            self.state = TranscriptState::default();
            self.seq_index = TranscriptSeqIndex::new();
            self.verifying.clear();
            self.dirty = true;
            self.conn.resync();
            return;
        }
        self.end_hold();
        seed_from_session_info(&mut self.state, &frame.session);
        self.dirty = true;
        self.changed.chrome = true;
        let resumed = std::mem::take(&mut self.resumed);
        let target = initial_replay_target(frame.replaying_from, frame.session.last_seq)
            .or_else(|| (resumed && frame.session.last_seq > self.state.last_seq).then_some(frame.session.last_seq));
        if let Some(target) = target {
            let hold = ReplayHold::new(target, self.state.last_seq, self.now);
            if !hold.landed() {
                self.hold = Some(hold);
                self.progress = Some((hold.seq, hold.target));
                self.progress_published_at = self.now;
                self.changed.progress = true;
            }
        }
        if self.hold.is_none() && self.progress.take().is_some() {
            self.changed.progress = true;
        }
        if !self.catalog_requested
            && let Some(profile) = frame.session.profile.clone()
        {
            self.catalog_requested = true;
            self.request(Pending::Catalog(profile));
        }
        self.activity = frame.session.activity.clone();
        self.clear_reactions();
        if let Some(reactions) = &frame.reactions
            && self.reactions.apply(reactions)
        {
            self.reactions_moved();
        }
        if self.attached.as_ref().is_some_and(|previous| previous.session.conversation != frame.session.conversation) {
            self.celebrated_tools.clear();
        }
        self.live_after = Some(frame.session.last_seq);
        self.attached = Some(frame);
    }

    fn event(&mut self, event: Event) {
        if self.live_after.is_some_and(|last| event.seq > last) {
            crate::vm::agent_status::fold_activity(&mut self.activity, &event);
            if self.focused
                && self.history.is_none()
                && let Body::PermissionResolved { request_id, behavior, author: Some(author) } = &event.body
                && behavior.as_deref() == Some("allow")
                && let Some(tool) = crate::transcript::pending_tool_use_id(self.buffer.as_ref().unwrap_or(&self.state), request_id)
                && let Some(person) = author_of(Some(author))
                && self.celebrated_tools.insert(tool.to_owned())
            {
                self.changed.fresh_allows.push(crate::vm::face::person_hue(Some(&person)));
            }
        }
        match &event.body {
            Body::UserMessage(message) if message.replay => {
                if let Some(id) = running_shell(message.shell.as_deref()) {
                    self.verify(id);
                }
            }
            Body::SystemInit { model, .. } if self.init_model.is_none() => self.init_model = Some(model.clone()),
            _ => {}
        }
        let seq = event.seq;
        let Some(mut hold) = self.hold else {
            apply_event(&mut self.state, event);
            self.seq_index.observe(seq, &self.state.items);
            self.dirty = true;
            return;
        };
        if self.buffer.is_none() {
            self.buffer = Some(self.state.clone());
        }
        let buffer = self.buffer.as_mut().expect("buffer");
        apply_event(buffer, event);
        self.seq_index.observe(seq, &buffer.items);
        hold.advance(buffer.last_seq, self.now);
        self.hold = Some(hold);
        if hold.landed() {
            self.end_hold();
        } else if self.now - self.progress_published_at >= PROGRESS_INTERVAL_SECONDS {
            self.progress_published_at = self.now;
            self.progress = Some((hold.seq, hold.target));
            self.changed.progress = true;
        }
    }

    // Every exit goes through here (the stated seq, the stall backstop, a detach, a new attach): a buffer left
    // unpublished is a transcript that silently lost its history.
    fn end_hold(&mut self) {
        if self.hold.take().is_some() {
            self.progress = None;
            self.changed.progress = true;
        }
        let Some(buffer) = self.buffer.take() else { return };
        self.state = buffer;
        self.dirty = true;
        self.changed.chrome = true;
        let running: Vec<String> = self
            .state
            .items
            .iter()
            .filter_map(|item| match item {
                Item::Shell(shell) => running_shell(Some(&shell.shell)),
                _ => None,
            })
            .collect();
        for id in running {
            self.verify(id);
        }
    }

    fn verify(&mut self, shell_id: String) {
        if self.verifying.insert(shell_id.clone()) {
            self.request(Pending::Verify(shell_id));
        }
    }

    fn update_view(&mut self) {
        if let Some(mark) = self.read_mark {
            let attached = self.session_info().and_then(|info| info.conversation).map(|n| n as f64);
            let items = catch_up_items(mark.items as f64, mark.conversation.map(f64::from), attached);
            self.view.set_recap(Some(items as usize), mark.since_ms);
        }
        let live = live_thought_ids(self.state.status, &self.state.items);
        self.changed.transcript |= self.view.set_cast(self.cast());
        self.changed.transcript |= self.view.set_live_thoughts(live.clone());
        self.changed.transcript |= self.view.set_reactions(&self.reactions, self.conn.presence_key());
        let changed = self.view.update(Update {
            items: &self.state.items,
            metrics: self.metrics,
            pending_approvals: self.state.pending_approvals.len(),
            frame_task: None,
            hide_thinking: self.hide_thinking,
            now_ms: self.now_ms,
        });
        self.changed.transcript |= changed;
        let mut frames = std::mem::take(&mut self.frames);
        for (task_id, frame) in &mut frames {
            self.changed.frames |= frame.set_live_thoughts(live.clone());
            self.changed.frames |= self.fold_frame(task_id, frame);
        }
        self.frames = frames;
    }

    fn fold_frame(&self, task_id: &str, frame: &mut TranscriptView) -> bool {
        let items = subagent_items(&self.state.items, task_id);
        let task = subagent_task(&self.state.items, task_id);
        frame.update(Update {
            items: &items,
            metrics: self.metrics,
            pending_approvals: self.state.pending_approvals.len(),
            frame_task: task.as_deref(),
            hide_thinking: self.hide_thinking,
            now_ms: self.now_ms,
        })
    }

    fn settle(&mut self) {
        if std::mem::take(&mut self.dirty) {
            self.update_view();
        }
        let chrome = self.chrome();
        if chrome != self.published_chrome {
            self.published_chrome = chrome;
            self.changed.chrome = true;
        }
        let usage = UsageMark::of(&self.state);
        if usage != self.published_usage {
            self.published_usage = usage;
            self.changed.chrome = true;
        }
        let lists = self.lists_mark();
        if lists != self.published_lists {
            self.published_lists = lists;
            self.changed.chrome = true;
        }
        let pickers = (self.model_picker(), self.mode_picker());
        if pickers != self.published_pickers {
            self.published_pickers = pickers;
            self.changed.chrome = true;
        }
        if self.state.questions != self.published_questions {
            self.published_questions.clone_from(&self.state.questions);
            self.changed.prompt = true;
        }
        let prompt = self.prompt();
        if prompt != self.published_prompt {
            self.published_prompt = prompt;
            self.changed.prompt = true;
        }
        // The call can land after its request (another batch): the card's asked time follows it.
        let asked_at = self.prompt_asked_at();
        if asked_at != self.published_asked_at {
            self.published_asked_at = asked_at;
            self.changed.prompt = true;
        }
        let presence = self.presence();
        if presence != self.published_presence {
            self.published_presence = presence;
            self.changed.presence = true;
        }
        let reactions = (self.reactions_allowed(), self.conn.presence_key().map(str::to_owned), self.reactions_seq);
        if reactions != self.published_reactions {
            self.published_reactions = reactions;
            self.changed.reactions = true;
        }
        // Apart from the bar: a solo viewer has none, yet a past author's picture can still change.
        let picture_version = self.picture_version();
        if picture_version != self.published_picture_version {
            self.published_picture_version = picture_version;
            self.changed.presence = true;
        }
        let wake = [self.conn.wake_at(), self.hold.map(|hold| hold.deadline()), self.publisher.wake_at(), self.room.wake_at(self.now)]
            .into_iter()
            .flatten()
            .reduce(f64::min);
        if wake != self.wake {
            self.wake = wake;
            if let Some(at) = wake {
                self.effects.push(Effect::WakeAt(at));
            }
        }
        let changed = std::mem::take(&mut self.changed);
        if changed != Changed::default() {
            self.effects.push(Effect::Changed(changed));
        }
    }
}

// The models a profile's catalog lists, from `GET /profiles`; a 404 or an unknown shape is no catalog.
// What the meters read, so a context or rate-limit event that draws no row still tells the platform to re-read them.
#[derive(Debug, Clone, PartialEq, Default)]
struct UsageMark {
    context: Option<(i64, i64, u64)>,
    limits: (usize, Option<u64>),
    cost: (u64, Option<u64>),
    plan: Option<String>,
}

impl UsageMark {
    fn of(state: &TranscriptState) -> Self {
        UsageMark {
            context: state.context_usage.as_ref().map(|c| (c.total_tokens, c.max_tokens, c.percentage.to_bits())),
            limits: (state.rate_limits.len(), state.rate_limits_updated_at.map(f64::to_bits)),
            cost: (state.total_cost_usd.to_bits(), state.cost_usd.map(f64::to_bits)),
            plan: state.subscription_type.clone(),
        }
    }
}

fn profile_models(body: &str, profile: &str) -> Vec<ModelOption> {
    let Ok(answer) = serde_json::from_str::<Value>(body) else { return Vec::new() };
    let profiles = answer.get("profiles").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let models =
        profiles.iter().find(|row| row.get("name").and_then(Value::as_str) == Some(profile)).and_then(|row| row.get("models")?.as_array());
    models.map(|rows| rows.iter().filter_map(|row| serde_json::from_value(row.clone()).ok()).collect()).unwrap_or_default()
}

fn running_shell(shell: Option<&Value>) -> Option<String> {
    let shell = shell?;
    (shell.get("status").and_then(Value::as_str) == Some("running")).then(|| shell.get("id")?.as_str().map(str::to_owned))?
}
