use wdffi::{Effect, Metrics, PromptKind, Selection, Session, snapshot_version};

#[test]
fn a_session_opens_attaches_and_draws_through_the_ffi_surface() {
    let session = Session::new(0, true, "n".into(), Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 }, None, None);
    assert!(session.take_effects().contains(&Effect::Open { after_seq: 0 }));
    session.opened();
    let attached = r#"{"type":"attached","protocolVersion":1,"replayingFrom":0,"acks":true,"session":{"id":"s1","status":"running","cwd":"/r","createdAt":1,"lastSeq":0,"pendingPermissionCount":0}}"#;
    let event = r#"{"type":"event","event":{"type":"user_message","message":{"role":"user","content":"hi"},"parentToolUseId":null,"uuid":"u1","seq":1,"ts":1}}"#;
    let effects = session.received_batch(format!("{attached}\n{event}\n"), 0.0);
    assert!(effects.iter().any(|effect| matches!(effect, Effect::Changed { changed } if changed.transcript)));
    let frame = session.transcript_frame(0, 10);
    assert_eq!(frame[0], snapshot_version());
    let sent = session.send("hello".into(), Vec::new());
    assert!(sent.iter().any(|effect| matches!(effect, Effect::Send { text, .. } if text.contains("hello"))));
}

#[test]
fn an_attach_the_reader_cannot_follow_surfaces_as_a_protocol_error() {
    let session = Session::new(0, true, "n".into(), Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 }, None, None);
    session.opened();
    session.received(r#"{"type":"attached","protocolVersion":1,"replayingFrom":0,"session":{"id":"s1"}}"#.into(), 0.0);
    assert!(session.take_protocol_error().is_some_and(|message| message.contains("attached")));
}

