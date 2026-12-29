use serde_json::{Value, json};
use std::path::Path;
use wd_native::controller::live::{Changed, ConnectionState, Effect, LiveSession, TranscriptSnapshot};
use wd_native::controller::replay::STALL_SECONDS;
use wd_native::controller::shell::ShellPhase;
use wd_native::controller::transcript::{Navigation, TranscriptView, Update};
use wd_native::expansion::TermPress;
use wd_native::planner::{Mark, Metrics, RAIL_CELLS, Role};
use wd_native::transcript::Item;
use wd_native::vt::VtKey;

const METRICS: Metrics = Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 };

struct Host {
    live: LiveSession,
    effects: Vec<Effect>,
    sent: Vec<Value>,
    opens: Vec<i64>,
}

impl Host {
    fn new() -> Self {
        Host::showing(None)
    }

    fn showing(history: Option<i64>) -> Self {
        let mut host = Host {
            live: LiveSession::new(0, true, "n".into(), METRICS, history),
            effects: Vec::new(),
            sent: Vec::new(),
            opens: Vec::new(),
        };
        host.drain();
        host
    }

    fn drain(&mut self) {
        loop {
            let effects = self.live.take_effects();
            if effects.is_empty() {
                return;
            }
            for effect in effects {
                match &effect {
                    Effect::Open { after_seq } => self.opens.push(*after_seq),
                    Effect::Send { id, text } => {
                        self.sent.push(serde_json::from_str(text).unwrap());
                        let id = *id;
                        self.live.send_done(id, true);
                    }
                    _ => {}
                }
                self.effects.push(effect);
            }
        }
    }

    fn open(&mut self) {
        self.live.opened();
        self.drain();
    }

    fn frame(&mut self, frame: Value, now: f64) {
        self.live.received(&frame.to_string(), now);
        self.drain();
    }

    fn attach(&mut self, replaying_from: i64, last_seq: i64, created_at: f64, now: f64) {
        self.frame(
            json!({"type": "attached", "protocolVersion": 1, "replayingFrom": replaying_from, 
                "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": created_at, "lastSeq": last_seq, "pendingPermissionCount": 0}}),
            now,
        );
    }

    fn events(&mut self, case: &str, now: f64) -> usize {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/conformance/{case}.events.jsonl"));
        let body = std::fs::read_to_string(path).unwrap();
        let mut count = 0;
        for line in body.lines().filter(|line| !line.is_empty()) {
            self.live.received(line, now);
            count += 1;
        }
        self.drain();
        count
    }

    fn close_and_reopen(&mut self) {
        self.live.closed(5.0);
        self.drain();
        self.live.tick(100.0);
        self.drain();
        self.open();
        self.attach(0, 0, 1.0, 100.0);
    }

    fn take(&mut self) -> Vec<Effect> {
        std::mem::take(&mut self.effects)
    }

    fn changed(&mut self) -> Changed {
        self.take().into_iter().fold(Changed::default(), |acc, effect| match effect {
            Effect::Changed(c) => Changed {
                transcript: acc.transcript || c.transcript,
                chrome: acc.chrome || c.chrome,
                progress: acc.progress || c.progress,
                shells: acc.shells || c.shells,
                frames: acc.frames || c.frames,
                prompt: acc.prompt || c.prompt,
                presence: acc.presence || c.presence,
                fresh_allows: acc.fresh_allows.into_iter().chain(c.fresh_allows).collect(),
                reactions: acc.reactions || c.reactions,
            },
            _ => acc,
        })
    }
}

// A whole capability record, as a protocol 2 gateway sends it, with `overrides` on top.
fn caps(overrides: Value) -> Value {
    let mut record = serde_json::to_value(wd_native::rest::ProfileEngine::Claude.capabilities()).unwrap();
    for (key, value) in overrides.as_object().unwrap() {
        record[key] = value.clone();
    }
    record
}

fn event_frame(seq: i64, body: Value) -> Value {
    let mut event = body;
    event["seq"] = json!(seq);
    event["ts"] = json!(1);
    json!({"type": "event", "event": event})
}

#[test]
fn a_polled_color_repaints_the_live_name_and_its_existing_speaker_heading() {
    let mut host = Host::new();
    host.open();
    host.live.set_speaker_lane(Some(Vec::new()));
    host.frame(
        json!({"type":"attached","protocolVersion":1,"replayingFrom":0,"session":{
            "id":"s1","status":"running","cwd":"/repo","createdAt":1,"lastSeq":0,"pendingPermissionCount":0,
            "agent":{"id":"a","name":"Scout","face":{"v":2,"animal":"fox","color":"mint"}}
        }}),
        1.0,
    );
    host.frame(
        event_frame(
            1,
            json!({"type":"assistant_message","uuid":"a1","parentToolUseId":null,
                "message":{"role":"assistant","content":[{"type":"text","text":"Ready"}]}}),
        ),
        2.0,
    );
    let check = |live: &LiveSession, hue| {
        assert_eq!(live.speaker_hue(live.session_info().unwrap()), hue);
        let view = live.view();
        assert!(
            view.lines(0)
                .iter()
                .any(|line| line.text == "Scout" && line.tail.inks.iter().any(|run| run.ink == wd_native::planner::Ink::Hue(hue)))
        );
    };
    check(&host.live, 174);
    host.take();
    host.live.set_speaker_color(Some(("a".into(), "rose".into())));
    host.drain();
    let changed = host.changed();
    assert!(changed.chrome && changed.transcript);
    check(&host.live, 355);
    host.live.set_speaker_color(Some(("other".into(), "rose".into())));
    host.drain();
    check(&host.live, 174);
}

#[test]
fn a_fresh_attach_holds_the_whole_replay_and_publishes_it_at_the_stated_seq() {
    let mut host = Host::new();
    host.open();
    assert_eq!(host.live.connection(), ConnectionState::Live);
    host.attach(0, 15, 1.0, 0.0);
    assert!(host.live.replaying());
    assert_eq!(host.live.replay_progress(), Some((0, 15)));
    assert_eq!(host.live.state().status.map(|s| s.raw()), Some("running"));
    host.take();
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/conformance/basic-turn.events.jsonl");
    let lines: Vec<String> = std::fs::read_to_string(path).unwrap().lines().map(str::to_owned).collect();
    assert_eq!(lines.len(), 15);
    for line in &lines[..14] {
        host.live.received(line, 0.05);
    }
    host.drain();
    assert!(host.live.replaying());
    assert!(host.live.state().items.is_empty());
    assert!(!host.changed().transcript);
    host.live.received(&lines[14], 0.2);
    host.drain();
    assert!(!host.live.replaying());
    assert_eq!(host.live.replay_progress(), None);
    assert_eq!(host.live.state().last_seq, 15);
    assert!(host.changed().transcript);
    assert!(!host.live.view().rows().rows.is_empty());
    assert!(host.live.item_for_seq(1).is_some());
}

#[test]
fn progress_moves_at_most_ten_times_a_second() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 100, 1.0, 0.0);
    host.take();
    for seq in 1..=10 {
        host.frame(event_frame(seq, json!({"type": "status_changed", "status": "running"})), 0.009 * seq as f64);
    }
    assert_eq!(host.live.replay_progress(), Some((0, 100)));
    host.frame(event_frame(11, json!({"type": "status_changed", "status": "running"})), 0.15);
    assert_eq!(host.live.replay_progress(), Some((11, 100)));
}

#[test]
fn a_stalled_replay_is_released_on_the_wake_the_host_was_asked_for() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 50, 1.0, 10.0);
    host.frame(event_frame(1, json!({"type": "status_changed", "status": "idle"})), 10.5);
    let wakes: Vec<f64> = host.take().into_iter().filter_map(|e| if let Effect::WakeAt(at) = e { Some(at) } else { None }).collect();
    assert_eq!(wakes.last(), Some(&(10.5 + STALL_SECONDS)));
    host.live.tick(10.5 + STALL_SECONDS - 0.01);
    host.drain();
    assert!(host.live.replaying());
    host.live.tick(10.5 + STALL_SECONDS);
    host.drain();
    assert!(!host.live.replaying());
    assert_eq!(host.live.state().last_seq, 1);
}

#[test]
fn live_events_after_the_hold_reach_the_state_and_the_view_at_once() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    assert!(!host.live.replaying());
    host.take();
    host.events("basic-turn", 1.0);
    assert_eq!(host.live.state().last_seq, 15);
    assert!(host.changed().transcript);
    assert!(!host.live.view().rows().rows.is_empty());
}

