// One open session: the core's `Session` driven by a task on our own tokio runtime (the Rust port of the iOS app's
// `SessionWorker`), its WebSocket over tokio-tungstenite on that runtime, HTTP through nsh `fetch` on the engine
// thread. The transcript view gets the core's byte snapshots through a `Sink`; TSX reads `Session.views()`.

#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU32, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use futures_channel::mpsc::{UnboundedReceiver as UiReceiver, UnboundedSender as UiSender, unbounded as ui_channel};
use futures_util::{SinkExt, StreamExt};
use nsh_core::prelude::*;
use tokio::{
    runtime::Runtime,
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
};
use tokio_tungstenite::tungstenite::{
    Message, client::IntoClientRequest, http::HeaderValue, protocol::WebSocketConfig,
};
use wd_native::{
    rest::GoalCapabilities as CoreGoalCaps,
    rest::calls::{GENERATION_HEADER, HttpCall, clear_goal, pause_goal, session_request_path, set_goal},
    vm::goal::{GOAL_HOLDS_ENGINE_HINT, goal_dialog_input},
    vm::gateway::{host_image_base64, normalize_base_url, result_image_path, socket_url},
};
use wdffi::{Changed, ConnectionState, Effect, Metrics, Session as Core, SessionUsageView, Severity};

pub(crate) trait Sink: Send {
    fn layout(&self, bytes: &[u8]);
    fn lines(&self, bytes: &[u8]);
    fn pinned(&self, bytes: &[u8]);
    // A face of the speaker lane's cast changed: redraw the faces on screen (`cast::generation` moved).
    fn faces(&self) {}
    // Sent before the first rail placed for a new size: every rail after it, until the next, is for that size.
    fn rail_sized(&self, _height: f64, _viewport: f64) {}
    fn rail(&self, _bytes: &[u8]) {}
    fn rail_hit(&self, _bytes: &[u8]) {}
    // A row's long-press menu as JSON, to the binding that asked (`menu_payload`).
    fn menu(&self, _bytes: &[u8]) {}
}

struct Binding {
    id: u64,
    sink: Box<dyn Sink>,
    size: Option<(f64, f64, bool)>,
    rail: Option<wdffi::Rail>,
}

impl Binding {
    fn refresh_rail(&mut self, core: &Core) {
        let Some((height, viewport, bottom_aligned)) = self.size else { return };
        let rail = core.rail(&[], height, viewport, bottom_aligned);
        self.sink.rail(&rail.snapshot());
        self.rail = Some(rail);
    }
}

type Command = Box<dyn FnOnce(&Core) -> Vec<Effect> + Send>;

enum Cmd {
    Frame(u64, String),
    Opened(u64, UnboundedSender<(u64, String)>),
    Lost(u64),
    SendDone(u64, u64, bool),
    Responded(u64, u16, String),
    Profiles(String),
    Act(Command),
    Resize(Metrics),
    Visible(u32, u32),
    Press(u32, u32),
    Pin(u32),
    RailSize(u64, f64, f64, bool),
    RailHit(u64, u64, f64, f64, f64, f64),
    Menu(u64, u64, u32, String),
    Image(ImageAsk),
    Attach(u64, Box<dyn Sink>),
    Detach(u64),
    // A list poll changed the cast: the lane's agents when they moved, and always a repaint of the faces.
    Faces(Option<Vec<wdffi::CastAgent>>),
    Close,
}

#[cfg(target_os = "android")]
type ImageRequest = nsh::jni::objects::GlobalRef;
#[cfg(not(target_os = "android"))]
type ImageRequest = u64;

pub(crate) struct ImageAsk {
    pub request: ImageRequest,
    pub tool_use_id: String,
    pub seq: i64,
    pub part: i64,
    pub host_path: String,
}

