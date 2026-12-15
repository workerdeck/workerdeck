use serde_json::{Value, json};
use wd_native::controller::live::LiveSession;
use wd_native::planner::Metrics;

const METRICS: Metrics = Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 };

fn drain(live: &mut LiveSession) {
    while !live.take_effects().is_empty() {}
}

fn event(live: &mut LiveSession, seq: i64, body: Value) {
    let mut event = body;
    event["seq"] = json!(seq);
    event["ts"] = json!(seq as f64);
    live.received(&json!({ "type": "event", "event": event }).to_string(), seq as f64);
    drain(live);
}

fn texts(live: &LiveSession) -> Vec<String> {
    let view = live.view();
    (0..view.rows().len()).flat_map(|row| view.lines(row).iter().map(|line| line.text.clone()).collect::<Vec<_>>()).collect()
}

#[test]
fn a_send_acknowledged_by_id_takes_the_name_the_peer_gives_later_and_its_rows_plan_again() {
    let mut live = LiveSession::new(0, true, "n".into(), METRICS, None);
    drain(&mut live);
    live.opened();
    drain(&mut live);
    let attached = json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0,
        "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1.0, "lastSeq": 0, "pendingPermissionCount": 0,
            "agent": {"id": "A", "name": "Opus-Builder"}}});
    live.received(&attached.to_string(), 0.0);
    drain(&mut live);
    live.set_speaker_lane(Some(Vec::new()));
    let send = json!({"type": "assistant_message", "parentToolUseId": null, "uuid": "a1", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "id": "t1", "name": "mcp__workerdeck__peers_send", "input": {"sessionId": "bd96df42-25f8-4aa9", "text": "API landed"}}]}});
    event(&mut live, 1, send);
    let receipt = json!({"type": "user_message", "parentToolUseId": null, "uuid": "u1", "message": {"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": "t1", "content": "Delivered to bd96df42-25f8-4aa9; it was idle."}]}});
    event(&mut live, 2, receipt);
    live.tick(3.0);
    drain(&mut live);
    let before = texts(&live);
    assert!(before.iter().any(|text| text.contains("to") && text.contains("bd96df42")), "{before:?}");

    let reply = json!({"type": "user_message", "parentToolUseId": null, "uuid": "u2",
        "origin": {"kind": "peer", "sessionId": "bd96df42-25f8-4aa9", "name": "Astra-Builder"},
        "message": {"role": "user", "content": "Thanks"}});
    event(&mut live, 3, reply);
    live.tick(4.0);
    drain(&mut live);
    let after = texts(&live);
    assert!(after.iter().any(|text| text.contains("Opus-Builder to") && text.contains("Astra-Builder")), "{after:?}");
    assert!(!after.iter().any(|text| text.contains("bd96df42")), "{after:?}");
}