#[test]
fn the_speaker_lane_opens_turns_with_name_lines_and_seats_rows_on_the_rail() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("basic-turn", 1.0);
    let plain: Vec<usize> = (0..host.live.view().rows().len()).map(|row| host.live.view().lines(row).len()).collect();
    assert!(host.live.view().lines(0).iter().all(|line| line.tail.role == Role::Body && line.columns == 2));
    host.take();

    host.live.set_speaker_lane(Some(Vec::new()));
    host.live.tick(2.0);
    host.drain();
    assert!(host.changed().transcript);
    let view = host.live.view();
    let first = view.lines(0);
    assert_eq!((first[0].tail.role, first[0].text.as_str(), first[0].tail.face.as_str()), (Role::Heading, "You", "person:"));
    assert_eq!((first[0].columns, first[1].columns, first[1].tail.hue), (RAIL_CELLS, RAIL_CELLS, Some(128)));
    assert_eq!(first.len(), plain[0] + 1);
    assert_eq!(view.book().height(0), first.len() as f64 * METRICS.line);
    let named = (0..view.rows().len()).filter(|&row| view.lines(row).iter().any(|line| line.text == "Agent")).count();
    assert_eq!(named, 1, "the agent's turn is named once, where it opens");

    host.live.set_speaker_lane(None);
    host.live.tick(3.0);
    host.drain();
    assert_eq!((0..plain.len()).map(|row| host.live.view().lines(row).len()).collect::<Vec<_>>(), plain);
}

#[test]
fn a_read_mark_from_another_conversation_recaps_from_the_top() {
    let mut host = Host::new();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0,
            "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "pendingPermissionCount": 0, "conversation": 2}}),
        0.0,
    );
    host.events("basic-turn", 1.0);
    host.live.set_recap(Some(1), Some(2), None);
    host.live.tick(2.0);
    host.drain();
    assert!(host.live.view().recap_row().is_some());
    host.live.set_recap(Some(1), Some(1), None);
    host.live.tick(3.0);
    host.drain();
    assert_eq!(host.live.view().recap_row(), None);
}

#[test]
fn an_attach_from_another_log_drops_the_transcript_and_replays_from_zero() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("basic-turn", 1.0);
    host.live.closed(2.0);
    host.drain();
    host.live.tick(2.5);
    host.drain();
    assert_eq!(host.opens, [0, 15]);
    host.open();
    host.take();
    host.attach(15, 3, 1.0, 3.0);
    assert!(host.take().contains(&Effect::Close));
    assert_eq!(host.opens, [0, 15, 0]);
    assert!(host.live.state().items.is_empty());
    assert_eq!(host.live.state().last_seq, 0);
}

#[test]
fn a_new_created_at_is_another_log_too() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("basic-turn", 1.0);
    host.live.closed(2.0);
    host.live.tick(2.5);
    host.drain();
    host.open();
    host.attach(15, 40, 2.0, 3.0);
    assert_eq!(host.opens.last(), Some(&0));
}

#[test]
fn a_replayed_running_shell_is_verified_once_and_a_404_marks_it_missing() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.take();
    let shell = json!({"id": "sh_1", "sessionId": "s1", "ordinal": 1, "command": "npm run dev", "label": "npm run dev", "cwd": "/repo",
        "owner": "user", "status": "running", "startedAt": 1, "bytes": 0, "cols": 80, "rows": 24});
    let row = json!({"type": "user_message", "parentToolUseId": null, "synthetic": true, "replay": true, "shell": shell,
        "message": {"role": "user", "content": "<local-command-stdout>$ npm run dev\nlistening</local-command-stdout>"}});
    host.frame(event_frame(1, row.clone()), 1.0);
    host.frame(event_frame(2, row), 1.0);
    let verifies = requests(host.take());
    assert_eq!(verifies.len(), 1);
    assert_eq!((verifies[0].1, verifies[0].2.as_str()), ("GET", "/shells/sh_1"));
    host.live.responded(verifies[0].0, 404, "");
    host.drain();
    let missing = host.live.state().items.iter().any(|item| matches!(item, Item::Shell(shell) if shell.missing));
    assert!(missing);
    assert!(host.changed().transcript);
}

#[test]
fn a_gateway_never_reached_is_unreachable_and_a_lost_one_offline() {
    let mut host = Host::new();
    assert_eq!(host.live.connection(), ConnectionState::Connecting);
    let mut now = 0.0;
    for _ in 0..3 {
        host.live.closed(now);
        now += 20.0;
        host.live.tick(now);
        host.drain();
    }
    assert_eq!(host.live.connection(), ConnectionState::Unreachable);
    host.open();
    assert_eq!(host.live.connection(), ConnectionState::Live);
    for _ in 0..3 {
        host.live.closed(now);
        now += 20.0;
        host.live.tick(now);
        host.drain();
    }
    assert_eq!(host.live.connection(), ConnectionState::Offline);
}

#[test]
fn expanding_a_truncated_result_fetches_it_and_the_text_lands() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("tool-result-truncated-and-images", 1.0);
    host.take();
    let item = host.live.state().items.iter().position(|item| item.id() == "toolu_big").unwrap();
    let row = host.live.view().row_index_for_item(item);
    host.live.press(&TermPress::ExpandFull("toolu_big".into()), row);
    host.drain();
    let fetch = requests(host.take()).pop().expect("a result fetch");
    assert_eq!(fetch.1, "GET");
    assert!(fetch.2.starts_with("/events/") && fetch.2.ends_with("/result?toolUseId=toolu_big&imageRefs=1"), "{}", fetch.2);
    host.live.responded(
        fetch.0,
        200,
        r#"{"seq": 3, "toolUseId": "toolu_big", "content": [{"type": "text", "text": "the whole log"}], "isError": false}"#,
    );
    host.drain();
    let text = host.live.state().items.iter().find_map(|item| match item {
        Item::ToolCall(call) if &*call.id == "toolu_big" => call.result.as_ref().map(|r| r.text.to_string()),
        _ => None,
    });
    assert_eq!(text.as_deref(), Some("the whole log"));
    assert!(!host.live.view().expansion().is_fetching("toolu_big"));
}

#[test]
fn commands_go_out_through_the_connection_and_stray_shell_frames_are_dropped() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.live.send("hello".into(), Vec::new());
    host.live.interrupt();
    host.drain();
    assert_eq!(host.sent, [json!({"type": "user_message", "text": "hello", "clientId": "n.1"}), json!({"type": "interrupt"})]);
    host.take();
    host.frame(json!({"type": "shell_output", "shellId": "sh_1", "data": "hi"}), 1.0);
    assert!(!host.changed().shells);
    assert_eq!(host.live.queued(), 1);
    host.frame(json!({"type": "ack", "clientId": "n.1"}), 1.0);
    assert_eq!(host.live.queued(), 0);
}

#[test]
fn a_protocol_error_and_a_mismatch_reach_the_chrome() {
    let mut host = Host::new();
    host.open();
    host.frame(json!({"type": "protocol_error", "message": "nope"}), 0.0);
    assert!(host.changed().chrome);
    assert_eq!(host.live.take_protocol_error().as_deref(), Some("nope"));
    host.frame(
        json!({"type": "attached", "protocolVersion": 99, "replayingFrom": 0,
            "session": {"id": "s1", "status": "idle", "cwd": "/repo", "createdAt": 1, "lastSeq": 0, "pendingPermissionCount": 0}}),
        0.0,
    );
    assert_eq!(host.live.protocol_mismatch(), Some(99));
}

fn shell_record(status: &str, exit_code: Option<i32>) -> Value {
    let mut shell = json!({"id": "sh_1", "sessionId": "s1", "ordinal": 3, "command": "npm run dev\n--port 1", "label": "", "cwd": "/repo",
        "owner": "user", "status": status, "startedAt": 1, "bytes": 0, "cols": 80, "rows": 24});
    if let Some(code) = exit_code {
        shell["exitCode"] = json!(code);
    }
    shell
}

fn shell_frames(host: &mut Host) -> Vec<Value> {
    std::mem::take(&mut host.sent).into_iter().filter(|frame| frame["type"].as_str().is_some_and(|t| t.starts_with("shell_"))).collect()
}

