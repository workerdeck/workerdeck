use serde_json::{Value, json};
use wd_native::vm::face::name_hue;
use wdffi::{Effect, Metrics, Session};

fn session() -> std::sync::Arc<Session> {
    let session = Session::new(0, true, "n".into(), Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 }, None, None);
    session.opened();
    session.set_focused(true, 0.0);
    session
}

fn attach(from: i64, last: i64) -> Value {
    json!({"type":"attached", "protocolVersion":1, "replayingFrom":from, "session":{
        "id":"s1", "status":"running", "cwd":"/r", "createdAt":1, "lastSeq":last, "pendingPermissionCount":0
    }})
}

fn ask(seq: i64) -> Value {
    json!({"type":"event","event":{"type":"permission_requested","seq":seq,"ts":1,
        "request":{"id":format!("r{seq}"),"toolUseId":format!("t{seq}"),"toolName":"Bash","input":{}}}})
}

fn allow(seq: i64, request: i64) -> Value {
    json!({"type":"event","event":{"type":"permission_resolved","seq":seq,"ts":1,
        "requestId":format!("r{request}"),"behavior":"allow","author":{"name":"Ana"}}})
}

fn receive(session: &Session, frames: &[Value]) -> Vec<u16> {
    let batch = frames.iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
    session
        .received_batch(batch, 1.0)
        .into_iter()
        .filter_map(|effect| match effect {
            Effect::Changed { changed } => Some(changed.fresh_allows),
            _ => None,
        })
        .flatten()
        .collect()
}

#[test]
fn live_resolutions_of_replayed_and_new_requests_arrive_once_even_in_one_batch() {
    let session = session();
    let hues = receive(&session, &[attach(0, 3), ask(1), allow(2, 1), ask(3), allow(4, 3), ask(5), allow(6, 5)]);
    assert_eq!(hues, vec![name_hue("Ana"); 2]);
    assert!(receive(&session, &[allow(6, 5), allow(7, 5)]).is_empty());
}

#[test]
fn one_burst_per_tool_across_batches_and_reconnects_until_the_conversation_changes() {
    let session = session();
    let mut first = attach(0, 0);
    first["session"]["conversation"] = json!(1);
    assert_eq!(receive(&session, &[first, ask(1), allow(2, 1)]), vec![name_hue("Ana")]);

    let mut again = ask(3);
    again["event"]["request"]["toolUseId"] = json!("t1");
    assert!(receive(&session, &[again, allow(4, 3)]).is_empty());

    session.closed(2.0);
    session.tick(100.0);
    session.opened();
    let mut resume = attach(4, 4);
    resume["session"]["conversation"] = json!(1);
    let mut retry = ask(5);
    retry["event"]["request"]["toolUseId"] = json!("t1");
    assert!(receive(&session, &[resume, retry, allow(6, 5)]).is_empty());

    let mut next = attach(0, 6);
    next["session"]["conversation"] = json!(2);
    let mut reused = ask(7);
    reused["event"]["request"]["toolUseId"] = json!("t1");
    assert_eq!(receive(&session, &[next, reused, allow(8, 7)]), vec![name_hue("Ana")]);
}

#[test]
fn each_connection_needs_its_own_attach_and_ignores_resolutions_through_last_seq() {
    let session = session();
    assert!(receive(&session, &[ask(1), allow(2, 1), attach(0, 3), ask(3)]).is_empty());
    session.closed(2.0);
    session.tick(100.0);
    session.opened();
    assert!(receive(&session, &[allow(4, 3), attach(4, 6), ask(5), allow(6, 5)]).is_empty());
    assert_eq!(receive(&session, &[ask(7), allow(8, 7)]), vec![name_hue("Ana")]);
}

#[test]
fn no_burst_for_a_denial_unknown_request_missing_tool_or_author_or_a_background_allow() {
    let session = session();
    let mut denial = allow(2, 1);
    denial["event"]["behavior"] = json!("deny");
    let mut anonymous = allow(4, 3);
    anonymous["event"]["author"] = Value::Null;
    let mut missing = ask(5);
    missing["event"]["request"]["toolUseId"] = Value::Null;
    assert!(receive(&session, &[attach(0, 0), ask(1), denial, ask(3), anonymous, missing, allow(6, 5), allow(7, 0)]).is_empty());
    session.set_focused(false, 2.0);
    assert!(receive(&session, &[ask(8), allow(9, 8)]).is_empty());
    session.set_focused(true, 3.0);
    assert!(receive(&session, &[ask(10)]).is_empty());
}
