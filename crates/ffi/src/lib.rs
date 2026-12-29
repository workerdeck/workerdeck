// The native apps' one door into the core: UniFFI records for commands and effects, versioned byte buffers
// (`wd_native::snapshot`) for everything a renderer draws. The platform drives one `Session` from one thread; the
// mutex only makes the object `Sync` for UniFFI.
use std::sync::{Arc, Mutex, MutexGuard};
use wd_native::controller::live::{self, LiveSession};
use wd_native::controller::transcript::Navigation;
use wd_native::controller::viewport::Viewport;
use wd_native::planner;
use wd_native::rest::{PermissionMode, ShellInfo};
use wd_native::snapshot;
use wd_native::vt::VtKey;

mod bookmarks;
mod composer;
mod conversations;
mod create_form;
mod extras;
mod face;
mod files;
mod goal;
mod list;
mod pickers;
mod presence;
mod prompt;
mod rest;
mod scrubber;
mod transcripts;
mod usage;
pub use bookmarks::{Bookmarks, RowMenu};
pub use composer::Composer;
pub use conversations::{
    ConversationItem, ConversationNotice, DiscardConfirmation, PastAgent, PastKind, PastView, SessionAddress, address_of,
    conversation_notice, delete_agent_message, delete_agent_title, discard_confirmation, new_conversation_hint, past_agents,
    session_conversations, uncertain_prompt_conversation,
};
pub use create_form::{CreateForm, CreateFormFields, CreateFormState, FormLead, FormProfile};
pub use extras::{
    Fact, McpSection, McpServerDetail, McpServerRow, McpServers, McpStatus, McpToolDetail, McpToolRow, SessionExtras, SkillRow,
    SkillSection, session_extras, session_extras_unknown, skill_sections,
};
pub use face::{
    FaceClip, FaceDrawing, FaceGroup, FaceMotion, FaceMotionKind, FaceMotionTable, FaceOp, FacePath, FaceRect, FaceSeg, FaceSpec,
    FaceState, FaceStroke, face_drawing, face_motion_tables,
};
pub use files::{
    HostEntry, HostEntryKind, HostFileContent, HostFileEditor, HostFileState, HostFiles, HostFilesAvailability, HostListing, HostRoot,
};
pub use list::{
    CastPeer, DragFrame, FleetRetry, ListChip, ListDragTarget, ListDrop, ListError, ListFacet, ListFilter, ListGroup, ListRow, ListSortBy,
    Mark, NewAgentSeed, ReasonChip, RowState, SessionList, SiblingMove, StepFold, StepKind,
};
pub use pickers::{ModePicker, ModeRow, ModelPicker, PickerRow};
pub use presence::{LiveBarPresence, PresencePerson, PresenceTypist};
pub use prompt::{ChoiceKey, Prompt, PromptCard, PromptChoice, PromptKind, Question, QuestionOption, Selection};
pub use rest::*;
pub use scrubber::{Rail, ScrubBand, ScrubCluster, ScrubMark, ScrubPeek, ScrubPeekLine};
pub use usage::{ContextSlice, ContextView, CostModelRow, CostView, SessionUsageView, Severity, SpendView, UsageWindowView};

uniffi::setup_scaffolding!();

#[derive(Debug, Clone, Copy, uniffi::Record)]
pub struct Metrics {
    pub cell: f64,
    pub line: f64,
    pub width: f64,
    pub font_size: f64,
}

impl From<Metrics> for planner::Metrics {
    fn from(m: Metrics) -> Self {
        planner::Metrics { cell: m.cell, line: m.line, width: m.width, font_size: m.font_size }
    }
}

// A peer agent the speaker lane can name: its hue is `agent_hue` of its listed session.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CastAgent {
    pub session_id: String,
    pub name: String,
    pub hue: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum ConnectionState {
    Connecting,
    Live,
    Reconnecting,
    Offline,
    Unreachable,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Changed {
    pub transcript: bool,
    pub chrome: bool,
    pub progress: bool,
    pub shells: bool,
    pub frames: bool,
    pub prompt: bool,
    pub presence: bool,
    pub fresh_allows: Vec<u16>,
    // The marks under rows, whether this client may react, or who it reacts as.
    pub reactions: bool,
}

#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum Effect {
    Open { after_seq: i64 },
    Send { id: u64, text: String },
    Close,
    WakeAt { at: f64 },
    // `generation`, when set, goes out as `generation_header()`.
    // `body`, when set, is JSON.
    Request { id: u64, method: String, path: String, scoped: bool, generation: Option<i64>, body: Option<String> },
    OpenSubagent { task_id: String },
    OpenShell { shell_id: String },
    Changed { changed: Changed },
}