#[test]
fn an_open_shell_feeds_its_own_screen_and_answers_the_pty() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.live.open_shell("sh_1", None, 10, 2);
    host.drain();
    assert_eq!(shell_frames(&mut host), [json!({"type": "shell_attach", "shellId": "sh_1", "cols": 20, "rows": 4})]);
    let shell = host.live.shell("sh_1").unwrap();
    assert_eq!((shell.title(), shell.status_text()), ("Shell".to_owned(), "connecting…".to_owned()));
    host.live.shell_text("sh_1", "early");
    host.drain();
    assert!(shell_frames(&mut host).is_empty());

    host.take();
    host.frame(
        json!({"type": "shell_attached", "shellId": "sh_1", "shell": shell_record("running", None), "cols": 80, "rows": 24,
        "scrollback": "hello\u{1b}[6n"}),
        1.0,
    );
    assert!(host.changed().shells);
    let shell = host.live.shell("sh_1").unwrap();
    assert_eq!(shell.phase(), &ShellPhase::Live);
    assert_eq!(shell.size(), (80, 24));
    assert_eq!((shell.screen().cols, shell.screen().rows), (80, 24));
    assert_eq!(shell.title(), "#3 npm run dev");
    assert!(shell.can_type());
    assert_eq!(shell_frames(&mut host), [json!({"type": "shell_input", "shellId": "sh_1", "data": "\u{1b}[1;6R"})]);

    host.live.shell_key("sh_1", VtKey::Enter);
    host.live.shell_paste("sh_1", "a\nb");
    host.live.shell_resize("sh_1", 80, 24);
    host.live.shell_resize("sh_1", 100, 30);
    host.drain();
    assert_eq!(
        shell_frames(&mut host),
        [
            json!({"type": "shell_input", "shellId": "sh_1", "data": "\r"}),
            json!({"type": "shell_input", "shellId": "sh_1", "data": "a\rb"}),
            json!({"type": "shell_resize", "shellId": "sh_1", "cols": 100, "rows": 30}),
        ]
    );

    let before = host.live.shell("sh_1").unwrap().revision();
    host.frame(json!({"type": "shell_output", "shellId": "sh_1", "data": "more"}), 1.0);
    assert!(host.live.shell("sh_1").unwrap().revision() > before);
    assert!(host.changed().shells);
}

#[test]
fn a_detach_ends_the_stream_and_the_record_says_why() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.live.open_shell("sh_1", None, 80, 24);
    host.frame(
        json!({"type": "shell_attached", "shellId": "sh_1", "shell": shell_record("running", None), "cols": 80, "rows": 24,
        "scrollback": ""}),
        1.0,
    );
    host.take();
    host.frame(json!({"type": "shell_detached", "shellId": "sh_1", "reason": "backpressure"}), 1.0);
    let verify = requests(host.take()).pop().expect("a verify");
    assert_eq!(verify.2, "/shells/sh_1");
    let shell = host.live.shell("sh_1").unwrap();
    assert_eq!((shell.status_text(), shell.can_type()), ("backpressure".to_owned(), false));

    host.live.responded(verify.0, 200, &json!({"shell": shell_record("exited", Some(1))}).to_string());
    host.drain();
    assert!(host.changed().shells);
    let shell = host.live.shell("sh_1").unwrap();
    assert_eq!((shell.status_text(), shell.is_running()), ("exit 1".to_owned(), false));

    shell_frames(&mut host);
    host.close_and_reopen();
    assert!(shell_frames(&mut host).is_empty());
}

#[test]
fn a_reconnect_reattaches_a_watching_shell_at_its_current_size_and_a_closed_one_never() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.live.open_shell("sh_1", None, 80, 24);
    host.live.shell_resize("sh_1", 90, 20);
    host.drain();
    shell_frames(&mut host);
    host.close_and_reopen();
    assert_eq!(shell_frames(&mut host), [json!({"type": "shell_attach", "shellId": "sh_1", "cols": 90, "rows": 20})]);

    host.live.close_shell("sh_1");
    host.drain();
    assert_eq!(shell_frames(&mut host), [json!({"type": "shell_detach", "shellId": "sh_1"})]);
    assert!(host.live.shell("sh_1").is_none());
    host.close_and_reopen();
    assert!(shell_frames(&mut host).is_empty());
}

#[test]
fn kill_asks_the_platform_and_leaves_the_stream_alone() {
    let mut host = Host::new();
    host.open();
    host.live.open_shell("sh_1", None, 80, 24);
    host.drain();
    host.take();
    host.live.kill_shell("sh_1");
    let kill = requests(host.live.take_effects()).pop().expect("a kill");
    assert_eq!((kill.1, kill.2.as_str()), ("POST", "/shells/sh_1/kill"));
    assert!(host.live.shell("sh_1").unwrap().is_attached());
}

fn frame_rows(items: &[Item], task_id: &str) -> Vec<String> {
    let frame_items = wd_native::rows::subagent_items(items, task_id);
    let task = wd_native::rows::subagent_task(items, task_id);
    let mut view = TranscriptView::new(METRICS, Some(task_id.into()));
    view.update(Update {
        items: &frame_items,
        metrics: METRICS,
        pending_approvals: 0,
        frame_task: task.as_deref(),
        hide_thinking: false,
        now_ms: 0.0,
    });
    view.rows().rows.iter().map(|row| row.key().into_owned()).collect()
}

fn keys(view: &TranscriptView) -> Vec<String> {
    view.rows().rows.iter().map(|row| row.key().into_owned()).collect()
}

#[test]
fn a_frame_folds_the_subagents_own_items_and_follows_the_stream() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("subagent", 1.0);
    host.take();
    host.live.open_frame("toolu_task");
    host.drain();
    assert!(host.changed().frames);
    let frame = host.live.frame("toolu_task").unwrap();
    assert_eq!(keys(frame), frame_rows(&host.live.state().items, "toolu_task"));
    assert!(keys(frame).iter().all(|key| !key.starts_with("task:")));

    let before = keys(host.live.frame("toolu_task").unwrap()).len();
    let child = json!({"type": "assistant_message", "message": {"role": "assistant", "content": [{"type": "text", "text": "Done."}]},
        "parentToolUseId": "toolu_task", "uuid": "a-99"});
    host.frame(event_frame(14, child), 2.0);
    assert!(host.changed().frames);
    assert_eq!(keys(host.live.frame("toolu_task").unwrap()).len(), before + 1);

    host.live.close_frame("toolu_task");
    host.drain();
    assert!(host.changed().frames);
    assert!(host.live.frame("toolu_task").is_none());
}

#[test]
fn a_frame_opened_during_a_streaming_thought_draws_it_live_at_once() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("subagent", 1.0);
    let delta = json!({"type": "stream_delta", "event": {"type": "content_block_delta", "index": 0,
        "delta": {"type": "thinking_delta", "thinking": "Weighing it."}}, "parentToolUseId": "toolu_task", "uuid": "d-1"});
    host.frame(event_frame(14, json!({"type": "status_changed", "status": "running"})), 2.0);
    host.frame(event_frame(15, delta), 2.0);
    host.live.open_frame("toolu_task");
    let frame = host.live.frame("toolu_task").unwrap();
    let marks: Vec<Mark> = (0..frame.rows().rows.len()).flat_map(|row| frame.plan(row)).map(|line| line.tail.mark).collect();
    assert!(marks.contains(&Mark::ThinkingLive));
    assert!(!marks.contains(&Mark::Thinking));
}

#[test]
fn a_press_inside_a_frame_expands_there_and_navigates_through_the_session() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("subagent", 1.0);
    host.live.open_frame("toolu_task");
    host.take();
    let frame = host.live.frame("toolu_task").unwrap();
    let row = frame.rows().rows.iter().position(|row| row.key().contains("toolu_ls")).expect("ls row");
    let key = frame.row(row).map(wd_native::expansion::row_expansion_keys).unwrap_or_default();
    let toggle = TermPress::Toggle(key.into_iter().next().expect("expandable"));
    host.live.frame_press("toolu_task", &toggle, row);
    host.drain();
    assert!(host.changed().frames);
    assert!(!host.live.frame("toolu_task").unwrap().expansion().is_empty());
    assert!(host.live.view().expansion().is_empty());

    host.live.set_navigation(Navigation { subagents: true, shells: true });
    host.live.frame_press("toolu_task", &TermPress::KillShell("sh_9".into()), 0);
    assert_eq!(requests(host.live.take_effects()).pop().map(|r| r.2), Some("/shells/sh_9/kill".to_owned()));
}