fn attached_with(events: &[&str]) -> std::sync::Arc<Session> {
    let session = Session::new(0, true, "n".into(), Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 }, None, None);
    session.opened();
    let attached = r#"{"type":"attached","protocolVersion":1,"replayingFrom":0,"acks":true,"session":{"id":"s1","status":"awaiting_approval","cwd":"/r","createdAt":1,"lastSeq":0,"pendingPermissionCount":0}}"#;
    let mut batch = format!("{attached}\n");
    for (index, request) in events.iter().enumerate() {
        let seq = index + 1;
        batch.push_str(&format!(r#"{{"type":"event","event":{{"type":"permission_requested","request":{request},"seq":{seq},"ts":1}}}}"#));
        batch.push('\n');
    }
    let effects = session.received_batch(batch, 0.0);
    assert!(effects.iter().any(|effect| matches!(effect, Effect::Changed { changed } if changed.prompt)) == !events.is_empty());
    session
}

#[test]
fn the_head_of_the_approval_queue_is_the_prompt_and_answers_extend_its_input() {
    let question = r#"{"id":"r1","toolName":"AskUserQuestion","toolUseId":"t1","input":{"questions":[{"question":"Which?","header":"Pick","options":[{"label":"a"},{"label":"b"}]}]}}"#;
    let bash = r#"{"id":"r2","toolName":"Bash","toolUseId":"t2","input":{"command":"ls -la"},"title":"Claude wants to run ls"}"#;
    let session = attached_with(&[question, bash]);
    let prompt = session.prompt().unwrap();
    assert_eq!((prompt.kind, prompt.waiting, prompt.questions.len()), (PromptKind::Question, 2, 1));
    let sent = session.answer("r1".into(), vec![Selection { labels: vec!["b".into()], ..Selection::default() }]);
    let text = sent.iter().find_map(|effect| if let Effect::Send { text, .. } = effect { Some(text.clone()) } else { None }).unwrap();
    assert!(text.contains(r#""answers":{"Which?":"b"}"#) && text.contains(r#""behavior":"allow""#), "{text}");
    let resolved = r#"{"type":"event","event":{"type":"permission_resolved","requestId":"r1","seq":3,"ts":1}}"#;
    assert!(session.received(resolved.into(), 0.0).iter().any(|effect| matches!(effect, Effect::Changed { changed } if changed.prompt)));
    let prompt = session.prompt().unwrap();
    assert_eq!(
        (prompt.kind, prompt.subject.as_deref(), prompt.heading.as_str()),
        (PromptKind::Permission, Some("ls -la"), "Claude wants to run ls")
    );
}

#[test]
fn a_plan_prompt_lays_its_markdown_out_as_lines() {
    let plan = r##"{"id":"p1","toolName":"ExitPlanMode","toolUseId":"t1","input":{"plan":"# Steps\n\n1. one\n2. two"}}"##;
    let session = attached_with(&[plan]);
    assert_eq!(session.prompt().unwrap().kind, PromptKind::Plan);
    let bytes = session.prompt_plan_lines();
    assert_eq!(bytes[0], snapshot_version());
    assert!(bytes.len() > 20);
    assert!(attached_with(&[]).prompt().is_none());
}

#[test]
fn a_dropped_session_leaves_its_transcript_for_the_next_open_with_its_key() {
    let metrics = || Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 };
    let key = Some("gw:cached".to_owned());
    let first = Session::new(0, true, "n".into(), metrics(), None, key.clone());
    first.opened();
    let attached = r#"{"type":"attached","protocolVersion":1,"replayingFrom":0,"session":{"id":"cached","status":"idle","cwd":"/r","createdAt":1,"lastSeq":1,"epoch":2,"pendingPermissionCount":0}}"#;
    let event = r#"{"type":"event","event":{"type":"user_message","message":{"role":"user","content":"hi"},"parentToolUseId":null,"uuid":"u1","seq":1,"ts":1}}"#;
    first.received_batch(format!("{attached}\n{event}\n"), 0.0);
    first.park();

    let again = Session::new(0, true, "n".into(), metrics(), None, key.clone());
    assert!(again.take_effects().contains(&Effect::Open { after_seq: 1 }));
    drop(again);

    let past = Session::new(0, true, "n".into(), metrics(), Some(1), key.clone());
    assert!(past.take_effects().contains(&Effect::Open { after_seq: 0 }));
    let other = Session::new(0, true, "n".into(), metrics(), None, Some("gw:other".into()));
    assert!(other.take_effects().contains(&Effect::Open { after_seq: 0 }));
}

#[test]
fn agent_proposals_show_the_full_decision_without_an_editable_input() {
    let create =
        r#"{"id":"c","toolName":"agent_create","toolUseId":"t1","input":{"name":"Build","permissionMode":"dontAsk","prompt":"a\nb"}}"#;
    let prompt = attached_with(&[create]).prompt().unwrap();
    assert_eq!(prompt.kind, PromptKind::AgentCreate);
    assert!(prompt.subject.is_none() && prompt.proposal.is_none());
    assert_eq!(prompt.choices.len(), 3);
    let agent = prompt.agent_create.unwrap();
    assert_eq!(agent.lines, ["a", "b"]);
    assert!(agent.unsupervised);
    assert_eq!(agent.permissions.as_deref(), Some("Don't ask"));

    let update = r#"{"id":"u","toolName":"agent_update","toolUseId":"t2","input":{"agent":"Build","keep":true,"changes":[{"setting":"permissionMode","before":"default","after":"bypassPermissions"}]}}"#;
    let prompt = attached_with(&[update]).prompt().unwrap();
    assert_eq!(prompt.kind, PromptKind::AgentUpdate);
    assert_eq!(prompt.choices.len(), 2);
    let update = prompt.agent_update.unwrap();
    assert_eq!(update.also, ["keeps it as a permanent member"]);
    assert_eq!(update.changes[0].before, "Manual");
    assert_eq!(update.changes[0].after, "Bypass permissions");
    assert!(update.changes[0].unsupervised);
}

#[test]
fn the_card_reads_when_the_call_asked_who_you_are_and_a_fresh_context_reset() {
    let session = Session::new(0, true, "n".into(), Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 }, None, None);
    session.opened();
    let attached = r#"{"type":"attached","protocolVersion":1,"replayingFrom":0,"acks":true,"you":{"name":"Dan"},"session":{"id":"s1","status":"awaiting_approval","cwd":"/r","createdAt":1,"lastSeq":0,"pendingPermissionCount":0}}"#;
    let call = r#"{"type":"event","event":{"type":"assistant_message","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]},"parentToolUseId":null,"uuid":"a1","seq":1,"ts":1700}}"#;
    let ask = r#"{"type":"event","event":{"type":"permission_requested","request":{"id":"r1","toolName":"Bash","toolUseId":"t1","input":{"command":"ls"}},"seq":2,"ts":1800}}"#;
    session.received_batch(format!("{attached}\n{call}\n{ask}\n"), 0.0);
    assert_eq!((session.you().as_deref(), session.prompt_asked_at(), session.reset_notice()), (Some("Dan"), Some(1700.0), None));
    let reset = r#"{"type":"event","event":{"type":"conversation_reset","agentReason":"fresh start","seq":3,"ts":1900}}"#;
    session.received(reset.into(), 0.0);
    assert_eq!(session.reset_notice().as_deref(), Some("The agent cleared its context: fresh start"));
}

#[test]
fn a_call_that_lands_after_its_request_still_gives_the_card_its_asked_time() {
    let session = Session::new(0, true, "n".into(), Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 }, None, None);
    session.opened();
    let attached = r#"{"type":"attached","protocolVersion":1,"replayingFrom":0,"acks":true,"session":{"id":"s1","status":"awaiting_approval","cwd":"/r","createdAt":1,"lastSeq":0,"pendingPermissionCount":0}}"#;
    let ask = r#"{"type":"event","event":{"type":"permission_requested","request":{"id":"r1","toolName":"Bash","toolUseId":"t1","input":{"command":"ls"}},"seq":1,"ts":1800}}"#;
    session.received_batch(format!("{attached}\n{ask}\n"), 0.0);
    assert_eq!(session.prompt_asked_at(), None);
    let call = r#"{"type":"event","event":{"type":"assistant_message","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]},"parentToolUseId":null,"uuid":"a1","seq":2,"ts":1700}}"#;
    let effects = session.received(call.into(), 0.0);
    assert!(effects.iter().any(|effect| matches!(effect, Effect::Changed { changed } if changed.prompt)), "{effects:?}");
    assert_eq!(session.prompt_asked_at(), Some(1700.0));
}

