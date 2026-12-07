use wd_native::controller::replay::{CEILING_SECONDS, ReplayHold, STALL_SECONDS, initial_replay_target};
use wd_native::controller::seq_index::TranscriptSeqIndex;
use wd_native::transcript::{Item, NoticeLevel};

fn notices(ids: &[String]) -> Vec<Item> {
    ids.iter().map(|id| Item::Notice { id: id.as_str().into(), level: NoticeLevel::Info, text: id.as_str().into() }).collect()
}

fn named(ids: &[&str]) -> Vec<Item> {
    notices(&ids.iter().map(|id| id.to_string()).collect::<Vec<_>>())
}

fn scripted(script: &[(i64, usize)]) -> TranscriptSeqIndex {
    let mut index = TranscriptSeqIndex::new();
    let mut ids: Vec<String> = Vec::new();
    for &(seq, appended) in script {
        let before = ids.clone();
        for _ in 0..appended {
            ids.push(format!("r{}", ids.len()));
        }
        index.note(seq, &notices(&before), &notices(&ids));
    }
    index
}

#[test]
fn seq_index_empty_answers_nothing() {
    assert_eq!(TranscriptSeqIndex::new().item_for_seq(7), None);
    assert!(TranscriptSeqIndex::new().is_empty());
}

#[test]
fn seq_index_finds_appends_and_nearest_after() {
    let index = scripted(&[(2, 1), (5, 2), (9, 1)]);
    assert_eq!(index.item_for_seq(2), Some(0));
    assert_eq!(index.item_for_seq(5), Some(1));
    assert_eq!(index.item_for_seq(9), Some(3));
    let index = scripted(&[(2, 1), (6, 0), (9, 1)]);
    assert_eq!(index.item_for_seq(6), Some(1));
    assert_eq!(index.len(), 2);
    assert_eq!(scripted(&[(40, 1), (44, 1)]).item_for_seq(3), Some(0));
    assert_eq!(scripted(&[(2, 1), (5, 1)]).item_for_seq(6), None);
}

#[test]
fn seq_index_resets_and_supersessions() {
    let mut built = TranscriptSeqIndex::new();
    built.note(2, &[], &named(&["a"]));
    built.note(5, &named(&["a"]), &named(&["a", "b", "c"]));
    built.note(8, &named(&["a", "b", "c"]), &[]);
    assert!(built.is_empty());
    assert_eq!(built.item_for_seq(2), None);
    built.note(11, &[], &named(&["d"]));
    assert_eq!(built.item_for_seq(11), Some(0));

    let mut built = TranscriptSeqIndex::new();
    built.note(2, &[], &named(&["a", "b", "c", "d"]));
    built.note(8, &named(&["a", "b", "c", "d"]), &named(&["summary"]));
    assert_eq!(built.len(), 1);
    assert_eq!(built.item_for_seq(8), Some(0));

    let mut built = TranscriptSeqIndex::new();
    built.note(2, &[], &named(&["prompt"]));
    built.note(4, &named(&["prompt"]), &named(&["prompt", "stream-thinking"]));
    built.note(7, &named(&["prompt", "stream-thinking"]), &named(&["prompt", "msg-0"]));
    assert_eq!(built.item_for_seq(2), Some(0));
    assert_eq!(built.item_for_seq(7), Some(1));

    let mut built = TranscriptSeqIndex::new();
    built.note(2, &[], &named(&["prompt"]));
    built.note(4, &named(&["prompt"]), &named(&["prompt", "stream-text"]));
    built.note(7, &named(&["prompt", "stream-text"]), &named(&["prompt", "msg-0", "msg-1"]));
    assert_eq!(built.item_for_seq(7), Some(1));
    assert_eq!(built.item_for_seq(2), Some(0));

    let mut built = TranscriptSeqIndex::new();
    built.note(5, &[], &named(&["a"]));
    built.note(5, &named(&["a"]), &named(&["a", "b"]));
    assert_eq!(built.len(), 1);
    assert_eq!(built.item_for_seq(5), Some(0));
}

#[test]
fn seq_index_long_history() {
    let mut built = TranscriptSeqIndex::new();
    let mut ids: Vec<String> = Vec::new();
    for step in 0..500i64 {
        let before = ids.clone();
        if step % 2 == 0 {
            ids.push(format!("r{}", ids.len()));
        }
        built.note(step * 2 + 1, &notices(&before), &notices(&ids));
    }
    assert_eq!(built.item_for_seq(1), Some(0));
    assert_eq!(built.item_for_seq(5), Some(1));
    assert_eq!(built.item_for_seq(4), Some(1));
    assert_eq!(built.item_for_seq(997), Some(249));
}

#[test]
fn replay_hold() {
    assert_eq!(initial_replay_target(0, 812), Some(812));
    assert_eq!(initial_replay_target(400, 812), None);
    assert_eq!(initial_replay_target(0, 0), None);

    let mut hold = ReplayHold::new(812, 0, 0.0);
    hold.advance(811, 0.1);
    assert!(!hold.landed());
    hold.advance(812, 0.2);
    assert!(hold.landed());

    let mut hold = ReplayHold::new(5000, 0, 0.0);
    for t in 1..=6 {
        hold.advance(t * 500, t as f64);
        assert!(!hold.expired(t as f64));
    }
    assert!(!hold.landed());

    let mut hold = ReplayHold::new(5000, 0, 0.0);
    hold.advance(400, 1.0);
    assert!(!hold.expired(1.0 + STALL_SECONDS - 0.01));
    assert!(hold.expired(1.0 + STALL_SECONDS));

    let mut hold = ReplayHold::new(5000, 0, 0.0);
    hold.advance(400, 0.0);
    assert!(!hold.advance(400, 1.4));
    assert!(hold.expired(STALL_SECONDS));

    let mut hold = ReplayHold::new(1_000_000, 0, 0.0);
    let mut t = 0.0;
    while t < CEILING_SECONDS {
        t += 1.0;
        hold.advance(t as i64, t);
    }
    assert!(hold.expired(CEILING_SECONDS));
    assert_eq!(hold.deadline(), CEILING_SECONDS);
}

#[test]
fn observe_answers_like_note_over_every_conformance_case() {
    use wd_native::protocol::{Frame, decode_frame};
    use wd_native::transcript::{TranscriptState, apply_event};
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/conformance");
    let mut cases = 0;
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if !path.to_string_lossy().ends_with(".events.jsonl") {
            continue;
        }
        let body = std::fs::read(&path).unwrap();
        let (mut state, mut noted, mut observed, mut last) =
            (TranscriptState::default(), TranscriptSeqIndex::new(), TranscriptSeqIndex::new(), 0);
        for line in body.split(|&b| b == b'\n').filter(|line| !line.is_empty()) {
            let Some(Frame::Event(event)) = decode_frame(line) else { continue };
            let seq = event.seq;
            last = last.max(seq);
            let before = state.items.clone();
            apply_event(&mut state, event);
            noted.note(seq, &before, &state.items);
            observed.observe(seq, &state.items);
        }
        for seq in 0..=last + 1 {
            assert_eq!(observed.item_for_seq(seq), noted.item_for_seq(seq), "{} seq {seq}", path.display());
        }
        cases += 1;
    }
    assert!(cases > 10);
}