#[test]
fn a_frame_strip_reads_the_spawning_call_and_a_missing_task_says_so() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("subagent", 1.0);
    let strip = host.live.frame_strip("toolu_task");
    assert!(strip.status.is_some());
    assert_ne!(strip.name, "Sub-agent");
    let missing = host.live.frame_strip("toolu_nowhere");
    assert_eq!((missing.name.as_str(), missing.status), ("Sub-agent", None));
}

#[test]
fn a_tool_call_resolves_to_the_row_that_holds_it() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("subagent", 1.0);
    let row = host.live.row_for_tool_call("toolu_task").expect("the task row");
    assert!(host.live.view().rows().rows[row].key().contains("toolu_task"));
    assert_eq!(host.live.row_for_tool_call("toolu_nowhere"), None);
}

#[test]
fn a_nested_task_inside_a_frame_expands_instead_of_opening_a_takeover() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("subagent", 1.0);
    host.live.set_navigation(Navigation { subagents: true, shells: true });
    host.live.open_frame("toolu_task");
    host.take();
    host.live.frame_press("toolu_task", &TermPress::OpenSubagent("toolu_inner".into()), 0);
    let effects = host.live.take_effects();
    assert!(!effects.iter().any(|effect| matches!(effect, Effect::OpenSubagent { .. })));
    host.live.press(&TermPress::OpenSubagent("toolu_task".into()), 0);
    assert!(host.live.take_effects().iter().any(|effect| matches!(effect, Effect::OpenSubagent { .. })));
}

fn requests(effects: Vec<Effect>) -> Vec<(u64, &'static str, String)> {
    effects
        .into_iter()
        .filter_map(|effect| match effect {
            Effect::Request { id, method, path, scoped: true, .. } => Some((id, method, path)),
            _ => None,
        })
        .collect()
}

#[test]
fn a_failed_result_fetch_lets_a_later_press_try_again() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.events("tool-result-truncated-and-images", 1.0);
    host.take();
    let item = host.live.state().items.iter().position(|item| item.id() == "toolu_big").unwrap();
    let row = host.live.view().row_index_for_item(item);
    host.live.press(&TermPress::ExpandFull("toolu_big".into()), row);
    host.drain();
    let fetch = requests(host.take()).pop().expect("a result fetch");
    host.live.press(&TermPress::ExpandFull("toolu_big".into()), row);
    assert!(requests(host.live.take_effects()).is_empty(), "one fetch at a time");
    host.live.responded(fetch.0, 0, "");
    host.drain();
    assert!(!host.live.view().expansion().is_fetching("toolu_big"));
    host.live.responded(fetch.0, 200, "{}");
    host.live.press(&TermPress::ExpandFull("toolu_big".into()), row);
    host.drain();
    assert_eq!(requests(host.take()).len(), 1);
}

#[test]
fn a_verify_that_got_no_answer_may_be_asked_again() {
    let mut host = Host::new();
    host.open();
    host.live.open_shell("sh_1", None, 80, 24);
    host.drain();
    host.frame(
        json!({"type": "shell_attached", "shellId": "sh_1", "shell": shell_record("running", None), "cols": 80, "rows": 24,
        "scrollback": ""}),
        1.0,
    );
    host.take();
    host.frame(json!({"type": "shell_detached", "shellId": "sh_1", "reason": "backpressure"}), 1.0);
    let verify = requests(host.take()).pop().expect("a verify");
    host.live.responded(verify.0, 502, "");
    host.frame(json!({"type": "shell_detached", "shellId": "sh_1", "reason": "backpressure"}), 1.0);
    assert_eq!(requests(host.take()).len(), 1);
}

#[test]
fn a_status_event_reaches_the_chrome_and_an_unchanged_one_does_not() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    assert!(host.live.chrome().busy);
    host.take();
    host.frame(event_frame(1, json!({"type": "status_changed", "status": "idle"})), 1.0);
    assert!(host.changed().chrome);
    assert!(!host.live.chrome().busy);
    assert_eq!(host.live.chrome().status_label, "Idle");
    host.frame(event_frame(2, json!({"type": "status_changed", "status": "idle"})), 2.0);
    assert!(!host.changed().chrome);
}

#[test]
fn a_session_without_reported_models_offers_its_profile_catalog_and_switches_over_the_socket() {
    let mut host = Host::new();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, 
            "session": {"id": "s1", "status": "idle", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "pendingPermissionCount": 0, "profile": "codex",
                "model": "gpt-5.6", "effort": "high", "permissionMode": "default", "canBypassPermissions": false,
                "capabilities": caps(json!({"permissionModes": ["default", "bypassPermissions", "acceptEdits"], "reasoningEfforts": ["low", "high"]}))}}),
        0.0,
    );
    let catalog = host.take().into_iter().find_map(|effect| match effect {
        Effect::Request { id, method: "GET", path, scoped: false, .. } if path == "/profiles" => Some(id),
        _ => None,
    });
    let id = catalog.expect("the catalog is fetched once the profile is known");
    assert!(host.live.model_picker().main.is_empty());
    let body = json!({"profiles": [{"name": "other", "models": []}, {"name": "codex", "models": [
        {"value": "gpt-5.6", "displayName": "GPT-5.6", "reasoningEfforts": ["low", "medium", "high"]},
        {"value": "gpt-5.5", "displayName": "GPT-5.5"}]}]});
    host.live.responded(id, 200, &body.to_string());
    host.drain();
    assert!(host.changed().chrome);
    let picker = host.live.model_picker();
    let titles: Vec<&str> = picker.main.iter().map(|row| row.title.as_str()).collect();
    assert_eq!(titles, ["GPT-5.6"]);
    assert!(picker.main[0].selected);
    assert_eq!(picker.efforts.len(), 4);
    assert_eq!(host.live.chrome().model_label.as_deref(), Some("GPT-5.6 \u{00B7} high"));
    let modes = host.live.mode_picker();
    assert!(modes.rows.last().unwrap().disabled && modes.rows[0].is_default && modes.rows[0].selected);

    host.live.set_model(Some("gpt-5.5".into()));
    host.live.set_effort(None);
    host.drain();
    let sent: Vec<&str> = host.sent.iter().filter_map(|frame| frame["type"].as_str()).collect();
    assert!(sent.ends_with(&["set_model", "set_effort"]), "{sent:?}");

    host.close_and_reopen();
    assert!(host.take().iter().all(|effect| !matches!(effect, Effect::Request { scoped: false, .. })));
}

#[test]
fn a_failed_catalog_fetch_is_retried_on_the_next_attach_but_a_missing_route_is_not() {
    let attached = json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, 
        "session": {"id": "s1", "status": "idle", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "pendingPermissionCount": 0, "profile": "codex"}});
    let catalog = |effects: Vec<Effect>| {
        effects.into_iter().find_map(|effect| match effect {
            Effect::Request { id, method: "GET", path, scoped: false, .. } if path == "/profiles" => Some(id),
            _ => None,
        })
    };
    for (status, retried) in [(0, true), (503, true), (404, false)] {
        let mut host = Host::new();
        host.open();
        host.frame(attached.clone(), 0.0);
        let id = catalog(host.take()).expect("the first attach fetches the catalog");
        host.live.responded(id, status, "");
        host.drain();
        host.take();
        host.live.closed(5.0);
        host.drain();
        host.live.tick(100.0);
        host.drain();
        host.open();
        host.frame(attached.clone(), 101.0);
        let again = catalog(host.take());
        assert_eq!(again.is_some(), retried, "status {status}");
        if let Some(id) = again {
            let body = json!({"profiles": [{"name": "codex", "models": [{"value": "gpt-5.6", "displayName": "GPT-5.6"}]}]});
            host.live.responded(id, 200, &body.to_string());
            host.drain();
            assert_eq!(host.live.model_picker().main.len(), 1, "status {status}");
        }
    }
}