enum Ui {
    View(SessionView),
    Image { request: ImageRequest, url: String, auth: String, fs_read: Option<String> },
    Request { handle: u32, id: u64, method: String, url: String, auth: String, generation: Option<i64>, body: Option<String> },
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct LiveStatus {
    pub question_count: u32,
    pub state: String,
    pub text: String,
    pub since: Option<f64>,
    pub hue: u32,
    pub face: Option<crate::face::Face>,
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct FreshAllows {
    pub serial: u32,
    pub at: f64,
    pub hues: Vec<u32>,
}

/// What the session screen draws around the transcript.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct SessionView {
    pub live: Option<LiveStatus>,
    pub fresh_allows: Option<FreshAllows>,
    pub handle: u32,
    pub host_id: String,
    pub session_id: String,
    /// The session's title, once the gateway named it.
    pub title: Option<String>,
    /// `connecting`, `live`, `reconnecting`, `offline` or `unreachable`.
    pub connection: String,
    /// The last protocol error, until the next one.
    pub error: Option<String>,
    /// What the engine is doing, in a word or two.
    pub status: String,
    /// A turn runs (Stop is offered).
    pub busy: bool,
    /// The composer may send.
    pub enabled: bool,
    /// Replay progress from 0 to 1 while the log replays.
    pub replay: Option<f64>,
    /// Items in the transcript.
    pub items: u32,
    pub questions: Vec<crate::prompt::ParkedQuestion>,
    /// The approval or question the agent waits on.
    pub prompt: Option<crate::prompt::Prompt>,
    pub pickers: crate::pickers::Pickers,
    /// The session's status as the wire names it (`running`, `idle`, ...), for the state's tone.
    pub state: String,
    /// Prompts waiting behind the running turn.
    pub queued: u32,
    /// How long the open took, from the tap to the replayed log, as the status line shows it.
    pub timing: Option<String>,
    pub meters: Meters,
    pub usage: Usage,
    /// The conversation on screen, for the list's read mark.
    pub conversation: Option<u32>,
    /// The session's facts for its info sheet, label and value.
    pub info: Vec<Fact>,
    /// What the engine's goals take; `null` when it has none or the session cannot change one now.
    pub goals: Option<GoalCaps>,
    pub goal: Option<Goal>,
    /// Who the gateway takes this app for, by name: its own person per gateway, nothing typed here.
    pub you: Option<String>,
    /// The session's folder, for the empty state.
    pub cwd: Option<String>,
    /// The agent cleared its context and nothing followed yet.
    pub reset_notice: Option<String>,
    /// Who else is here and who types, while this app is not alone.
    pub presence: Option<crate::presence::Presence>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct GoalCaps {
    pub pause: bool,
    pub budget: bool,
}

/// The session's goal, spelled out by the core.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Goal {
    pub text: String,
    /// `active`, `paused`, `blocked`, `met`, `failed` or `limited`.
    pub state: String,
    pub state_text: String,
    pub set_by: String,
    pub tokens_text: Option<String>,
    pub time_text: Option<String>,
    pub last_reason: Option<String>,
    pub token_budget: Option<f64>,
    /// Said under an active goal that keeps the engine awake.
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Fact {
    pub label: String,
    pub value: String,
}

/// One bar of a meter sheet: a context category or a plan window.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Bar {
    pub key: String,
    pub label: String,
    /// What is used, as text.
    pub value: String,
    pub fill: Option<f64>,
    /// `none`, `warning` or `error`.
    pub severity: String,
    /// The elapsed share of a plan window, drawn as a marker over its bar.
    pub pace: Option<f64>,
    /// Under the bar: when the window resets, how fresh the reading is.
    pub note: Option<String>,
    pub stale: bool,
}

/// What the Context and Usage sheets show, spelled out by the core.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Usage {
    /// The context window's total; `null` before the first reading.
    pub context: Option<Bar>,
    pub context_model: Option<String>,
    pub categories: Vec<Bar>,
    pub engine_name: String,
    pub plan: Option<String>,
    pub windows: Vec<Bar>,
    pub windows_empty_text: String,
    pub plan_note: Option<String>,
    /// The session's cost and its evidence: the total first, then its parts and models.
    pub cost: Vec<Fact>,
    pub notes: Vec<String>,
    pub pricing_note: String,
}

fn usage(view: &SessionUsageView) -> Usage {
    let fact = |label: &str, value: &str| Fact { label: label.into(), value: value.into() };
    let mut cost = vec![fact("Cost", &view.cost.display_text)];
    if !view.cost.rows.is_empty() {
        cost.push(fact("input", &view.cost.input_text));
        cost.push(fact("output", &view.cost.output_text));
        cost.push(fact("cache write", &view.cost.cache_write_text));
        cost.push(fact("cache read", &view.cost.cache_read_text));
        cost.extend(view.cost.rows.iter().map(|row| fact(&row.model, &row.text)));
    }
    Usage {
        context: view.context.as_ref().map(|context| Bar {
            key: "context".into(),
            label: "Used".into(),
            value: format!("{} \u{00B7} {}", context.used_text, context.percent_text),
            fill: Some(context.fill),
            severity: severity_name(context.bar_severity).into(),
            ..Bar::default()
        }),
        context_model: view.context.as_ref().and_then(|context| context.model.clone()),
        categories: view
            .context
            .iter()
            .flat_map(|context| context.categories.iter())
            .enumerate()
            .map(|(index, slice)| Bar {
                key: format!("{index}"),
                label: slice.name.clone(),
                value: slice.tokens_text.clone(),
                fill: Some(slice.fill),
                severity: "none".into(),
                ..Bar::default()
            })
            .collect(),
        engine_name: view.engine_name.clone(),
        plan: view.subscription_type.clone().filter(|plan| !plan.is_empty()),
        windows: view
            .windows
            .iter()
            .map(|window| {
                let overage = window.overage.then(|| "overage".to_owned());
                let notes: Vec<String> = [window.status_text.clone(), window.reset_text.clone(), overage, window.fresh_text.clone()]
                    .into_iter()
                    .flatten()
                    .collect();
                Bar {
                    key: window.key.clone(),
                    label: window.long_label.clone(),
                    value: window.used_text.clone(),
                    fill: window.fill,
                    severity: severity_name(window.bar_severity).into(),
                    pace: window.pace,
                    note: (!notes.is_empty()).then(|| notes.join(" \u{00B7} ")),
                    stale: window.stale,
                }
            })
            .collect(),
        windows_empty_text: view.windows_empty_text.clone(),
        plan_note: view.plan_note.clone(),
        cost,
        notes: [view.cost.unpriced_text.clone(), view.cost.unknown_basis_text.clone(), view.cost.gap_text.clone()].into_iter().flatten().collect(),
        pricing_note: view.pricing_note.clone(),
    }
}

/// One ring of the status line: the context window or a plan window.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Meter {
    pub key: String,
    /// The used share, 0 to 1.
    pub fill: Option<f64>,
    /// What the ring holds in its middle: the percentage for the context, the window's initial for a plan window.
    pub label: String,
    /// `none`, `warning` or `error`.
    pub severity: String,
    /// The reading is old: drawn dimmed.
    pub stale: bool,
    pub accessibility_label: String,
}

/// The status line's meters: the context ring, then the plan windows, or the session's cost when no window reports.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Meters {
    pub context: Option<Meter>,
    pub windows: Vec<Meter>,
    pub cost: Option<String>,
}

fn severity_name(severity: Severity) -> &'static str {
    match severity {
        Severity::None => "none",
        Severity::Warning => "warning",
        Severity::Error => "error",
    }
}