#[test]
fn same_label_activity_updates_the_live_face() {
    let session = Session::new(0, true, "n".into(), Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 }, None, None);
    session.opened();
    let attached = serde_json::json!({"type":"attached","protocolVersion":1,"replayingFrom":0,"session":{
        "id":"s1","status":"running","cwd":"/r","createdAt":1,"lastSeq":0,"pendingPermissionCount":0,
        "agent":{"id":"a","name":"A","face":{"v":2,"animal":"hare","color":"rose"}},
        "activity":{"text":"Thinking","kind":"thinking","since":1}
    }});
    session.received(attached.to_string(), 0.0);
    let before = session.self_face().unwrap();
    assert_eq!(before.kind.as_deref(), Some("thinking"));
    let delta = serde_json::json!({"type":"event","event":{"type":"stream_delta","seq":1,"ts":2,"uuid":"u","parentToolUseId":null,
        "event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}}});
    let effects = session.received(delta.to_string(), 1.0);
    assert!(effects.iter().any(|e| matches!(e,Effect::Changed{changed} if changed.chrome)));
    let after = session.self_face().unwrap();
    assert_eq!(after.kind.as_deref(), Some("writing"));
    assert_eq!(after.animal, "hare");
    assert_eq!(after.color, "rose");
    assert_ne!(wdffi::face_drawing(before, 28.0, true), wdffi::face_drawing(after, 28.0, true));
}