#[test]
fn sleep_stays_off_from_the_send_until_the_session_answers_and_lists_flag_the_chrome() {
    let mut host = Host::new();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, 
            "session": {"id": "s1", "status": "idle", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "pendingPermissionCount": 0, "sdkSessionId": "sdk",
                "capabilities": caps(json!({"engineSleep": true, "attachments": ["image"]}))}}),
        0.0,
    );
    host.frame(event_frame(1, json!({"type": "status_changed", "status": "idle"})), 1.0);
    let chrome = host.live.chrome();
    assert!(chrome.can_sleep);
    assert_eq!((chrome.cwd.as_deref(), chrome.attachment_kinds), (Some("/repo"), vec!["image".to_owned()]));
    host.take();
    host.live.sleep();
    host.drain();
    assert!(host.changed().chrome);
    assert!(!host.live.chrome().can_sleep);
    host.frame(event_frame(2, json!({"type": "engine_sleep", "asleep": true})), 2.0);
    assert!(!host.live.chrome().can_sleep);
    host.frame(event_frame(3, json!({"type": "engine_sleep", "asleep": false})), 3.0);
    assert!(host.live.chrome().can_sleep);

    host.take();
    host.frame(event_frame(4, json!({"type": "skills", "skills": [{"name": "pdf", "enabled": true}]})), 4.0);
    assert!(host.changed().chrome);
    assert_eq!(host.live.skills()[0].name, "pdf");
    host.frame(
        event_frame(5, json!({"type": "capabilities", "models": [], "commands": [{"name": "review", "argumentHint": "<pr>"}]})),
        5.0,
    );
    assert!(host.changed().chrome);
    assert_eq!(host.live.commands()[0].argument_hint.as_deref(), Some("<pr>"));
}

fn attach_past(host: &mut Host, replaying_from: i64, last_seq: i64, now: f64) {
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": replaying_from,
            "session": {"id": "s1", "status": "closed", "cwd": "/repo", "createdAt": 1.0, "lastSeq": last_seq, "epoch": 1,
                "pendingPermissionCount": 0, "agent": {"id": "s1", "name": "WD-Test"}}}),
        now,
    );
}

#[test]
fn a_past_conversation_draws_read_only_and_never_offers_a_cut() {
    let mut host = Host::showing(Some(1));
    host.open();
    attach_past(&mut host, 0, 0, 0.0);
    let chrome = host.live.chrome();
    assert!(chrome.historical);
    assert!(!chrome.enabled);
    assert!(!chrome.can_new_conversation);
    assert_eq!(chrome.agent_id, None);
    assert_eq!(chrome.conversation, Some(1));
}

#[test]
fn a_past_conversation_resumes_its_replay_on_a_reconnect() {
    let mut host = Host::showing(Some(1));
    host.open();
    attach_past(&mut host, 0, 15, 0.0);
    host.events("basic-turn", 1.0);
    host.live.closed(2.0);
    host.live.tick(2.5);
    host.drain();
    host.open();
    attach_past(&mut host, 15, 15, 3.0);
    assert_eq!(host.opens.last(), Some(&15));
    assert!(!host.live.state().items.is_empty());
}

#[test]
fn every_live_session_offers_new_conversation_and_says_why_it_waits() {
    let mut host = Host::new();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0,
            "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "pendingPermissionCount": 0,
                "conversation": 2, "agent": {"id": "s1", "name": "WD-Test"}}}),
        0.0,
    );
    let chrome = host.live.chrome();
    assert!(chrome.can_new_conversation);
    assert_eq!(chrome.conversation, Some(2));
    assert_eq!(chrome.agent_id.as_deref(), Some("s1"));
    assert_eq!(chrome.agent_name.as_deref(), Some("WD-Test"));
    assert_eq!(chrome.new_conversation_blocked.as_deref(), Some("Finish or stop the current turn first"));
    assert_eq!(host.live.past_view(None), None);
    let mut plain = Host::new();
    plain.open();
    plain.attach(0, 0, 1.0, 0.0);
    assert!(plain.live.chrome().can_new_conversation);
}

#[test]
fn a_past_conversation_names_the_current_one_and_a_closed_session() {
    use wd_native::vm::conversations::{CurrentConversation, PastKind};
    let mut host = Host::showing(Some(1));
    host.open();
    attach_past(&mut host, 0, 0, 0.0);
    assert_eq!(host.live.past_view(None).unwrap().kind, PastKind::Past);
    let moved = CurrentConversation { conversation: Some(3), retired: None };
    assert_eq!(host.live.past_view(Some(&moved)).unwrap().current, Some(3));
    let closed = CurrentConversation { conversation: None, retired: Some(true) };
    assert_eq!(host.live.past_view(Some(&closed)).unwrap().kind, PastKind::Deleted);
}

#[test]
fn a_refused_prompt_is_handed_back_once() {
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1.0, 0.0);
    host.live.send("hello".into(), Vec::new());
    host.drain();
    host.take();
    host.frame(json!({"type": "ack", "clientId": "n.1", "notDelivered": true}), 1.0);
    assert!(host.changed().chrome);
    let back = host.live.take_undelivered();
    assert_eq!(back.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), ["hello"]);
    assert!(host.live.take_undelivered().is_empty());
}

#[test]
fn a_kill_names_the_conversation_it_was_meant_for() {
    let mut host = Host::new();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0,
            "session": {"id": "s1", "status": "idle", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "pendingPermissionCount": 0, "conversation": 4}}),
        0.0,
    );
    host.take();
    host.live.kill_shell("sh_1");
    let generation = host.live.take_effects().into_iter().find_map(|effect| match effect {
        Effect::Request { method: "POST", generation, .. } => Some(generation),
        _ => None,
    });
    assert_eq!(generation, Some(Some(4)));
}

fn attach_epoch(host: &mut Host, replaying_from: i64, last_seq: i64, epoch: i64) {
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": replaying_from,
            "session": {"id": "s1", "status": "idle", "cwd": "/repo", "createdAt": 1.0, "lastSeq": last_seq, "epoch": epoch,
                "pendingPermissionCount": 0}}),
        1.0,
    );
}

fn closed_snapshot() -> TranscriptSnapshot {
    let mut host = Host::new();
    host.open();
    attach_epoch(&mut host, 0, 15, 3);
    host.events("basic-turn", 1.0);
    host.live.snapshot().expect("a replayed session leaves a snapshot")
}

fn resumed(snapshot: TranscriptSnapshot) -> Host {
    let mut host =
        Host { live: LiveSession::resume(snapshot, true, "n".into(), METRICS), effects: Vec::new(), sent: Vec::new(), opens: Vec::new() };
    host.drain();
    host
}

#[test]
fn a_resumed_session_draws_its_snapshot_at_once_and_asks_only_for_what_came_after() {
    let snapshot = closed_snapshot();
    assert_eq!(snapshot.last_seq(), 15);
    let mut host = resumed(snapshot);
    assert_eq!(host.opens, [15]);
    assert!(!host.live.view().rows().is_empty());
    assert_eq!(host.live.replay_progress(), Some((15, 0)));
    host.open();
    attach_epoch(&mut host, 15, 15, 3);
    assert_eq!(host.opens, [15]);
    assert_eq!(host.live.state().last_seq, 15);
    assert!(!host.live.state().items.is_empty());
    assert_eq!(host.live.replay_progress(), None);
}

#[test]
fn a_resume_holds_what_came_after_behind_a_progress_bar_until_it_lands() {
    let mut host = resumed(closed_snapshot());
    host.open();
    attach_epoch(&mut host, 15, 17, 3);
    assert_eq!(host.live.replay_progress(), Some((15, 17)));
    let more = |seq: i64| {
        event_frame(
            seq,
            json!({"type": "user_message", "message": {"role": "user", "content": "more"}, "parentToolUseId": null, "uuid": format!("u{seq}")}),
        )
    };
    let shown = host.live.state().items.len();
    host.frame(more(16), 2.0);
    assert_eq!(host.live.state().items.len(), shown);
    host.frame(more(17), 2.0);
    assert_eq!(host.live.replay_progress(), None);
    assert_eq!(host.live.state().last_seq, 17);
    assert!(host.live.state().items.len() > shown);
}

#[test]
fn a_resume_into_a_renumbered_log_drops_the_snapshot_and_replays_from_zero() {
    let mut host = resumed(closed_snapshot());
    host.open();
    attach_epoch(&mut host, 15, 20, 4);
    assert_eq!(host.opens, [15, 0]);
    assert!(host.live.state().items.is_empty());
}