fn meters(usage: SessionUsageView) -> Meters {
    Meters {
        context: usage.context.map(|context| Meter {
            key: "context".into(),
            fill: Some(context.fill),
            label: context.ring_label,
            severity: severity_name(context.severity).into(),
            stale: false,
            accessibility_label: context.accessibility_label,
        }),
        windows: usage
            .windows
            .into_iter()
            .take(3)
            .map(|window| Meter {
                accessibility_label: format!("{} {}", window.label, window.percent_text),
                key: window.key,
                fill: window.fill,
                label: window.initial,
                severity: severity_name(window.bar_severity).into(),
                stale: window.stale,
            })
            .collect(),
        cost: usage.hud_cost_text,
    }
}

fn wall_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |since| since.as_secs_f64() * 1000.0)
}

pub(crate) fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("wd-session")
            .enable_all()
            .build()
            .expect("the session runtime")
    })
}

fn now() -> f64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs_f64()
}

fn registry() -> &'static Mutex<HashMap<u32, UnboundedSender<Cmd>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<u32, UnboundedSender<Cmd>>>> = OnceLock::new();
    REGISTRY.get_or_init(Mutex::default)
}

fn command(handle: u32, cmd: Cmd) {
    if let Some(tx) = registry().lock().unwrap_or_else(|p| p.into_inner()).get(&handle) {
        let _ = tx.send(cmd);
    }
}

pub(crate) fn resize(handle: u32, metrics: Metrics) {
    command(handle, Cmd::Resize(metrics));
}

pub(crate) fn visible(handle: u32, first: u32, last: u32) {
    command(handle, Cmd::Visible(first, last));
}

pub(crate) fn press(handle: u32, row: u32, line: u32) {
    command(handle, Cmd::Press(row, line));
}

pub(crate) fn image(handle: u32, ask: ImageAsk) {
    #[cfg(target_os = "android")]
    let request = ask.request.clone();
    #[cfg(not(target_os = "android"))]
    let request = ask.request;
    let known = registry().lock().unwrap_or_else(|p| p.into_inner()).get(&handle).is_some_and(|tx| tx.send(Cmd::Image(ask)).is_ok());
    if !known {
        image_done(request, None);
    }
}

// `{token, row, key, epoch, copy?, background?, react?: {target: {kind, id}, picks: [..], chips: [..]}}`, or `{token}`
// alone when the row under `key` moved (the host shows nothing): `RowActions` with the host's token.
fn menu_payload(core: &Core, token: u64, row: u32, key: &str) -> Vec<u8> {
    let mut payload = core.row_actions(row, key).and_then(|actions| serde_json::to_value(actions).ok()).unwrap_or_else(|| serde_json::json!({}));
    payload["token"] = token.into();
    payload.to_string().into_bytes()
}

fn image_done(request: ImageRequest, bytes: Option<&[u8]>) {
    #[cfg(target_os = "ios")]
    crate::ios::image_done(request, bytes);
    #[cfg(target_os = "android")]
    crate::android::image_done(request, bytes);
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let _ = (request, bytes);
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn rail_size(handle: u32, id: u64, height: f64, viewport: f64, bottom_aligned: bool) {
    command(handle, Cmd::RailSize(id, height, viewport, bottom_aligned));
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn rail_hit(handle: u32, id: u64, token: u64, x: f64, y: f64, width: f64, slop: f64) {
    command(handle, Cmd::RailHit(id, token, x, y, width, slop));
}

// A long-press on `row`, drawn under `key`: the binding `id` gets the menu back with its `token`.
pub(crate) fn menu(handle: u32, id: u64, token: u64, row: u32, key: String) {
    command(handle, Cmd::Menu(id, token, row, key));
}

// A menu's emoji on the target the menu named, in the menu's `epoch`; whether it is mine is read when it lands.
pub(crate) fn react(handle: u32, epoch: u64, kind: String, id: String, emoji: String) {
    act(handle, move |core| core.toggle_target_reaction(epoch, kind, id, emoji));
}

pub(crate) fn background(handle: u32, epoch: u64, call_id: String) {
    act(handle, move |core| core.background_from_menu(epoch, call_id));
}

pub(crate) fn pin(handle: u32, row: u32) {
    command(handle, Cmd::Pin(row));
}

pub(crate) fn attach(handle: u32, id: u64, sink: Box<dyn Sink>) {
    command(handle, Cmd::Attach(id, sink));
}

pub(crate) fn detach(handle: u32, id: u64) {
    command(handle, Cmd::Detach(id));
}

fn act(handle: u32, f: impl FnOnce(&Core) -> Vec<Effect> + Send + 'static) {
    command(handle, Cmd::Act(Box::new(f)));
}

pub(crate) fn recast(handle: u32, lane: Option<Vec<wdffi::CastAgent>>) {
    command(handle, Cmd::Faces(lane));
}

fn connection_name(state: ConnectionState) -> &'static str {
    match state {
        ConnectionState::Connecting => "connecting",
        ConnectionState::Live => "live",
        ConnectionState::Reconnecting => "reconnecting",
        ConnectionState::Offline => "offline",
        ConnectionState::Unreachable => "unreachable",
    }
}

#[allow(deprecated)]
fn tls_config() -> Result<rustls::ClientConfig, String> {
    let provider = rustls::crypto::CryptoProvider::get_default()
        .cloned()
        .unwrap_or_else(|| Arc::new(rustls::crypto::ring::default_provider()));
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "android")]
    let builder = builder.with_root_certificates(rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned()));
    #[cfg(not(target_os = "android"))]
    let builder = {
        let verifier = rustls_platform_verifier::Verifier::new(provider).map_err(|e| e.to_string())?;
        builder.dangerous().with_custom_certificate_verifier(Arc::new(verifier))
    };
    Ok(builder.with_no_client_auth())
}

struct LostOnDrop<'a> {
    generation: u64,
    tx: &'a UnboundedSender<Cmd>,
}

impl Drop for LostOnDrop<'_> {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Lost(self.generation));
    }
}

async fn connect(generation: u64, url: String, auth: String, tx: UnboundedSender<Cmd>) {
    let _lost = LostOnDrop { generation, tx: &tx };
    if let Err(error) = run_socket(generation, url, auth, &tx).await {
        log::info!("session socket: {error}");
    }
}