impl From<live::Effect> for Effect {
    fn from(effect: live::Effect) -> Self {
        match effect {
            live::Effect::Open { after_seq } => Effect::Open { after_seq },
            live::Effect::Send { id, text } => Effect::Send { id, text },
            live::Effect::Close => Effect::Close,
            live::Effect::WakeAt(at) => Effect::WakeAt { at },
            live::Effect::Request { id, method, path, scoped, generation, body } => {
                Effect::Request { id, method: method.to_owned(), path, scoped, generation, body }
            }
            live::Effect::OpenSubagent { task_id } => Effect::OpenSubagent { task_id },
            live::Effect::OpenShell { shell_id } => Effect::OpenShell { shell_id },
            live::Effect::Changed(c) => Effect::Changed {
                changed: Changed {
                    transcript: c.transcript,
                    chrome: c.chrome,
                    progress: c.progress,
                    shells: c.shells,
                    frames: c.frames,
                    prompt: c.prompt,
                    presence: c.presence,
                    fresh_allows: c.fresh_allows,
                    reactions: c.reactions,
                },
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Mode {
    Default,
    AcceptEdits,
    BypassPermissions,
    Plan,
    DontAsk,
    Auto,
}

impl From<Mode> for PermissionMode {
    fn from(mode: Mode) -> Self {
        match mode {
            Mode::Default => PermissionMode::Default,
            Mode::AcceptEdits => PermissionMode::AcceptEdits,
            Mode::BypassPermissions => PermissionMode::BypassPermissions,
            Mode::Plan => PermissionMode::Plan,
            Mode::DontAsk => PermissionMode::DontAsk,
            Mode::Auto => PermissionMode::Auto,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum Key {
    Char { text: String },
    Enter,
    Tab,
    Backspace,
    Escape,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    PageUp,
    PageDown,
    Delete,
    Function { n: u8 },
    Control { text: String },
}

impl Key {
    fn vt(&self) -> Option<VtKey> {
        Some(match self {
            Key::Char { text } => VtKey::Char(text.chars().next()?),
            Key::Enter => VtKey::Enter,
            Key::Tab => VtKey::Tab,
            Key::Backspace => VtKey::Backspace,
            Key::Escape => VtKey::Escape,
            Key::Up => VtKey::Up,
            Key::Down => VtKey::Down,
            Key::Left => VtKey::Left,
            Key::Right => VtKey::Right,
            Key::Home => VtKey::Home,
            Key::End => VtKey::End,
            Key::PageUp => VtKey::PageUp,
            Key::PageDown => VtKey::PageDown,
            Key::Delete => VtKey::Delete,
            Key::Function { n } => VtKey::Function(*n),
            Key::Control { text } => VtKey::Control(text.chars().next()?),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct ReplayProgress {
    pub seq: i64,
    pub target: i64,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct LiveStatus {
    pub question_count: u32,
    pub state: String,
    pub text: String,
    pub since: Option<f64>,
    pub hue: u16,
    pub face: Option<face::FaceSpec>,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct SessionChrome {
    pub live: Option<LiveStatus>,
    pub status: String,
    pub status_label: String,
    pub busy: bool,
    pub enabled: bool,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub model_label: Option<String>,
    pub permission_mode: Option<String>,
    pub mode_label: Option<String>,
    pub can_run_shell: bool,
    pub can_new_conversation: bool,
    pub queued: u32,
    pub can_sleep: bool,
    pub send_now_at: Option<i64>,
    pub cwd: Option<String>,
    pub attachment_kinds: Vec<String>,
    pub historical: bool,
    // The conversation this screen attached to: the token every mutating call for the session carries.
    pub conversation: Option<i64>,
    pub agent_id: Option<String>,
    pub agent_name: Option<String>,
    pub new_conversation_blocked: Option<String>,
    // `None` when the engine has no goals; `pause`/`budget` gate Pause/Resume and the dialog's budget box.
    pub goals: Option<goal::GoalCapabilities>,
    pub goal: Option<goal::GoalView>,
}

impl From<wd_native::vm::session_chrome::SessionChrome> for SessionChrome {
    fn from(c: wd_native::vm::session_chrome::SessionChrome) -> Self {
        Self {
            live: None,
            status: c.status,
            status_label: c.status_label,
            busy: c.busy,
            enabled: c.enabled,
            model: c.model,
            effort: c.effort,
            model_label: c.model_label,
            permission_mode: c.permission_mode,
            mode_label: c.mode_label,
            can_run_shell: c.can_run_shell,
            can_new_conversation: c.can_new_conversation,
            queued: c.queued,
            can_sleep: c.can_sleep,
            send_now_at: c.send_now_at,
            cwd: c.cwd,
            attachment_kinds: c.attachment_kinds,
            historical: c.historical,
            conversation: c.conversation,
            agent_id: c.agent_id,
            agent_name: c.agent_name,
            new_conversation_blocked: c.new_conversation_blocked,
            goals: c.goals.map(Into::into),
            goal: c.goal.map(Into::into),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SeenCounts {
    pub item_count: u32,
    pub conversation: Option<u32>,
    pub activity: Option<u32>,
    pub prose: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CatchUp {
    pub count: u32,
    pub row: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SlashCommand {
    pub name: String,
    pub description: Option<String>,
    pub argument_hint: Option<String>,
    pub aliases: Vec<String>,
}

impl From<wd_native::vm::composer_lists::SlashCommand> for SlashCommand {
    fn from(c: wd_native::vm::composer_lists::SlashCommand) -> Self {
        Self { name: c.name, description: c.description, argument_hint: c.argument_hint, aliases: c.aliases }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Skill {
    pub name: String,
    pub description: Option<String>,
    pub short_description: Option<String>,
    pub display_name: Option<String>,
    pub default_prompt: Option<String>,
    pub scope: Option<String>,
    pub enabled: bool,
}

impl From<wd_native::vm::composer_lists::Skill> for Skill {
    fn from(s: wd_native::vm::composer_lists::Skill) -> Self {
        Self {
            name: s.name,
            description: s.description,
            short_description: s.short_description,
            display_name: s.display_name,
            default_prompt: s.default_prompt,
            scope: s.scope,
            enabled: s.enabled,
        }
    }
}

// The sub-agent takeover's line above its frame. `text` is `None` when the transcript has no such task: the frame then
// says so rather than guess, and never closes itself.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct FrameStrip {
    pub name: String,
    pub glyph: String,
    pub text: Option<String>,
    pub busy: bool,
    pub failed: bool,
}

#[derive(uniffi::Object)]
pub struct Session {
    cache_key: Mutex<Option<String>>,
    inner: Mutex<LiveSession>,
    viewport: Mutex<Viewport>,
    frame_viewport: Mutex<Viewport>,
    profiles: Mutex<Option<Vec<serde_json::Value>>>,
}

impl Session {
    fn live(&self) -> MutexGuard<'_, LiveSession> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    // Every input hands back what it caused, so a host never pays a second crossing to drain, and never forgets to.
    fn act(&self, action: impl FnOnce(&mut LiveSession)) -> Vec<Effect> {
        let mut live = self.live();
        action(&mut live);
        live.take_effects().into_iter().map(Effect::from).collect()
    }
}

fn parse<T: serde::de::DeserializeOwned>(json: Option<String>) -> Option<T> {
    serde_json::from_str(&json?).ok()
}

impl Session {
    fn keep(&self) {
        let Some(key) = self.cache_key.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take() else { return };
        if let Some(snapshot) = self.live().snapshot() {
            transcripts::keep(key, snapshot);
        }
    }

    pub fn questions(&self) -> Vec<wd_native::vm::prompt::ParkedQuestion> {
        self.live().state().questions.clone()
    }

    // A long-press menu for a host that builds it in Rust (`LiveSession::row_actions`).
    pub fn row_actions(&self, row: u32, key: &str) -> Option<wd_native::vm::reactions::RowActions> {
        self.live().row_actions(row as usize, key)
    }

    // A plan prompt's markdown as plain rows (gutter and text) for a host that draws it as text, not as a snapshot.
    pub fn prompt_plan_rows(&self) -> Vec<String> {
        self.live().prompt_plan_lines().into_iter().map(|line| format!("{}{}", line.gutter, line.text)).collect()
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.keep();
    }
}

#[uniffi::export]
impl Session {
    #[uniffi::constructor]
    // `history`: a past conversation's n, shown read-only over `socket_url(.., Some(n))`; None is the current one.
    // `cache_key` names the session across opens (gateway and session id): its transcript is kept when this Session is
    // dropped, and a later Session with the same key starts from it.
    pub fn new(
        after_seq: i64,
        reconnect: bool,
        nonce: String,
        metrics: Metrics,
        history: Option<i64>,
        cache_key: Option<String>,
    ) -> Arc<Self> {
        let cache_key = cache_key.filter(|_| history.is_none());
        let live = match cache_key.as_deref().and_then(transcripts::take) {
            Some(snapshot) => LiveSession::resume(snapshot, reconnect, nonce, metrics.into()),
            None => LiveSession::new(after_seq, reconnect, nonce, metrics.into(), history),
        };
        Arc::new(Session {
            cache_key: Mutex::new(cache_key),
            inner: Mutex::new(live),
            viewport: Mutex::new(Viewport::default()),
            frame_viewport: Mutex::new(Viewport::default()),
            profiles: Mutex::new(None),
        })
    }

    pub fn take_effects(&self) -> Vec<Effect> {
        self.live().take_effects().into_iter().map(Effect::from).collect()
    }

    // The screen left: keeps the transcript for the next open now, not whenever the host's runtime drops this object.
    pub fn park(&self) {
        self.keep();
    }

    pub fn opened(&self) -> Vec<Effect> {
        self.act(|live| live.opened())
    }

    pub fn received(&self, text: String, now: f64) -> Vec<Effect> {
        self.act(|live| live.received(&text, now))
    }

    // Frames that arrived together, newline-separated: one crossing instead of one per frame during a replay.
    pub fn received_batch(&self, frames: String, now: f64) -> Vec<Effect> {
        self.act(|live| {
            for frame in frames.split('\n').filter(|frame| !frame.is_empty()) {
                live.received(frame, now);
            }
        })
    }

    pub fn closed(&self, now: f64) -> Vec<Effect> {
        self.act(|live| live.closed(now))
    }

    pub fn send_done(&self, id: u64, ok: bool) -> Vec<Effect> {
        self.act(|live| live.send_done(id, ok))
    }

    pub fn tick(&self, now: f64) -> Vec<Effect> {
        self.act(|live| live.tick(now))
    }

    pub fn set_wall_clock(&self, now_ms: f64) -> Vec<Effect> {
        self.act(|live| live.set_wall_clock(now_ms))
    }

    pub fn resize(&self, metrics: Metrics) -> Vec<Effect> {
        self.act(|live| live.resize(metrics.into()))
    }

    pub fn set_hide_thinking(&self, hide: bool) -> Vec<Effect> {
        self.act(|live| live.set_hide_thinking(hide))
    }

    pub fn set_speaker_identity(&self, identity: Option<FaceSpec>) -> Vec<Effect> {
        self.act(|live| live.set_speaker_color(identity.map(|face| (face.phase, face.color))))
    }

    // The speaker lane of the main transcript: `Some` turns it on with the peer agents it can name, `None` off.
    pub fn set_speaker_lane(&self, agents: Option<Vec<CastAgent>>) -> Vec<Effect> {
        let agents = agents.map(|agents| {
            agents.into_iter().map(|a| wd_native::speakers::CastAgent { session_id: a.session_id, name: a.name, hue: a.hue }).collect()
        });
        self.act(|live| live.set_speaker_lane(agents))
    }

    pub fn set_navigation(&self, subagents: bool, shells: bool) -> Vec<Effect> {
        self.act(|live| live.set_navigation(Navigation { subagents, shells }))
    }

    // `conversation` is the read mark's: the core starts the recap from the top when another conversation is attached.
    pub fn set_recap(&self, boundary: Option<u32>, conversation: Option<u32>, since_ms: Option<f64>) -> Vec<Effect> {
        self.act(|live| live.set_recap(boundary.map(|b| b as usize), conversation, since_ms))
    }

    pub fn press_line(&self, row: u32, line: u32) -> Vec<Effect> {
        self.act(|live| live.press_line(row as usize, line as usize))
    }

    // The answer to an `Effect::Request`; status 0 when the request got no answer.
    pub fn responded(&self, id: u64, status: u16, body: String) -> Vec<Effect> {
        self.act(|live| live.responded(id, status, &body))
    }

    pub fn send(&self, text: String, attachment_ids: Vec<String>) -> Vec<Effect> {
        self.act(|live| live.send(text, attachment_ids))
    }

    pub fn approve(&self, request_id: String, updated_input_json: Option<String>) -> Vec<Effect> {
        self.act(|live| live.approve(request_id, parse(updated_input_json)))
    }

    pub fn deny(&self, request_id: String, message: Option<String>, interrupt: Option<bool>) -> Vec<Effect> {
        self.act(|live| live.deny(request_id, message, interrupt))
    }

    // The answers ride on an allow: `selections[i]` answers question `i` of the prompt.
    pub fn answer(&self, request_id: String, selections: Vec<Selection>) -> Vec<Effect> {
        let selections: Vec<_> = selections.into_iter().map(Into::into).collect();
        self.act(|live| live.answer(request_id, &selections))
    }

    // Run on a shell_propose card with the command as the user left it and the secret typed for stdin ("" for none).
    pub fn run_proposal(&self, request_id: String, command: String, stdin: String) -> Vec<Effect> {
        self.act(|live| live.run_proposal(request_id, &command, &stdin))
    }

    pub fn dismiss_question(&self, request_id: String) -> Vec<Effect> {
        self.act(|live| live.dismiss_question(request_id))
    }

    pub fn prompt(&self) -> Option<Prompt> {
        self.live().prompt().map(Prompt::from)
    }

    pub fn prompt_asked_at(&self) -> Option<f64> {
        self.live().prompt_asked_at()
    }

    pub fn reset_notice(&self) -> Option<String> {
        self.live().reset_notice()
    }

    pub fn you(&self) -> Option<String> {
        self.live().you()
    }

    pub fn presence(&self) -> Option<LiveBarPresence> {
        self.live().presence().map(Into::into)
    }

    pub fn picture_version(&self) -> Option<i64> {
        self.live().picture_version()
    }

    // A menu's emoji on a row (see `LiveSession::toggle_reaction`); nothing when it cannot be set.
    pub fn toggle_reaction(&self, row: u32, emoji: String) -> Vec<Effect> {
        self.act(|live| {
            live.toggle_reaction(row as usize, &emoji);
        })
    }

    // A menu entry's emoji on the target the menu named (a chip's own, or the picker's row target), in the menu's epoch.
    pub fn toggle_target_reaction(&self, epoch: u64, kind: String, id: String, emoji: String) -> Vec<Effect> {
        self.act(|live| {
            live.toggle_target_reaction(epoch, &kind, &id, &emoji);
        })
    }

    pub fn background_from_menu(&self, epoch: u64, tool_use_id: String) -> Vec<Effect> {
        self.act(|live| {
            live.background_from_menu(epoch, tool_use_id);
        })
    }

    // Whether this client may react on the conversation on screen.
    pub fn reactions_allowed(&self) -> bool {
        self.live().reactions_allowed()
    }

    pub fn set_focused(&self, focused: bool, now: f64) -> Vec<Effect> {
        self.act(|live| live.set_focused(focused, now))
    }

    pub fn draft_changed(&self, text: String, shell_mode: bool, now: f64) -> Vec<Effect> {
        self.act(|live| live.draft_changed(&text, shell_mode, now))
    }

    pub fn draft_gone(&self, now: f64) -> Vec<Effect> {
        self.act(|live| live.draft_gone(now))
    }

    // A plan prompt's markdown, laid out at the session's metrics, in the `transcript_lines` shape (one row).
    pub fn prompt_plan_lines(&self) -> Vec<u8> {
        snapshot::lines_block(&self.live().prompt_plan_lines())
    }

    pub fn interrupt(&self) -> Vec<Effect> {
        self.act(|live| live.interrupt())
    }

    pub fn sleep(&self) -> Vec<Effect> {
        self.act(|live| live.sleep())
    }

    pub fn background_task(&self, tool_use_id: Option<String>) -> Vec<Effect> {
        self.act(|live| live.background_task(tool_use_id))
    }

    pub fn run_shell(&self, command: String) -> Vec<Effect> {
        self.act(|live| live.run_shell(command))
    }

    pub fn set_permission_mode(&self, mode: Mode) -> Vec<Effect> {
        self.act(|live| live.set_permission_mode(mode.into()))
    }

    pub fn set_model(&self, model: Option<String>) -> Vec<Effect> {
        self.act(|live| live.set_model(model))
    }

    pub fn set_effort(&self, effort: Option<String>) -> Vec<Effect> {
        self.act(|live| live.set_effort(effort))
    }

    pub fn reconnect_now(&self) -> Vec<Effect> {
        self.act(|live| live.reconnect_now())
    }

    pub fn detach(&self) -> Vec<Effect> {
        self.act(|live| live.detach())
    }

    pub fn connection(&self) -> ConnectionState {
        match self.live().connection() {
            live::ConnectionState::Connecting => ConnectionState::Connecting,
            live::ConnectionState::Live => ConnectionState::Live,
            live::ConnectionState::Reconnecting => ConnectionState::Reconnecting,
            live::ConnectionState::Offline => ConnectionState::Offline,
            live::ConnectionState::Unreachable => ConnectionState::Unreachable,
        }
    }

    pub fn replay_progress(&self) -> Option<ReplayProgress> {
        self.live().replay_progress().map(|(seq, target)| ReplayProgress { seq, target })
    }

    // The session's name as the list draws it: an agent's name, else its title, else the head of its id.
    pub fn session_title(&self) -> Option<String> {
        self.live().session_info().map(wd_native::vm::session_list::display_name)
    }

    // What a read mark records while the session is on screen: the items held plus the attach snapshot's rollup
    // counters. None before the attach: a session opened over a dead link was never seen.
    pub fn seen(&self) -> Option<SeenCounts> {
        let live = self.live();
        let info = live.session_info()?;
        Some(SeenCounts {
            item_count: live.view().item_count() as u32,
            conversation: info.conversation.map(|n| n as u32),
            activity: info.activity_count.map(|n| n as u32),
            prose: info.prose_count.map(|n| n as u32),
        })
    }

    // Prompts the gateway refused before the engine saw them, oldest first: their text is the sender's to resubmit;
    // `uncertain` says an earlier attempt may still have run.
    pub fn take_undelivered(&self) -> Vec<Undelivered> {
        self.live()
            .take_undelivered()
            .into_iter()
            .map(|prompt| Undelivered { text: prompt.text, attachment_ids: prompt.attachment_ids, uncertain: prompt.uncertain })
            .collect()
    }

    // A dormant wake renumbers the log, so a push's seq names a row only within its epoch.
    pub fn session_epoch(&self) -> Option<i64> {
        self.live().session_info().and_then(|info| info.epoch)
    }

    pub fn catch_up(&self) -> Option<CatchUp> {
        self.live().view().catch_up().map(|c| CatchUp { count: c.count as u32, row: c.row as u32, text: c.text })
    }

    pub fn can_run_shell(&self) -> bool {
        self.live().can_run_shell()
    }

    pub fn protocol_mismatch(&self) -> Option<i64> {
        self.live().protocol_mismatch()
    }

    pub fn take_protocol_error(&self) -> Option<String> {
        self.live().take_protocol_error()
    }

    pub fn item_for_seq(&self, seq: i64) -> Option<u32> {
        self.live().item_for_seq(seq).map(|i| i as u32)
    }

    pub fn row_for_tool_call(&self, tool_use_id: String) -> Option<u32> {
        self.live().row_for_tool_call(&tool_use_id).map(|row| row as u32)
    }

    pub fn row_menu(&self, row: u32) -> Option<RowMenu> {
        self.live().row_menu(row as usize).map(RowMenu::from)
    }

    pub fn frame_row_menu(&self, task_id: String, row: u32) -> Option<RowMenu> {
        self.live().frame_row_menu(&task_id, row as usize).map(RowMenu::from)
    }

    // The overview rail at `rail_h` over a viewport `viewport_h` tall, both in the layout's pixels.
    pub fn scrubber(&self, bookmarks: Vec<String>, rail_h: f64, viewport_h: f64) -> Vec<ScrubCluster> {
        self.live().scrubber(None, &bookmarks, rail_h, viewport_h).unwrap_or_default().iter().map(ScrubCluster::from).collect()
    }

    pub fn frame_scrubber(&self, task_id: String, rail_h: f64, viewport_h: f64) -> Option<Vec<ScrubCluster>> {
        self.live().scrubber(Some(&task_id), &[], rail_h, viewport_h).map(|clusters| clusters.iter().map(ScrubCluster::from).collect())
    }

    pub fn scrubber_peek(&self, task_id: Option<String>, cluster: ScrubCluster, y: f64) -> Option<ScrubPeek> {
        self.live().scrubber_peek(task_id.as_deref(), &(&cluster).into(), y).map(ScrubPeek::from)
    }

    // Where a codex picture named by its host path is fetched, under the API base: its produced file when announced.
    pub fn host_image_path(&self, session_id: String, path: String) -> String {
        let live = self.live();
        let produced = live.state().produced_files.iter().find(|(p, _)| *p == path).map(|(_, file)| file);
        wd_native::vm::gateway::host_image_path(&session_id, &path, produced)
    }

    // Items the transcript holds: a read mark's recap boundary, in the same units `set_recap` takes.
    pub fn item_count(&self) -> u32 {
        self.live().view().item_count() as u32
    }

    pub fn row_for_item(&self, item: u32) -> u32 {
        self.live().view().row_index_for_item(item as usize) as u32
    }

    pub fn queued(&self) -> u32 {
        self.live().queued() as u32
    }

    // The banner over a past conversation, None on the current one. `conversations_body` is the session's
    // `conversations_call` answer; None (not read yet, or refused) never calls the session closed.
    pub fn past_view(&self, conversations_body: Option<String>, now_ms: f64, offset_minutes: i32) -> Option<PastView> {
        let current = conversations_body.and_then(|body| conversations::current_conversation(&body));
        let view = self.live().past_view(current.as_ref())?;
        Some(PastView::of(&view, now_ms, offset_minutes))
    }

    pub fn chrome(&self) -> SessionChrome {
        use wd_native::vm::agent_status::AgentState;
        let session = self.live();
        let mut chrome = session.chrome();
        let live = chrome.live.take().zip(session.session_info()).map(|(status, info)| {
            let (state, pose) = match status.state {
                AgentState::Idle => ("idle", face::FaceState::Idle),
                AgentState::Working => ("working", face::FaceState::Working),
                AgentState::Attention => ("attention", face::FaceState::Attention),
            };
            use wd_native::protocol::SessionStatus;
            let pose = match (pose, session.state().status) {
                (face::FaceState::Attention, _) => pose,
                (_, Some(SessionStatus::Starting)) => face::FaceState::Starting,
                (_, Some(SessionStatus::Closed)) => face::FaceState::Closed,
                (_, Some(SessionStatus::Failed)) => face::FaceState::Failed,
                (face::FaceState::Idle, _) if chrome.asleep => face::FaceState::Asleep,
                _ => pose,
            };
            LiveStatus {
                question_count: status.question_count,
                state: state.into(),
                text: status.text,
                since: status.since,
                hue: session.speaker_hue(info),
                face: face::session_face(info, pose, chrome.activity_kind.as_ref()),
            }
        });
        SessionChrome { live, ..chrome.into() }
    }

    // The session's own agent's face for the speaker lane's `self` key, in its live pose.
    pub fn self_face(&self) -> Option<FaceSpec> {
        let live = self.chrome().live.and_then(|live| live.face);
        live.or_else(|| face::session_face(self.live().session_info()?, face::FaceState::Idle, None))
    }

    pub fn commands(&self) -> Vec<SlashCommand> {
        self.live().commands().into_iter().map(Into::into).collect()
    }

    pub fn skills(&self) -> Vec<Skill> {
        self.live().skills().into_iter().map(Into::into).collect()
    }

    pub fn model_picker(&self) -> ModelPicker {
        self.live().model_picker().into()
    }

    pub fn mode_picker(&self) -> ModePicker {
        self.live().mode_picker().into()
    }

    pub fn transcript_layout(&self) -> Vec<u8> {
        snapshot::transcript_layout(self.live().view())
    }

    pub fn transcript_lines(&self, start: u32, end: u32) -> Vec<u8> {
        snapshot::transcript_lines(self.live().view(), start as usize, end as usize)
    }

    // The rows on screen, `first..=last`; answers lines (as `transcript_lines` does) only when the held window moved.
    pub fn show_rows(&self, first: u32, last: u32) -> Option<Vec<u8>> {
        let mut viewport = self.viewport.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let live = self.live();
        let rows = viewport.show(first as usize, last as usize, live.view().rows().len())?;
        Some(snapshot::transcript_lines(live.view(), rows.start, rows.end))
    }

    // The lines of the held window, re-read after `Changed.transcript`; at the tail the window follows new rows.
    pub fn viewport_lines(&self) -> Vec<u8> {
        let mut viewport = self.viewport.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let live = self.live();
        let rows = viewport.window(live.view().rows().len());
        snapshot::transcript_lines(live.view(), rows.start, rows.end)
    }

    // The layout and the lines of `start..end` in one crossing: what a redraw needs.
    pub fn transcript_frame(&self, start: u32, end: u32) -> Vec<u8> {
        let live = self.live();
        let mut bytes = snapshot::transcript_layout(live.view());
        bytes.extend(snapshot::transcript_lines(live.view(), start as usize, end as usize));
        bytes
    }

    // One frame is on screen at a time, so one held window; a fresh open lands on the frame's tail.
    pub fn open_frame(&self, task_id: String) -> Vec<Effect> {
        *self.frame_viewport.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Viewport::default();
        self.act(|live| live.open_frame(&task_id))
    }

    pub fn frame_strip(&self, task_id: String) -> FrameStrip {
        let line = self.live().frame_strip(&task_id);
        let glyph = if line.busy { wd_native::planner::glyph::PULSE_REST } else { wd_native::planner::glyph::BULLET };
        FrameStrip { text: line.text(), glyph: glyph.to_owned(), name: line.name, busy: line.busy, failed: line.failed }
    }

    // `show_rows` and `viewport_lines` for the open frame.
    pub fn frame_show_rows(&self, task_id: String, first: u32, last: u32) -> Option<Vec<u8>> {
        let mut viewport = self.frame_viewport.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let live = self.live();
        let frame = live.frame(&task_id)?;
        let rows = viewport.show(first as usize, last as usize, frame.rows().len())?;
        Some(snapshot::transcript_lines(frame, rows.start, rows.end))
    }

    pub fn frame_viewport_lines(&self, task_id: String) -> Option<Vec<u8>> {
        let mut viewport = self.frame_viewport.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let live = self.live();
        let frame = live.frame(&task_id)?;
        let rows = viewport.window(frame.rows().len());
        Some(snapshot::transcript_lines(frame, rows.start, rows.end))
    }

    pub fn close_frame(&self, task_id: String) -> Vec<Effect> {
        self.act(|live| live.close_frame(&task_id))
    }

    pub fn frame_press_line(&self, task_id: String, row: u32, line: u32) -> Vec<Effect> {
        self.act(|live| live.frame_press_line(&task_id, row as usize, line as usize))
    }

    pub fn frame_layout(&self, task_id: String) -> Option<Vec<u8>> {
        self.live().frame(&task_id).map(snapshot::transcript_layout)
    }

    pub fn open_shell(&self, shell_id: String, shell_json: Option<String>, cols: u32, rows: u32) -> Vec<Effect> {
        let shell: Option<ShellInfo> = parse(shell_json);
        self.act(|live| live.open_shell(&shell_id, shell, cols, rows))
    }

    pub fn close_shell(&self, shell_id: String) -> Vec<Effect> {
        self.act(|live| live.close_shell(&shell_id))
    }

    pub fn shell_resize(&self, shell_id: String, cols: u32, rows: u32) -> Vec<Effect> {
        self.act(|live| live.shell_resize(&shell_id, cols, rows))
    }

    pub fn shell_scroll(&self, shell_id: String, lines: i32) -> Vec<Effect> {
        self.act(|live| live.shell_scroll(&shell_id, lines as i64))
    }

    pub fn shell_key(&self, shell_id: String, key: Key) -> Vec<Effect> {
        self.act(|live| {
            if let Some(key) = key.vt() {
                live.shell_key(&shell_id, key);
            }
        })
    }

    pub fn shell_text(&self, shell_id: String, text: String) -> Vec<Effect> {
        self.act(|live| live.shell_text(&shell_id, &text))
    }

    pub fn shell_paste(&self, shell_id: String, text: String) -> Vec<Effect> {
        self.act(|live| live.shell_paste(&shell_id, &text))
    }

    pub fn kill_shell(&self, shell_id: String) -> Vec<Effect> {
        self.act(|live| live.kill_shell(&shell_id))
    }

    pub fn shell_grid(&self, shell_id: String, start: u32, count: u32) -> Option<Vec<u8>> {
        self.live().shell(&shell_id).map(|shell| snapshot::shell_grid(shell, start as usize, count as usize))
    }

    // The screen-tall window the shell's scroll position shows, live screen or history.
    pub fn shell_window(&self, shell_id: String) -> Option<Vec<u8>> {
        self.live().shell(&shell_id).map(|shell| snapshot::shell_grid(shell, shell.window_start(), shell.screen().rows))
    }
}

// A line's `tone` / `gutterTone` / `band` byte indexes these, so a palette keys on the name and never mirrors the order.
#[uniffi::export]
pub fn tone_names() -> Vec<String> {
    planner::Tone::ALL.iter().map(|t| t.raw().to_owned()).collect()
}

#[uniffi::export]
pub fn band_names() -> Vec<String> {
    planner::Band::ALL.iter().map(|b| b.raw().to_owned()).collect()
}

#[uniffi::export]
pub fn mark_names() -> Vec<String> {
    planner::Mark::ALL.iter().map(|m| m.raw().to_owned()).collect()
}

#[uniffi::export]
pub fn snapshot_version() -> u8 {
    snapshot::VERSION
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PairingLink {
    pub base_url: String,
    pub key: String,
}

// A pasted or scanned pairing link: the gateway address and its key in one string.
#[uniffi::export]
pub fn parse_pairing_link(text: String) -> Option<PairingLink> {
    wd_native::vm::gateway::parse_pairing_link(&text).map(|link| PairingLink { base_url: link.base_url, key: link.key })
}

#[uniffi::export]
pub fn api_base(base_url: String) -> String {
    wd_native::vm::gateway::api_base(&base_url)
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Undelivered {
    pub text: String,
    pub attachment_ids: Vec<String>,
    pub uncertain: bool,
}

// `conversation` opens a past conversation's read-only socket; None attaches the current one.
#[uniffi::export]
pub fn socket_url(base_url: String, session_id: String, after_seq: i64, conversation: Option<i64>) -> String {
    wd_native::vm::gateway::socket_url(&base_url, &session_id, after_seq, conversation)
}

// The header a call's `generation` goes out under.
#[uniffi::export]
pub fn generation_header() -> String {
    wd_native::rest::calls::GENERATION_HEADER.to_owned()
}

#[uniffi::export]
pub fn result_image_path(session_id: String, seq: i64, tool_use_id: String, part_index: i64) -> String {
    wd_native::vm::gateway::result_image_path(&session_id, seq, &tool_use_id, part_index)
}

#[uniffi::export]
pub fn image_unavailable() -> String {
    wd_native::planner::IMAGE_UNAVAILABLE.to_owned()
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GatewayIdentity {
    pub base_url: String,
    pub key: String,
}

// The index in `others` of a gateway the same URL or key already names.
#[uniffi::export]
pub fn duplicate_gateway(others: Vec<GatewayIdentity>, base_url: String, key: String) -> Option<u32> {
    let others: Vec<_> =
        others.into_iter().map(|other| wd_native::vm::gateway::GatewayIdentity { base_url: other.base_url, key: other.key }).collect();
    wd_native::vm::gateway::duplicate_gateway(&others, &base_url, &key).map(|index| index as u32)
}

#[uniffi::export]
pub fn gateway_name(base_url: String) -> String {
    wd_native::vm::gateway::gateway_name(&base_url)
}

#[uniffi::export]
pub fn gateway_names(base_urls: Vec<String>) -> Vec<String> {
    wd_native::vm::gateway::gateway_names(&base_urls)
}

#[uniffi::export]
pub fn cleartext_refusal(base_url: String) -> Option<String> {
    wd_native::vm::gateway::cleartext_refusal(&base_url)
}

#[uniffi::export]
pub fn ago(epoch_ms: f64, now_ms: f64) -> String {
    wd_native::vm::fmt::ago(epoch_ms, now_ms)
}

#[uniffi::export]
pub fn ime_edit(old: String, new: String) -> ImeEdit {
    let edit = wd_native::controller::shell::ime_edit(&old, &new);
    ImeEdit { backspaces: edit.backspaces as u32, text: edit.text }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ImeEdit {
    pub backspaces: u32,
    pub text: String,
}