#[test]
fn a_past_conversation_or_an_empty_log_leaves_no_snapshot() {
    let mut past = Host::showing(Some(1));
    past.open();
    attach_past(&mut past, 0, 15, 0.0);
    past.events("basic-turn", 1.0);
    assert!(past.live.snapshot().is_none());
    let mut empty = Host::new();
    empty.open();
    attach_epoch(&mut empty, 0, 0, 1);
    assert!(empty.live.snapshot().is_none());
}

#[test]
fn a_stored_snapshot_reads_back_as_the_same_transcript() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/conformance");
    let mut corpora: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.strip_suffix(".events.jsonl").map(str::to_owned))
        .collect();
    corpora.sort();
    assert!(corpora.len() > 20);
    for corpus in &corpora {
        let mut host = Host::new();
        host.open();
        attach_epoch(&mut host, 0, 0, 3);
        host.events(corpus, 1.0);
        let Some(snapshot) = host.live.snapshot() else { continue };
        let bytes = snapshot.encode("1.0 (7)", "gw s1");
        let read = TranscriptSnapshot::decode(&bytes, "1.0 (7)", "gw s1").expect(corpus);
        assert_eq!(read.encode("1.0 (7)", "gw s1"), bytes, "{corpus}");
        let (before, after) = (resumed(snapshot), resumed(read));
        assert_eq!(before.live.state().items, after.live.state().items, "{corpus}");
        assert_eq!(before.live.view().rows().len(), after.live.view().rows().len(), "{corpus}");
    }
}

#[test]
fn a_stored_snapshot_from_another_build_or_session_reads_as_nothing() {
    let bytes = closed_snapshot().encode("1.0 (7)", "gw s1");
    assert!(TranscriptSnapshot::decode(&bytes, "1.0 (8)", "gw s1").is_none());
    assert!(TranscriptSnapshot::decode(&bytes, "1.0 (7)", "gw s2").is_none());
    assert!(TranscriptSnapshot::decode(b"{\"format\":0}", "1.0 (7)", "gw s1").is_none());
}

#[test]
fn activity_starts_at_attach_and_ignores_replay_on_every_connection() {
    let mut host = Host::new();
    host.open();
    for (last, text) in [(2, "Editing a.ts"), (4, "Reading b.ts")] {
        host.frame(
            json!({"type":"attached","protocolVersion":1,"replayingFrom":last-2,"session":{
                "id":"s1","status":"running","cwd":"/repo","createdAt":1,"lastSeq":last,"pendingPermissionCount":0,
                "activity":{"text":text,"since":100}
            }}),
            0.0,
        );
        let fresh = json!({"type":"status_changed","status":"running","fresh":true});
        host.frame(event_frame(last, fresh.clone()), 1.0);
        assert_eq!(host.live.chrome().live.unwrap().text, text);
        host.changed();
        host.frame(event_frame(last + 1, fresh), 2.0);
        assert!(host.changed().chrome);
        let live = host.live.chrome().live.unwrap();
        assert_eq!(live.text, "Thinking");
        assert_eq!(live.since, Some(1.0));
        host.live.closed(5.0);
        host.drain();
        host.live.tick(100.0);
        host.drain();
        host.open();
    }
}

fn presence_host() -> Host {
    let mut host = Host::new();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, "presence": {"selfKey": "me"},
            "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "conversation": 2, "pendingPermissionCount": 0}}),
        1.0,
    );
    host.sent.clear();
    host
}

fn hints(host: &mut Host) -> Vec<Value> {
    std::mem::take(&mut host.sent).into_iter().filter(|frame| frame["type"] == "presence" || frame["type"] == "typing").collect()
}

#[test]
fn a_new_picture_version_counts_as_a_presence_change_with_no_company() {
    let mut host = presence_host();
    let solo = |version: i64| json!({"type": "presence", "conversation": 2, "pictureVersion": version, "viewers": [{"key": "me", "name": "Toby", "hue": 30}], "typing": []});
    host.frame(solo(1), 2.0);
    host.changed();
    assert_eq!((host.live.presence(), host.live.picture_version()), (None, Some(1)));
    host.frame(solo(1), 3.0);
    assert!(!host.changed().presence);
    host.frame(solo(2), 4.0);
    assert!(host.changed().presence);
    assert_eq!(host.live.picture_version(), Some(2));
}

#[test]
fn presence_shows_company_and_expires_typing() {
    let mut host = presence_host();
    let viewers = json!([{"key": "me", "name": "Toby", "hue": 30}, {"key": "dan", "name": "Dan", "hue": 200}]);
    host.frame(json!({"type": "presence", "conversation": 2, "viewers": [{"key": "me", "name": "Toby", "hue": 30}], "typing": []}), 2.0);
    assert_eq!(host.live.presence(), None);
    host.effects.clear();
    host.frame(
        json!({"type": "presence", "conversation": 2, "viewers": viewers, "typing": [{"key": "dan", "length": 30, "ttlMs": 6000}]}),
        3.0,
    );
    assert!(host.effects.iter().any(|effect| matches!(effect, Effect::WakeAt(at) if (*at - 9.0).abs() < 1e-9)));
    assert!(host.changed().presence);
    let bar = host.live.presence().unwrap();
    assert_eq!((bar.count, bar.more, bar.faces.len(), bar.label.as_str()), (2, 0, 2, "2 here: Toby, Dan"));
    assert_eq!((bar.typists.len(), bar.typists[0].bar_ch, bar.typing_keys.clone()), (1, 5, vec!["dan".to_owned()]));
    host.live.tick(9.5);
    host.drain();
    assert!(host.changed().presence);
    assert!(host.live.presence().unwrap().typists.is_empty());
    host.frame(json!({"type": "presence", "conversation": 1, "viewers": [], "typing": []}), 10.0);
    assert!(host.live.presence().is_some());
    host.frame(json!({"type": "presence", "conversation": 2, "ended": true, "viewers": [], "typing": []}), 11.0);
    assert_eq!((host.live.presence(), host.live.presence_key()), (None, None));
}

#[test]
fn focus_publishes_a_renewed_lease_and_throttled_draft_lengths() {
    let mut host = presence_host();
    host.live.draft_changed("ignored", false, 1.0);
    host.drain();
    assert!(hints(&mut host).is_empty());
    host.live.set_focused(true, 1.0);
    host.drain();
    assert_eq!(hints(&mut host), [json!({"type": "presence", "focused": true, "generation": 2})]);
    host.live.draft_changed("", false, 1.0);
    host.live.draft_changed("h", false, 1.1);
    host.live.draft_changed("hi", false, 1.2);
    host.live.draft_changed("hi!", false, 1.3);
    host.drain();
    assert_eq!(
        hints(&mut host),
        [json!({"type": "typing", "length": 0, "generation": 2}), json!({"type": "typing", "length": 1, "generation": 2})]
    );
    host.live.tick(4.1);
    host.drain();
    assert_eq!(hints(&mut host), [json!({"type": "typing", "length": 3, "generation": 2})]);
    host.live.tick(16.0);
    host.drain();
    assert_eq!(hints(&mut host), [json!({"type": "presence", "focused": true, "generation": 2})]);
    host.live.send("hi!".into(), Vec::new());
    host.drain();
    assert_eq!(host.sent[0], json!({"type": "typing", "length": 0, "generation": 2}));
    assert_eq!(host.sent[1]["type"], "user_message");
    host.sent.clear();
    host.live.set_focused(false, 17.0);
    host.drain();
    assert_eq!(hints(&mut host), [json!({"type": "presence", "focused": false, "generation": 2})]);
    host.live.tick(40.0);
    host.drain();
    assert!(hints(&mut host).is_empty());
}

#[test]
fn focus_is_republished_after_a_reconnect_and_never_queued_while_down() {
    let mut host = presence_host();
    host.live.set_focused(true, 1.0);
    host.drain();
    hints(&mut host);
    host.live.closed(2.0);
    host.drain();
    host.live.draft_changed("x", false, 2.5);
    host.drain();
    host.live.tick(100.0);
    host.drain();
    host.open();
    assert!(hints(&mut host).is_empty());
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, "presence": {"selfKey": "me"},
            "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "conversation": 2, "pendingPermissionCount": 0}}),
        100.0,
    );
    assert_eq!(hints(&mut host), [json!({"type": "presence", "focused": true, "generation": 2})]);
}

fn keyed_attach(replaying_from: i64, last_seq: i64) -> Value {
    json!({"type": "attached", "protocolVersion": 1, "replayingFrom": replaying_from, "presence": {"selfKey": "me"},
        "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": last_seq, "conversation": 2, "pendingPermissionCount": 0}})
}