async fn run_socket(generation: u64, url: String, auth: String, tx: &UnboundedSender<Cmd>) -> Result<(), String> {
    let mut request = url.into_client_request().map_err(|e| e.to_string())?;
    if !auth.is_empty() {
        let value = HeaderValue::from_str(&format!("Bearer {auth}")).map_err(|e| e.to_string())?;
        request.headers_mut().insert("authorization", value);
    }
    let connector = tokio_tungstenite::Connector::Rustls(Arc::new(tls_config()?));
    let config = WebSocketConfig::default().max_message_size(Some(64 << 20)).max_frame_size(Some(64 << 20));
    let handshake = tokio_tungstenite::connect_async_tls_with_config(request, Some(config), false, Some(connector));
    let (socket, _) = tokio::time::timeout(Duration::from_secs(30), handshake)
        .await
        .map_err(|_| "handshake timed out".to_string())?
        .map_err(|e| e.to_string())?;
    let (mut write, mut read) = socket.split();
    let (out, mut outbox) = unbounded_channel::<(u64, String)>();
    if tx.send(Cmd::Opened(generation, out)).is_err() {
        return Ok(());
    }
    let send = async {
        while let Some((id, text)) = outbox.recv().await {
            let ok = write.send(Message::text(text)).await.is_ok();
            if tx.send(Cmd::SendDone(generation, id, ok)).is_err() || !ok {
                return;
            }
        }
        let _ = write.close().await;
    };
    let receive = async {
        while let Some(message) = read.next().await {
            let text = match message {
                Ok(Message::Text(text)) => text.as_str().to_owned(),
                Ok(Message::Binary(bytes)) => match String::from_utf8(bytes.to_vec()) {
                    Ok(text) => text,
                    Err(_) => continue,
                },
                Ok(Message::Close(_)) | Err(_) => break,
                Ok(_) => continue,
            };
            if tx.send(Cmd::Frame(generation, text)).is_err() {
                break;
            }
        }
    };
    tokio::select! {
        _ = send => {}
        _ = receive => {}
    }
    Ok(())
}

struct Worker {
    handle: u32,
    session_id: String,
    base: String,
    api: String,
    auth: String,
    core: Arc<Core>,
    rx: UnboundedReceiver<Cmd>,
    tx: UnboundedSender<Cmd>,
    ui: UiSender<Ui>,
    generation: u64,
    writer: Option<UnboundedSender<(u64, String)>>,
    wake: Option<tokio::time::Instant>,
    sinks: Vec<Binding>,
    view: SessionView,
    started: Instant,
}

impl Worker {
    async fn run(mut self) {
        loop {
            let cmd = match self.wake {
                Some(at) => tokio::select! {
                    cmd = self.rx.recv() => cmd,
                    () = tokio::time::sleep_until(at) => {
                        self.wake = None;
                        let effects = self.core.tick(now());
                        self.deliver(effects);
                        continue;
                    }
                },
                None => self.rx.recv().await,
            };
            match cmd {
                None | Some(Cmd::Close) => break,
                Some(cmd) => self.handle(cmd),
            }
        }
        self.writer = None;
        self.core.park();
    }

    fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Frame(generation, text) => {
                if generation != self.generation {
                    return;
                }
                let mut frames = vec![text];
                let mut next = None;
                while let Ok(cmd) = self.rx.try_recv() {
                    match cmd {
                        Cmd::Frame(g, text) if g == self.generation => frames.push(text),
                        Cmd::Frame(..) => {}
                        other => {
                            next = Some(other);
                            break;
                        }
                    }
                }
                self.frames(frames);
                if let Some(Cmd::Close) = next {
                    let _ = self.tx.send(Cmd::Close);
                } else if let Some(cmd) = next {
                    self.handle(cmd);
                }
            }
            Cmd::Opened(generation, writer) => {
                if generation == self.generation {
                    self.writer = Some(writer);
                    let effects = self.core.opened();
                    self.deliver(effects);
                }
            }
            Cmd::Lost(generation) => {
                if generation == self.generation {
                    self.writer = None;
                    let effects = self.core.closed(now());
                    self.deliver(effects);
                }
            }
            Cmd::SendDone(generation, id, ok) => {
                if generation == self.generation {
                    let effects = self.core.send_done(id, ok);
                    self.deliver(effects);
                }
            }
            Cmd::Responded(id, status, body) => {
                let effects = self.core.responded(id, status, body);
                self.deliver(effects);
            }
            Cmd::Profiles(body) => {
                if self.core.set_profiles(body) {
                    let reading = self.core.usage(wall_ms());
                    self.view.usage = usage(&reading);
                    self.view.meters = meters(reading);
                    let _ = self.ui.unbounded_send(Ui::View(self.view.clone()));
                }
            }
            Cmd::Act(f) => {
                let effects = f(&self.core);
                self.deliver(effects);
            }
            Cmd::Resize(metrics) => {
                let effects = self.core.resize(metrics);
                self.deliver(effects);
                self.push();
            }
            Cmd::Visible(first, last) => {
                if let Some(lines) = self.core.show_rows(first, last) {
                    self.sinks.iter().for_each(|binding| binding.sink.lines(&lines));
                }
            }
            Cmd::Press(row, line) => {
                let effects = self.core.press_line(row, line);
                self.deliver(effects);
            }
            Cmd::RailSize(id, height, viewport, bottom_aligned) => {
                if let Some(binding) = self.sinks.iter_mut().find(|binding| binding.id == id) {
                    binding.size = Some((height, viewport, bottom_aligned));
                    binding.sink.rail_sized(height, viewport);
                    binding.refresh_rail(&self.core);
                }
            }
            Cmd::RailHit(id, token, x, y, width, slop) => {
                if let Some(binding) = self.sinks.iter().find(|binding| binding.id == id)
                    && let Some(rail) = &binding.rail
                {
                    binding.sink.rail_hit(&rail.hit(&self.core, token, x, y, width, slop));
                }
            }
            Cmd::Menu(id, token, row, key) => {
                if let Some(binding) = self.sinks.iter().find(|binding| binding.id == id) {
                    binding.sink.menu(&menu_payload(&self.core, token, row, &key));
                }
            }
            Cmd::Pin(row) => {
                let lines = self.core.transcript_lines(row, row + 1);
                self.sinks.iter().for_each(|binding| binding.sink.pinned(&lines));
            }
            Cmd::Image(ask) => self.image(ask),
            Cmd::Attach(id, sink) => {
                self.sinks.push(Binding { id, sink, size: None, rail: None });
                self.push();
            }
            Cmd::Detach(id) => self.sinks.retain(|binding| binding.id != id),
            Cmd::Faces(lane) => {
                if let Some(agents) = lane {
                    let effects = self.core.set_speaker_lane(Some(agents));
                    self.deliver(effects);
                }
                self.repaint_faces();
            }
            Cmd::Close => {}
        }
    }

    fn frames(&mut self, frames: Vec<String>) {
        let mut batch = Vec::new();
        for frame in frames {
            if frame.contains('\n') {
                self.flush(&mut batch);
                let effects = self.core.received(frame, now());
                self.deliver(effects);
            } else {
                batch.push(frame);
            }
        }
        self.flush(&mut batch);
    }

    fn flush(&mut self, batch: &mut Vec<String>) {
        if batch.is_empty() {
            return;
        }
        let effects = self.core.received_batch(batch.join("\n"), now());
        batch.clear();
        self.deliver(effects);
    }

    fn deliver(&mut self, effects: Vec<Effect>) {
        for effect in effects {
            match effect {
                Effect::Open { after_seq } => self.open(after_seq),
                Effect::Send { id, text } => {
                    let sent = self.writer.as_ref().is_some_and(|writer| writer.send((id, text)).is_ok());
                    if !sent {
                        let effects = self.core.send_done(id, false);
                        self.deliver(effects);
                    }
                }
                Effect::Close => {
                    self.generation += 1;
                    self.writer = None;
                }
                Effect::WakeAt { at } => {
                    self.wake = Some(tokio::time::Instant::now() + Duration::from_secs_f64((at - now()).max(0.0)));
                }
                Effect::Request { id, method, path, scoped, generation, body } => {
                    let url = format!("{}{}", self.api, session_request_path(&self.session_id, &path, scoped));
                    let auth = self.auth.clone();
                    let _ = self.ui.unbounded_send(Ui::Request { handle: self.handle, id, method, url, auth, generation, body });
                }
                Effect::Changed { changed } => self.changed(changed),
                Effect::OpenSubagent { .. } | Effect::OpenShell { .. } => {}
            }
        }
    }

    // A tool result's picture by its seq; a codex picture by its host path, as its produced file or through `/fs/read`.
    fn image(&self, ask: ImageAsk) {
        let (path, fs_read) = if ask.host_path.is_empty() {
            (result_image_path(&self.session_id, ask.seq, &ask.tool_use_id, ask.part), None)
        } else {
            let fetch = self.core.host_image_path(self.session_id.clone(), ask.host_path.clone());
            (fetch.path, fetch.fs_read.then_some(ask.host_path))
        };
        let url = format!("{}{}", self.api, path);
        let _ = self.ui.unbounded_send(Ui::Image { request: ask.request, url, auth: self.auth.clone(), fs_read });
    }

    fn open(&mut self, after_seq: i64) {
        self.generation += 1;
        self.writer = None;
        let url = socket_url(&self.base, &self.session_id, after_seq, None);
        runtime().spawn(connect(self.generation, url, self.auth.clone(), self.tx.clone()));
    }

    // The view draws a layout only with the lines that follow it, so the two always go together.
    fn push(&mut self) {
        if self.sinks.is_empty() {
            return;
        }
        let layout = self.core.transcript_layout();
        let lines = self.core.viewport_lines();
        for binding in &mut self.sinks {
            binding.sink.layout(&layout);
            binding.sink.lines(&lines);
            binding.refresh_rail(&self.core);
        }
    }

    fn repaint_faces(&self) {
        for binding in &self.sinks {
            binding.sink.faces();
        }
    }

    fn changed(&mut self, changed: Changed) {
        // The own face goes first: a push with the same lines would not redraw the heading that shows it.
        let own_face = changed.chrome && crate::cast::set_own(self.handle, self.core.self_face());
        if changed.transcript {
            self.push();
        } else if changed.prompt {
            for binding in &mut self.sinks {
                binding.refresh_rail(&self.core);
            }
        }
        if own_face {
            self.repaint_faces();
        }
        let mut view = self.view.clone();
        if !changed.fresh_allows.is_empty() {
            view.fresh_allows = Some(FreshAllows {
                serial: view.fresh_allows.as_ref().map_or(1, |last| last.serial.wrapping_add(1)),
                at: wall_ms(),
                hues: changed.fresh_allows.into_iter().map(u32::from).collect(),
            });
        }
        if changed.chrome {
            let chrome = self.core.chrome();
            view.title = self.core.session_title();
            view.connection = connection_name(self.core.connection()).into();
            view.error = self.core.take_protocol_error().or(view.error);
            view.live = chrome.live.map(|live| LiveStatus {
                question_count: live.question_count,
                state: live.state,
                text: live.text,
                since: live.since,
                hue: live.hue.into(),
                face: live.face.map(Into::into),
                name: chrome.agent_name.clone(),
            });
            view.status = chrome.status_label;
            view.state = chrome.status;
            view.queued = chrome.queued;
            view.busy = chrome.busy;
            view.enabled = chrome.enabled;
            view.conversation = chrome.conversation.and_then(|n| u32::try_from(n).ok());
            let facts = [
                ("Agent", chrome.agent_name.clone()),
                ("Session", Some(self.session_id.clone())),
                ("Conversation", chrome.conversation.map(|n| n.to_string())),
                ("Directory", chrome.cwd.clone()),
                ("Gateway", Some(self.base.clone())),
            ];
            let goal = chrome.goal.as_ref();
            let goal_facts = [
                ("Goal", goal.map(|g| g.text.clone())),
                ("Goal state", goal.map(|g| g.state_text.clone())),
                ("Goal set by", goal.map(|g| g.set_by.clone())),
                ("Goal tokens", goal.and_then(|g| g.tokens_text.clone())),
                ("Goal time", goal.and_then(|g| g.time_text.clone())),
            ];
            view.info = facts
                .into_iter()
                .chain(goal_facts)
                .filter_map(|(label, value)| Some(Fact { label: label.into(), value: value? }))
                .collect();
            let open = chrome.enabled && !chrome.historical && chrome.conversation.is_some();
            view.goals = chrome.goals.filter(|_| open).map(|g| GoalCaps { pause: g.pause, budget: g.budget });
            view.goal = chrome.goal.map(|g| Goal {
                state: format!("{:?}", g.state).to_lowercase(),
                text: g.text,
                state_text: g.state_text,
                set_by: g.set_by,
                tokens_text: g.tokens_text,
                time_text: g.time_text,
                last_reason: g.last_reason,
                token_budget: g.token_budget.map(|n| n as f64),
                hint: g.holds_engine.then(|| GOAL_HOLDS_ENGINE_HINT.to_owned()),
            });
            view.pickers = crate::pickers::pickers(&self.core, chrome.model_label, chrome.mode_label);
            view.you = self.core.you();
            view.cwd = chrome.cwd.clone();
        }
        if changed.presence {
            view.presence = self.core.presence().map(Into::into);
            crate::pictures::version(&view.host_id, self.core.picture_version());
        }
        if changed.prompt || changed.chrome {
            view.questions = self.core.questions().into_iter().map(Into::into).collect();
            view.prompt = self.core.prompt().map(|p| crate::prompt::prompt(p, self.core.prompt_plan_rows(), self.core.prompt_asked_at()));
        }
        if changed.progress || changed.transcript {
            view.replay = self.core.replay_progress().map(|p| if p.target > 0 { p.seq as f64 / p.target as f64 } else { 0.0 });
            view.items = self.core.item_count();
            view.reset_notice = self.core.reset_notice();
        }
        if changed.chrome || (changed.transcript && view.replay.is_none()) {
            let reading = self.core.usage(wall_ms());
            view.usage = usage(&reading);
            view.meters = meters(reading);
        }
        if view.timing.is_none() && view.connection == "live" && view.replay.is_none() && view.items > 0 {
            view.timing = Some(format!("{:.2} s", self.started.elapsed().as_secs_f64()));
        }
        if view != self.view {
            self.view = view.clone();
            let _ = self.ui.unbounded_send(Ui::View(view));
        }
    }
}