#[test]
fn a_stale_attach_announces_focus_on_the_replacement_socket_at_once() {
    let mut host = presence_host();
    host.live.set_focused(true, 1.0);
    host.drain();
    for seq in 1..=3 {
        host.frame(event_frame(seq, json!({"type": "status_changed", "status": "running"})), 1.0);
    }
    hints(&mut host);
    host.live.closed(2.0);
    host.drain();
    host.live.tick(50.0);
    host.drain();
    host.open();
    let opens = host.opens.len();
    host.frame(keyed_attach(3, 1), 50.0);
    assert_eq!(host.opens.len(), opens + 1, "stale attach resyncs");
    assert!(hints(&mut host).is_empty());
    assert_eq!(host.live.presence_key(), None);
    host.open();
    host.frame(keyed_attach(0, 0), 51.0);
    assert_eq!(hints(&mut host), [json!({"type": "presence", "focused": true, "generation": 2})]);
}

#[test]
fn a_detached_session_schedules_no_more_lease_renewals() {
    let mut host = presence_host();
    host.live.set_focused(true, 1.0);
    host.drain();
    hints(&mut host);
    host.effects.clear();
    host.live.detach();
    host.drain();
    assert_eq!(host.live.presence_key(), None);
    assert!(!host.effects.iter().any(|effect| matches!(effect, Effect::WakeAt(at) if *at >= 16.0)));
    host.live.tick(40.0);
    host.drain();
    assert!(hints(&mut host).is_empty());
}

#[test]
fn presence_hints_never_count_as_queued_prompts() {
    let mut host = Host::new();
    host.live.opened();
    host.live.received(&keyed_attach(0, 0).to_string(), 1.0);
    let _ = host.live.take_effects();
    host.live.set_focused(true, 1.0);
    host.live.draft_changed("", false, 1.0);
    host.live.draft_changed("hi", false, 1.1);
    let _ = host.live.take_effects();
    assert_eq!(host.live.queued(), 0);
}

fn reacting_host(reactions: bool) -> Host {
    let mut host = Host::new();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, "presence": {"selfKey": "me", "reactions": reactions},
            "reactions": {"type": "reactions", "conversation": 2, "revision": 1, "items": [{"kind": "user", "id": "u1", "emoji": "heart", "by": {"key": "dan", "name": "Dan", "hue": 200}}]},
            "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "conversation": 2, "pendingPermissionCount": 0}}),
        1.0,
    );
    host.frame(
        event_frame(
            1,
            json!({"type": "user_message", "message": {"role": "user", "content": "hi"}, "parentToolUseId": null, "uuid": "u1"}),
        ),
        1.0,
    );
    host.changed();
    host
}

fn hearts(host: &Host) -> usize {
    host.live.row_reactions(0).iter().flat_map(|(_, groups)| groups).map(|group| group.people.len()).sum()
}

fn reactions_frame(revision: i64, by: &[&str]) -> Value {
    let items: Vec<Value> =
        by.iter().map(|key| json!({"kind": "user", "id": "u1", "emoji": "heart", "by": {"key": key, "name": key, "hue": 10}})).collect();
    json!({"type": "reactions", "conversation": 2, "revision": revision, "items": items})
}

#[test]
fn a_live_attach_brings_no_marks_and_a_reaction_only_frame_wakes_the_client() {
    let mut host = reacting_host(true);
    assert!(host.live.reactions_allowed());
    assert_eq!(hearts(&host), 0, "a live attach's marks are not taken");
    host.frame(reactions_frame(1, &[]), 2.0);
    assert!(!host.changed().reactions);
    host.frame(reactions_frame(1, &["dan"]), 3.0);
    assert!(host.changed().reactions, "the same revision may bring more marks");
    assert_eq!(hearts(&host), 1);
    host.frame(reactions_frame(0, &[]), 4.0);
    assert!(!host.changed().reactions, "an older revision is late");
    host.frame(json!({"type": "presence", "conversation": 2, "ended": true, "viewers": [], "typing": []}), 5.0);
    let changed = host.changed();
    assert!(changed.reactions);
    assert_eq!((hearts(&host), host.live.reactions_allowed()), (0, false));
    host.frame(reactions_frame(2, &["dan"]), 6.0);
    assert_eq!(hearts(&host), 0, "presence ended: no live marks");
}

#[test]
fn live_marks_need_the_attach_capability_and_go_with_the_socket() {
    let mut host = reacting_host(false);
    assert!(!host.live.reactions_allowed());
    host.frame(reactions_frame(2, &["dan"]), 2.0);
    assert_eq!(hearts(&host), 0);

    let mut host = reacting_host(true);
    host.frame(reactions_frame(2, &["dan"]), 2.0);
    host.changed();
    host.live.closed(3.0);
    host.drain();
    assert!(host.changed().reactions);
    assert_eq!((hearts(&host), host.live.reactions_allowed()), (0, false));
}

#[test]
fn a_history_attach_takes_the_marks_of_the_conversation_it_asked_for() {
    for (asked, shown) in [(2, 1), (3, 0)] {
        let mut host = Host::showing(Some(asked));
        host.open();
        host.frame(
            json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0,
                "reactions": {"type": "reactions", "conversation": 2, "revision": 1, "items": [{"kind": "user", "id": "u1", "emoji": "heart", "by": {"key": "dan", "name": "Dan", "hue": 200}}]},
                "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "conversation": 4, "pendingPermissionCount": 0}}),
            1.0,
        );
        host.frame(
            event_frame(
                1,
                json!({"type": "user_message", "message": {"role": "user", "content": "hi"}, "parentToolUseId": null, "uuid": "u1"}),
            ),
            1.0,
        );
        assert_eq!(hearts(&host), shown);
        assert!(!host.live.reactions_allowed());
    }
}

#[test]
fn marks_plan_a_footer_line_of_glyphs_and_faces_under_their_row() {
    let mut host = reacting_host(true);
    let lines = host.live.view().plan(0).len();
    let three = &["dan", "me", "ada", "bo"];
    host.frame(reactions_frame(2, three), 2.0);
    assert!(host.changed().transcript, "a reaction-only frame plans the row again");
    let plan = host.live.view().plan(0);
    assert_eq!(plan.len(), lines + 1);
    let footer = plan.last().unwrap();
    assert_eq!(footer.tail.role, Role::Footer);
    assert_eq!(footer.text, "♥  dan  You  ada +1", "mine fills the glyph, the reader is You, three faces then the rest");
    let faces: Vec<String> = footer
        .tail
        .inks
        .iter()
        .filter_map(|run| match &run.ink {
            wd_native::planner::Ink::Face { face, .. } => Some(face.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(faces, ["person-key:dan", "person-key:me", "person-key:ada"]);
    host.frame(reactions_frame(3, &[]), 3.0);
    assert!(host.changed().transcript);
    assert_eq!(host.live.view().plan(0).len(), lines);
}

#[test]
fn a_new_self_key_over_the_same_marks_names_the_other_person_you() {
    use wd_native::protocol::{Reaction, ReactionsFrame};
    use wd_native::rest::Person;
    use wd_native::vm::reactions::Reactions;
    let items =
        [Item::User { id: "u1".into(), text: "hi".into(), parent_tool_use_id: None, attachments: None, origin: None, author: None }];
    let mut view = TranscriptView::new(METRICS, None);
    view.update(Update { items: &items, metrics: METRICS, pending_approvals: 0, frame_task: None, hide_thinking: false, now_ms: 0.0 });
    let mark = |key: &str| Reaction {
        kind: "user".into(),
        id: "u1".into(),
        emoji: "heart".into(),
        by: Person { key: key.into(), name: key.to_uppercase(), hue: 10.0, picture: None },
    };
    let mut reactions = Reactions::default();
    reactions.apply(&ReactionsFrame { conversation: 1, revision: 1, items: vec![mark("a"), mark("b")] });
    let footer = |view: &TranscriptView| view.plan(0).last().unwrap().text.clone();
    assert!(view.set_reactions(&reactions, Some("a")));
    assert_eq!(footer(&view), "♥  You  B");
    assert!(view.set_reactions(&reactions, Some("b")));
    assert_eq!(footer(&view), "♥  A  You");
}

#[test]
fn a_menu_toggle_puts_the_reaction_with_the_conversation_and_takes_the_answer() {
    let mut host = reacting_host(true);
    assert!(host.live.toggle_reaction(0, "heart"));
    assert!(!host.live.toggle_reaction(0, "heart"), "the same set is still in flight");
    assert!(!host.live.toggle_reaction(0, "wave"), "not one of the four");
    let request = host.live.take_effects().into_iter().find_map(|effect| match effect {
        Effect::Request { id, method: "PUT", path, scoped: true, generation, body: Some(body) } => Some((id, path, generation, body)),
        _ => None,
    });
    let (id, path, generation, body) = request.expect("a PUT");
    assert_eq!((path.as_str(), generation), ("/reactions", Some(2)));
    let body: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(body, json!({"kind": "user", "id": "u1", "emoji": "heart", "present": true, "expectedSelfKey": "me"}));
    host.live.responded(id, 200, &reactions_frame(3, &["me"]).to_string());
    host.drain();
    assert!(host.changed().transcript);
    assert_eq!(hearts(&host), 1);
    assert!(host.live.toggle_reaction(0, "heart"), "answered, so it may be set again");
    let body = host.live.take_effects().into_iter().find_map(|effect| match effect {
        Effect::Request { body: Some(body), .. } => Some(body),
        _ => None,
    });
    assert!(body.unwrap().contains("\"present\":false"), "mine now, so the toggle takes it back");
}

#[test]
fn a_menu_entry_toggles_the_target_it_names_reading_mine_when_chosen() {
    let mut host = reacting_host(true);
    let menu = host.live.row_reaction_menu(0).expect("a menu");
    assert_eq!((menu.target.kind, menu.target.id.as_str()), ("user", "u1"));
    assert!(menu.picks.iter().all(|pick| !pick.mine) && menu.chips.is_empty());
    host.frame(reactions_frame(2, &["me"]), 2.0);
    host.changed();
    assert!(host.live.row_reaction_menu(0).unwrap().picks[0].mine);
    let epoch = host.live.menu_epoch();
    assert!(!host.live.toggle_target_reaction(epoch, "shell", "u1", "heart"), "not a target kind");
    assert!(!host.live.toggle_target_reaction(epoch, "user", "", "heart"), "no id");
    assert!(!host.live.toggle_target_reaction(epoch + 1, "user", "u1", "heart"), "another epoch's menu");
    assert!(host.live.toggle_target_reaction(epoch, "user", "u1", "heart"));
    let body = host.live.take_effects().into_iter().find_map(|effect| match effect {
        Effect::Request { body: Some(body), .. } => Some(body),
        _ => None,
    });
    let body: Value = serde_json::from_str(&body.unwrap()).unwrap();
    assert_eq!(body, json!({"kind": "user", "id": "u1", "emoji": "heart", "present": false, "expectedSelfKey": "me"}));
    assert!(reacting_host(false).live.row_reaction_menu(0).is_none());
}

#[test]
fn a_menu_answers_only_for_the_row_the_host_drew_and_acts_only_in_its_epoch() {
    let mut host = reacting_host(true);
    let key = host.live.view().row(0).unwrap().key().into_owned();
    let actions = host.live.row_actions(0, &key).expect("the row under its key");
    assert_eq!((actions.row, actions.copy.as_deref()), (0, Some("hi")));
    assert_eq!(actions.react.unwrap().target.id, "u1");
    assert!(host.live.row_actions(0, "another-row").is_none(), "the row there is not the one drawn");
    assert!(host.live.row_actions(5, &key).is_none());
    let epoch = actions.epoch;
    host.live.closed(2.0);
    host.drain();
    host.live.tick(100.0);
    host.drain();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, "presence": {"selfKey": "me", "reactions": true},
            "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 1, "conversation": 2, "pendingPermissionCount": 0}}),
        101.0,
    );
    host.changed();
    assert_ne!(host.live.menu_epoch(), epoch, "an attach moves the epoch");
    assert!(!host.live.toggle_target_reaction(epoch, "user", "u1", "heart"), "a menu from before the attach");
    assert!(!host.live.background_from_menu(epoch, "toolu_1".into()));
    assert!(host.live.take_effects().iter().all(|effect| !matches!(effect, Effect::Request { .. } | Effect::Send { .. })));
    assert!(host.live.toggle_target_reaction(host.live.menu_epoch(), "user", "u1", "heart"));
}

#[test]
fn a_refused_or_late_answer_changes_nothing_and_no_set_goes_out_without_the_capability() {
    let mut host = reacting_host(true);
    host.frame(reactions_frame(4, &["dan"]), 2.0);
    host.changed();
    assert!(host.live.toggle_reaction(0, "heart"));
    let id = host.live.take_effects().into_iter().find_map(|effect| match effect {
        Effect::Request { id, body: Some(_), .. } => Some(id),
        _ => None,
    });
    host.live.responded(id.unwrap(), 200, &reactions_frame(4, &[]).to_string());
    host.drain();
    assert_eq!(hearts(&host), 1, "an answer at the shown revision is older than the room's frame");
    assert!(host.live.toggle_reaction(0, "heart"));
    let id = host.live.take_effects().into_iter().find_map(|effect| match effect {
        Effect::Request { id, body: Some(_), .. } => Some(id),
        _ => None,
    });
    host.live.responded(id.unwrap(), 409, "{}");
    host.drain();
    assert_eq!(hearts(&host), 1);

    let mut host = reacting_host(false);
    assert!(!host.live.toggle_reaction(0, "heart"));
    assert!(host.live.take_effects().iter().all(|effect| !matches!(effect, Effect::Request { .. })));
}

#[test]
fn a_set_from_before_a_reconnect_neither_lands_nor_blocks_the_same_set_after_it() {
    let mut host = reacting_host(true);
    assert!(host.live.toggle_reaction(0, "heart"));
    let old = host.live.take_effects().into_iter().find_map(|effect| match effect {
        Effect::Request { id, body: Some(_), .. } => Some(id),
        _ => None,
    });
    host.live.closed(2.0);
    host.drain();
    host.live.tick(100.0);
    host.drain();
    host.open();
    host.frame(
        json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, "presence": {"selfKey": "me", "reactions": true},
            "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 1, "conversation": 2, "pendingPermissionCount": 0}}),
        101.0,
    );
    host.changed();
    host.live.responded(old.unwrap(), 200, &reactions_frame(9, &["me"]).to_string());
    host.drain();
    assert_eq!(hearts(&host), 0, "the old socket's answer is not taken");
    assert!(host.live.toggle_reaction(0, "heart"), "the old set no longer blocks the same one");
}

#[test]
fn questions_replace_the_queue_and_blocking_answers_advance() {
    use wd_native::vm::prompt::Selection;
    let mut host = Host::new();
    host.open();
    host.attach(0, 0, 1., 1.);
    host.take();
    let item = json!({"header":"Pick","question":"Which?", "options":[{"label":"A"},{"label":"B"}]});
    for seq in 1..=2 {
        host.frame(event_frame(seq, json!({"type":"questions","open":[{"id":"q1","updatedAt":seq,"items":[item]}]})), 2.);
        assert!(host.changed().prompt);
        assert_eq!(host.live.state().questions[0].updated_at, seq);
        assert_eq!(host.live.chrome().live.unwrap().question_count, 1);
    }
    host.frame(event_frame(3, json!({"type":"questions","open":[]})), 3.);
    assert!(host.changed().prompt);
    assert!(host.live.state().questions.is_empty());
    host.frame(
        event_frame(
            4,
            json!({"type":"permission_requested","request":{"id":"r","toolName":"AskUserQuestion","input":{"questions":[item]}}}),
        ),
        4.,
    );
    let live = host.live.chrome().live.unwrap();
    assert_eq!(live.text, "Asking a question");
    assert_eq!(live.question_count, 1);
    host.live.answer("r".into(), &[Selection { labels: vec!["A".into()], ..Default::default() }]);
    host.drain();
    let frame = host.sent.last().unwrap();
    assert_eq!(frame["type"], "permission_decision");
    assert_eq!(frame["updatedInput"]["answers"]["Which?"], "A");
    host.frame(event_frame(5, json!({"type":"permission_resolved","requestId":"r","behavior":"allow"})), 5.);
    assert_eq!(host.live.chrome().live.unwrap().question_count, 0);
    assert!(host.live.prompt().is_none());
}