fn session_of(handle: u32) -> Result<(crate::gateways::Record, SessionView), String> {
    let view = global::<Vec<SessionView>>().get().into_iter().find(|v| v.handle == handle).ok_or("That session is closed")?;
    let record = crate::gateways::records().into_iter().find(|r| r.id == view.host_id).ok_or("That gateway is gone")?;
    Ok((record, view))
}

// A goal call names the conversation on screen; the change comes back over the socket.
async fn goal_call(handle: u32, make: impl FnOnce(&str, i64, &SessionView) -> Result<HttpCall, String>) -> Result<(), String> {
    let (record, view) = session_of(handle)?;
    let generation = i64::from(view.conversation.ok_or("The session is not attached")?);
    let request = make(&view.session_id, generation, &view)?;
    crate::sessions::call(&record, request).await.map(|_| ())
}

#[derive(Clone, Default)]
struct Hub(Option<UiSender<Ui>>);

impl PartialEq for Hub {
    fn eq(&self, other: &Self) -> bool {
        match (&self.0, &other.0) {
            (Some(a), Some(b)) => a.same_receiver(b),
            (None, None) => true,
            _ => false,
        }
    }
}

fn set_view(view: SessionView) {
    let views = global::<Vec<SessionView>>();
    let mut list = views.get();
    match list.iter_mut().find(|v| v.handle == view.handle) {
        Some(slot) => *slot = view,
        None => list.push(view),
    }
    views.set(list);
}

// A worker's view lands only while its session is open: a late one after close must not bring it back.
fn update_view(view: SessionView) {
    let views = global::<Vec<SessionView>>();
    let mut list = views.get();
    if replace_existing(&mut list, view) {
        views.set(list);
    }
}

fn replace_existing(list: &mut [SessionView], view: SessionView) -> bool {
    match list.iter_mut().find(|v| v.handle == view.handle) {
        Some(slot) => {
            *slot = view;
            true
        }
        None => false,
    }
}

async fn request(handle: u32, id: u64, method: String, url: String, auth: String, generation: Option<i64>, body: Option<String>) {
    let get = method == "GET";
    let mut request = HttpRequest::new(method, url);
    if !auth.is_empty() {
        request = request.header("authorization", format!("Bearer {auth}"));
    }
    if let Some(generation) = generation {
        request = request.header(GENERATION_HEADER, generation.to_string());
    }
    if let Some(body) = body {
        request = request.header("content-type", "application/json").body(body.into_bytes());
    } else if !get {
        request = request.body(Vec::new());
    }
    let (status, body) = match fetch(request).await {
        Ok(response) => (response.status(), response.text()),
        Err(_) => (0, String::new()),
    };
    command(handle, Cmd::Responded(id, status, body));
}

async fn fetch_image(request: ImageRequest, url: String, auth: String, fs_read: Option<String>) {
    use base64::Engine;
    let mut ask = HttpRequest::new("GET", url);
    if !auth.is_empty() {
        ask = ask.header("authorization", format!("Bearer {auth}"));
    }
    let body = match fetch(ask).await {
        Ok(response) if response.ok() => Some(response.body),
        _ => None,
    };
    let bytes = match (body, fs_read) {
        (Some(body), Some(path)) => host_image_base64(&String::from_utf8_lossy(&body), &path)
            .and_then(|encoded| base64::engine::general_purpose::STANDARD.decode(encoded).ok()),
        (body, None) => body,
        (None, Some(_)) => None,
    };
    image_done(request, bytes.as_deref());
}

async fn serve(mut rx: UiReceiver<Ui>) {
    while let Some(message) = rx.next().await {
        match message {
            Ui::View(view) => update_view(view),
            Ui::Request { handle, id, method, url, auth, generation, body } => {
                spawn(request(handle, id, method, url, auth, generation, body));
            }
            Ui::Image { request, url, auth, fs_read } => {
                spawn(fetch_image(request, url, auth, fs_read));
            }
        }
    }
}

fn hub() -> UiSender<Ui> {
    let hub = global::<Hub>();
    if let Some(tx) = hub.get().0 {
        return tx;
    }
    let (tx, rx) = ui_channel();
    spawn(serve(rx));
    hub.set(Hub(Some(tx.clone())));
    tx
}

fn nonce() -> String {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    format!("{:x}-{:x}", nsh_core::time::unix_ms() as u64, COUNT.fetch_add(1, Ordering::Relaxed))
}

const DEFAULT_METRICS: Metrics = Metrics { cell: 7.2, line: 17.0, width: 360.0, font_size: 12.0 };

/// Open sessions: each a live transcript over the gateway's WebSocket.
#[module]
pub struct Session;

#[module]
impl Session {
    /// Opens a session of a saved gateway and returns its handle (the transcript view's `session` prop).
    pub fn open(host_id: String, session_id: String, _cx: &mut ModuleCx) -> Result<u32, String> {
        crate::gateways::load();
        let record = crate::gateways::records().into_iter().find(|r| r.id == host_id).ok_or("No such gateway")?;
        static NEXT: AtomicU32 = AtomicU32::new(1);
        let handle = NEXT.fetch_add(1, Ordering::Relaxed);
        let base = normalize_base_url(&record.base_url);
        let core = Core::new(0, true, nonce(), DEFAULT_METRICS, None, Some(format!("{base} {session_id}")));
        let (tx, rx) = unbounded_channel();
        let view = SessionView {
            handle,
            host_id: host_id.clone(),
            session_id: session_id.clone(),
            connection: "connecting".into(),
            ..SessionView::default()
        };
        set_view(view.clone());
        let mut worker = Worker {
            handle,
            session_id,
            api: record.api(),
            base,
            auth: record.auth_key,
            core,
            rx,
            tx: tx.clone(),
            ui: hub(),
            generation: 0,
            writer: None,
            wake: None,
            sinks: Vec::new(),
            view,
            started: Instant::now(),
        };
        registry().lock().unwrap_or_else(|p| p.into_inner()).insert(handle, tx);
        crate::pictures::start();
        let lane = crate::cast::register(handle, &host_id, crate::cast::peers_of(&host_id, &worker.session_id));
        let now_ms = nsh_core::time::unix_ms() as f64;
        runtime().spawn(async move {
            let core = Arc::clone(&worker.core);
            let mut effects = core.set_wall_clock(now_ms);
            effects.extend(core.set_navigation(true, true));
            effects.extend(core.set_hide_thinking(false));
            effects.extend(core.set_speaker_lane(Some(lane)));
            effects.extend(core.take_effects());
            worker.deliver(effects);
            worker.run().await;
        });
        Ok(handle)
    }

    /// Closes a session: its socket goes and its transcript is kept for the next open.
    pub fn close(handle: u32, _cx: &mut ModuleCx) {
        if let Some(tx) = registry().lock().unwrap_or_else(|p| p.into_inner()).remove(&handle) {
            let _ = tx.send(Cmd::Close);
        }
        crate::cast::forget(handle);
        let views = global::<Vec<SessionView>>();
        views.set(views.get().into_iter().filter(|v| v.handle != handle).collect());
    }

    /// Every open session's chrome, by handle.
    pub fn views(_cx: &mut ModuleCx) -> Signal<Vec<SessionView>> {
        global::<Vec<SessionView>>()
    }

    /// Sends a prompt.
    pub fn send(handle: u32, text: String) {
        act(handle, move |core| core.send(text, Vec::new()));
    }

    /// The session is on screen in the foreground app, or no longer: the room counts it only while it is.
    pub fn set_focused(handle: u32, focused: bool) {
        act(handle, move |core| core.set_focused(focused, now()));
    }

    /// The composer's message after an edit; only its length leaves the device, none in shell mode.
    pub fn draft_changed(handle: u32, text: String, shell_mode: bool) {
        act(handle, move |core| core.draft_changed(text, shell_mode, now()));
    }

    /// The composer left the screen: a draft it reported is cleared.
    pub fn draft_gone(handle: u32) {
        act(handle, move |core| core.draft_gone(now()));
    }

    /// Allows the pending approval.
    pub fn approve(handle: u32, request_id: String) {
        act(handle, move |core| core.approve(request_id, None));
    }

    /// Denies the pending approval, with a reason for the agent; `interrupt` also stops the turn.
    pub fn deny(handle: u32, request_id: String, message: Option<String>, interrupt: bool) {
        act(handle, move |core| core.deny(request_id, message, Some(interrupt)));
    }

    pub async fn answer_question(handle: u32, id: String, updated_at: f64, selections: Vec<crate::prompt::ParkedAnswer>) -> Result<(), String> {
        let (record, view) = session_of(handle)?;
        let generation = i64::from(view.conversation.ok_or("The session is not attached")?);
        let pack = view.questions.iter().find(|q| q.id == id && q.updated_at == updated_at).ok_or("The question changed. Review it again.")?;
        let items: Vec<_> = selections.into_iter().map(|s| wd_native::vm::prompt::ParkedAnswer {
            choices: s.choices, text: Some(s.text), skipped: s.skipped,
        }).collect();
        let body = wd_native::vm::prompt::pack_answer(updated_at as i64, pack.items.len(), &items).ok_or("Answer or skip each question.")?;
        let request = wd_native::rest::calls::answer_question(&view.session_id, &id, body, generation);
        crate::sessions::call(&record, request).await.map(|_| ())
    }

    /// Answers a question prompt: `selections[i]` answers question `i`.
    pub fn answer(handle: u32, request_id: String, selections: Vec<crate::prompt::Selection>) {
        let selections = selections.into_iter().map(Into::into).collect();
        act(handle, move |core| core.answer(request_id, selections));
    }

    /// Runs a shell_propose card's command as the reader left it, the secret piped to stdin ("" for none).
    pub fn run_proposal(handle: u32, request_id: String, command: String, stdin: String) {
        act(handle, move |core| core.run_proposal(request_id, command, stdin));
    }

    /// Puts a question aside to talk about it instead.
    pub fn dismiss_question(handle: u32, request_id: String) {
        act(handle, move |core| core.dismiss_question(request_id));
    }

    /// Switches the permission mode (a wire name); the gateway keeps it as the agent's setting.
    pub fn set_mode(handle: u32, mode: String) -> Result<(), String> {
        let mode = crate::pickers::mode_of(&mode).ok_or_else(|| format!("Unknown mode {mode}"))?;
        act(handle, move |core| core.set_permission_mode(mode));
        Ok(())
    }

    /// Switches the model; `null` goes back to the default.
    pub fn set_model(handle: u32, model: Option<String>) {
        act(handle, move |core| core.set_model(model));
    }

    /// Switches the reasoning effort; `null` goes back to the model's default.
    pub fn set_effort(handle: u32, effort: Option<String>) {
        act(handle, move |core| core.set_effort(effort));
    }

    /// Stops the running turn.
    pub fn interrupt(handle: u32) {
        act(handle, |core| core.interrupt());
    }

    /// Reconnects now instead of waiting for the next attempt.
    pub fn reconnect(handle: u32) {
        act(handle, |core| core.reconnect_now());
    }

    /// Sets the goal, or replaces it; `budget` is the token budget field's text ("" for none). Answers why it was
    /// refused, as a sentence.
    pub async fn set_goal(handle: u32, text: String, budget: String) -> Result<(), String> {
        goal_call(handle, |id, generation, view| {
            let caps = view.goals.as_ref().map(|g| CoreGoalCaps { pause: g.pause, budget: g.budget });
            let shown = view.goal.as_ref().and_then(|g| g.token_budget).map(|n| n as u64);
            let input = goal_dialog_input(&text, &budget, shown, caps)?;
            Ok(set_goal(id, &input, generation))
        })
        .await
    }

    /// Pauses the goal, or resumes it.
    pub async fn pause_goal(handle: u32, paused: bool) -> Result<(), String> {
        goal_call(handle, |id, generation, _| Ok(pause_goal(id, paused, generation))).await
    }

    pub async fn refresh_usage(handle: u32) {
        if let Ok((record, _)) = session_of(handle)
            && let Ok(body) = crate::sessions::call(&record, wd_native::rest::calls::list_profiles()).await
        {
            command(handle, Cmd::Profiles(body));
        }
    }

    /// The session's MCP servers, read now.
    pub async fn mcp_servers(handle: u32) -> Result<crate::mcp::McpList, String> {
        let (record, view) = session_of(handle)?;
        crate::mcp::servers(&record, &view, None).await
    }

    /// Runs `action` (`reconnect`, `enable`, `disable`) on a server; answers the list after it, its refusal included.
    pub async fn mcp_action(handle: u32, server: String, action: String) -> Result<crate::mcp::McpList, String> {
        let action = crate::mcp::action_of(&action).ok_or_else(|| format!("Unknown action {action}"))?;
        let (record, view) = session_of(handle)?;
        crate::mcp::servers(&record, &view, Some((server, action))).await
    }

    /// Clears the goal.
    pub async fn clear_goal(handle: u32) -> Result<(), String> {
        goal_call(handle, |id, generation, _| Ok(clear_goal(id, generation))).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn socket_panic_reports_the_lost_generation() {
        let (tx, mut rx) = unbounded_channel();
        let task = runtime().spawn(async move {
            let _lost = LostOnDrop { generation: 7, tx: &tx };
            panic!("verifier panicked");
        });
        assert!(runtime().block_on(task).unwrap_err().is_panic());
        assert!(matches!(rx.try_recv(), Ok(Cmd::Lost(7))));
    }

    #[test]
    fn invalid_handshake_reports_loss_once() {
        let (tx, mut rx) = unbounded_channel();
        runtime().block_on(connect(9, "invalid url".into(), String::new(), tx));
        assert!(matches!(rx.try_recv(), Ok(Cmd::Lost(9))));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn a_late_view_from_a_closed_session_is_dropped_and_an_open_one_replaced() {
        let open = SessionView { handle: 1, title: Some("old".into()), ..SessionView::default() };
        let mut list = vec![open];
        assert!(replace_existing(&mut list, SessionView { handle: 1, title: Some("new".into()), ..SessionView::default() }));
        assert!(!replace_existing(&mut list, SessionView { handle: 2, ..SessionView::default() }));
        assert_eq!((list.len(), list[0].title.as_deref()), (1, Some("new")));
    }
}
