use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use wd_native::Engine;
use wd_native::expansion::TerminalExpansion;
use wd_native::planner::{Ink, Mark, Role, Scene, TermLine, plan_scene, plan_with};
use wd_native::projection::project;
use wd_native::rest::MessageAuthor;
use wd_native::rows::{BuildOptions, TerminalRows, parent_tool_use_id, subagent_items, subagent_task};
use wd_native::speakers::{
    Cast, CastAgent, RowSpeech, Speaker, heading_speaker, opening, row_speech, speaker_key, speaker_label, turn_speaker,
};
use wd_native::transcript::{Item, live_thought_ids};
use wd_native::vm::face::person_hue;
use wd_native::vm::recap::{recap_line, summarize_since};
use wd_native::vt::{CellText, Color, VtScreen};

const PROJECTION_PENDING: &[&str] = &[];

const LINES_PENDING: &[&str] = &[];

const OPEN_PENDING: &[&str] = &[];

const FULL_PENDING: &[&str] = &[];

const FRAMES_PENDING: &[&str] = &[];

const SCREEN_PENDING: &[&str] = &[];

fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/conformance")
}

fn read(name: &str) -> Vec<u8> {
    std::fs::read(dir().join(name)).unwrap_or_else(|_| panic!("{name}: run `pnpm fixtures:golden`"))
}

fn json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).expect("json")
}

fn diff(path: &str, want: &Value, got: &Value, out: &mut Vec<String>) {
    match (want, got) {
        (Value::Number(a), Value::Number(b)) if a.as_f64() == b.as_f64() => {}
        (Value::Object(a), Value::Object(b)) => {
            for (key, value) in a {
                match b.get(key) {
                    Some(other) => diff(&format!("{path}.{key}"), value, other, out),
                    None => out.push(format!("{path}.{key}: missing, want {value}")),
                }
            }
            for key in b.keys().filter(|key| !a.contains_key(*key)) {
                out.push(format!("{path}.{key}: unexpected {}", b[key]));
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            if a.len() != b.len() {
                out.push(format!("{path}: {} entries, want {}", b.len(), a.len()));
            }
            for (index, (x, y)) in a.iter().zip(b).enumerate() {
                diff(&format!("{path}[{index}]"), x, y, out);
            }
        }
        _ if want == got => {}
        _ => out.push(format!("{path}: got {got}, want {want}")),
    }
}

fn cases(suffix: &str) -> Vec<String> {
    let mut cases: Vec<String> = std::fs::read_dir(dir())
        .expect("goldens: run `pnpm fixtures:golden`")
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.strip_suffix(suffix).map(str::to_owned))
        .filter(|case| !case.contains('.'))
        .collect();
    cases.sort();
    cases
}

fn canonical(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<(String, Value)> = map.into_iter().collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Object(entries.into_iter().map(|(key, value)| (key, canonical(value))).collect())
        }
        Value::Array(values) => Value::Array(values.into_iter().map(canonical).collect()),
        Value::Number(number) => match number.as_f64() {
            Some(float) if number.is_f64() && float.fract() == 0.0 && float.abs() < 9e15 => json!(float as i64),
            _ => Value::Number(number),
        },
        other => other,
    }
}

// WD_CONFORMANCE_WRITE=1 rewrites the goldens Rust owns from every source case; otherwise a change that moves one fails.
fn own(suffix: &str, source: &str, pending: &[&str], lines: bool, got: impl Fn(&str) -> Value) {
    if std::env::var("WD_CONFORMANCE_WRITE").is_ok_and(|value| value == "1") {
        for case in cases(source) {
            let path = dir().join(format!("{case}{suffix}"));
            let value = canonical(got(&case));
            let body = match value {
                Value::Array(values) if lines => values.iter().map(|value| format!("{value}\n")).collect::<String>(),
                value => format!("{value}\n"),
            };
            if body.is_empty() && suffix == ".frames.lines.jsonl" {
                let _ = std::fs::remove_file(path);
            } else {
                std::fs::write(path, body).expect("write golden");
            }
        }
    }
    let want = |case: &str| if lines { jsonl(&format!("{case}{suffix}")) } else { json(&read(&format!("{case}{suffix}"))) };
    check(suffix, pending, want, got);
}

fn check(suffix: &str, pending: &[&str], want: impl Fn(&str) -> Value, got: impl Fn(&str) -> Value) {
    let cases = cases(suffix);
    assert!(!cases.is_empty(), "no {suffix} goldens");
    let mut failures = Vec::new();
    for case in &cases {
        let mut diffs = Vec::new();
        diff("", &want(case), &got(case), &mut diffs);
        let is_pending = pending.contains(&case.as_str());
        if is_pending && diffs.is_empty() {
            failures.push(format!("{case}: passes now, remove it from the pending list"));
        } else if !is_pending && !diffs.is_empty() {
            diffs.truncate(40);
            failures.push(format!("{case}:\n  {}", diffs.join("\n  ")));
        }
    }
    for case in pending.iter().filter(|case| !cases.iter().any(|c| c == *case)) {
        failures.push(format!("{case}: pending but has no golden"));
    }
    assert!(failures.is_empty(), "{} of {} {suffix} cases drift:\n{}", failures.len(), cases.len(), failures.join("\n"));
}

fn replay(case: &str) -> Engine {
    let mut engine = Engine::default();
    engine.ingest_batch(&read(&format!("{case}.events.jsonl")));
    engine
}

#[test]
fn reducer_matches_typescript_goldens() {
    check(
        ".projection.json",
        PROJECTION_PENDING,
        |case| json(&read(&format!("{case}.projection.json"))),
        |case| project(&replay(case).state),
    );
}

fn encode(line: TermLine) -> Value {
    let runs: Vec<Value> = line.attributed.unwrap_or_default().iter().map(|&(start, len, intent)| json!([start, len, intent])).collect();
    let mut value = json!({
        "tone": line.tone.raw(),
        "gutterTone": line.gutter_tone.raw(),
        "gutter": line.gutter,
        "text": line.text,
        "runs": runs,
        "columns": line.columns,
        "indent": line.indent,
        "band": line.band.raw(),
        "bold": line.bold,
        "italic": line.italic,
        "nested": line.nested,
        "pulsing": line.pulsing,
        "inOpen": line.in_open,
    });
    if let Some(since) = line.elapsed_since {
        value["elapsedSince"] = json!(since);
    }
    if let Some(press) = line.press {
        value["press"] = json!(press.to_string());
    }
    if let Some(image) = line.image {
        value["image"] = json!({
            "toolUseId": image.tool_use_id,
            "sourceSeq": image.source_seq,
            "partIndex": image.part_index,
            "mediaType": image.media_type,
            "bytes": image.bytes,
            "lines": image.lines,
        });
        if let Some(path) = image.host_path {
            value["image"]["hostPath"] = json!(path);
        }
    }
    let tail = line.tail;
    if tail.role != Role::Body {
        value["role"] = json!(if tail.role == Role::Heading { "heading" } else { "footer" });
    }
    if tail.mark != Mark::None {
        value["mark"] = json!(tail.mark.raw());
    }
    if let Some(hue) = tail.hue {
        value["hue"] = json!(hue);
    }
    if !tail.face.is_empty() {
        value["face"] = json!(tail.face);
    }
    if !tail.inks.is_empty() {
        let inks: Vec<Value> = tail
            .inks
            .iter()
            .map(|run| match &run.ink {
                Ink::Tone(tone) => json!([run.start, run.len, "tone", tone.raw()]),
                Ink::Hue(hue) => json!([run.start, run.len, "hue", hue]),
                Ink::Face { hue, face } => json!([run.start, run.len, "face", hue, face]),
            })
            .collect();
        value["inks"] = json!(inks);
    }
    value
}

fn planned(rows: &TerminalRows, expansion: &TerminalExpansion, frame: Option<&str>, out: &mut Vec<Value>) {
    let metrics = Engine::default().metrics;
    for row in &rows.rows {
        out.extend(plan_with(row, &metrics, expansion, frame).into_iter().map(encode));
    }
}

fn reader() -> MessageAuthor {
    MessageAuthor { name: "Ana".into(), login: Some("ana@example.com".into()) }
}

fn cast() -> Cast {
    Cast {
        self_name: "Agent".into(),
        self_hue: 250,
        you: Some(reader()),
        agents: vec![CastAgent { session_id: "listed-session".into(), name: "WD-Review".into(), hue: 32 }],
        ..Cast::default()
    }
}

fn planned_in_lane(rows: &TerminalRows, expansion: &TerminalExpansion, live: &[String], out: &mut Vec<Value>) {
    let metrics = Engine::default().metrics;
    let cast = cast();
    for (index, row) in rows.rows.iter().enumerate() {
        let previous = index.checked_sub(1).map(|before| &rows.rows[before]);
        let scene = Scene { live_thoughts: live, cast: Some(&cast), opening: opening(previous, row, cast.you.as_ref()), marks: None };
        out.extend(plan_scene(row, &metrics, expansion, None, &scene).into_iter().map(encode));
    }
}

fn jsonl(name: &str) -> Value {
    let bytes = read(name);
    Value::Array(bytes.split(|&b| b == b'\n').filter(|line| !line.is_empty()).map(json).collect())
}

fn items(case: &str) -> Vec<Item> {
    replay(case).state.items
}

fn recap_rows(items: &[Item]) -> TerminalRows {
    let recap_at = (items.len() >= 4).then_some(items.len() / 2);
    TerminalRows::build_with(items, &BuildOptions { recap_at, recap_label: "conformance recap", ..BuildOptions::default() })
}

#[test]
fn planner_matches_goldens() {
    own(".lines.jsonl", ".events.jsonl", LINES_PENDING, true, |case| {
        let mut out = Vec::new();
        planned(&TerminalRows::build(&items(case)), &TerminalExpansion::default(), None, &mut out);
        Value::Array(out)
    });
}

#[test]
fn open_rows_match_goldens() {
    own(".open.lines.jsonl", ".events.jsonl", OPEN_PENDING, true, |case| {
        let rows = recap_rows(&items(case));
        let open = TerminalExpansion { open: TerminalExpansion::everything(&rows.rows).open, ..TerminalExpansion::default() };
        let mut out = Vec::new();
        planned(&rows, &open, None, &mut out);
        Value::Array(out)
    });
}

#[test]
fn full_rows_match_goldens() {
    own(".full.lines.jsonl", ".events.jsonl", FULL_PENDING, true, |case| {
        let rows = recap_rows(&items(case));
        let mut out = Vec::new();
        planned(&rows, &TerminalExpansion::everything(&rows.rows), None, &mut out);
        Value::Array(out)
    });
}

#[test]
fn speaker_lane_rows_match_goldens() {
    own(".cast.lines.jsonl", ".events.jsonl", &[], true, |case| {
        let state = replay(case).state;
        let live = live_thought_ids(state.status, &state.items);
        let rows = recap_rows(&state.items);
        let mut out = Vec::new();
        planned_in_lane(&rows, &TerminalExpansion::default(), &live, &mut out);
        planned_in_lane(&rows, &TerminalExpansion::everything(&rows.rows), &live, &mut out);
        Value::Array(out)
    });
}

// The native row keys spell an item's kind in camel case, the web's in snake case; the rest of the key is the same.
fn web_key(key: &str) -> String {
    let (kind, id) = key.split_once(':').unwrap_or((key, ""));
    let mut out = String::new();
    for c in kind.chars() {
        if c.is_ascii_uppercase() {
            out.push('_');
        }
        out.push(c.to_ascii_lowercase());
    }
    if key.contains(':') { format!("{out}:{id}") } else { out }
}

fn spoken(rows: &TerminalRows, you: Option<&MessageAuthor>, recap_at: Option<usize>) -> Value {
    let speech: Vec<RowSpeech> = rows.rows.iter().map(|row| row_speech(Some(row), you)).collect();
    let nobody = RowSpeech::default();
    let listed: Vec<Value> = rows
        .rows
        .iter()
        .enumerate()
        .map(|(index, row)| {
            let before = index.checked_sub(1).map_or(&nobody, |before| &speech[before]);
            let current = &speech[index];
            let heading = heading_speaker(before, current).map(|speaker| {
                json!({
                    "label": speaker_label(speaker, "Agent", you),
                    "to": matches!(speaker, Speaker::Agent { .. }).then_some("Agent"),
                })
            });
            let band = match &current.speaker {
                Some(Speaker::Person(author)) => Some(person_hue(author.as_ref())),
                _ => None,
            };
            json!({
                "key": web_key(&row.key()),
                "speaker": speaker_key(current.speaker.as_ref()),
                "peerSend": current.peer_send,
                "face": speaker_key(turn_speaker(before, current)),
                "heading": heading,
                "band": band,
            })
        })
        .collect();
    json!({ "you": you, "recapAt": recap_at, "rows": listed })
}

#[test]
fn speakers_match_typescript_goldens() {
    check(
        ".speakers.json",
        &[],
        |case| json(&read(&format!("{case}.speakers.json"))),
        |case| {
            let items = items(case);
            let recap_at = (items.len() >= 4).then_some(items.len() / 2);
            let you = reader();
            json!([spoken(&TerminalRows::build(&items), None, None), spoken(&recap_rows(&items), Some(&you), recap_at)])
        },
    );
}

#[test]
fn subagent_frames_match_goldens() {
    own(".frames.lines.jsonl", ".events.jsonl", FRAMES_PENDING, true, |case| {
        let items = items(case);
        let mut seen: Vec<&str> = Vec::new();
        let mut out = Vec::new();
        for id in items.iter().filter_map(parent_tool_use_id) {
            if seen.contains(&id) {
                continue;
            }
            seen.push(id);
            let task = subagent_task(&items, id);
            let rows = TerminalRows::build_with(
                &subagent_items(&items, id),
                &BuildOptions { frame_task: task.as_deref(), ..BuildOptions::default() },
            );
            out.push(json!({ "frame": id }));
            planned(&rows, &TerminalExpansion::default(), Some(id), &mut out);
            planned(&rows, &TerminalExpansion::everything(&rows.rows), Some(id), &mut out);
        }
        Value::Array(out)
    });
}

fn color(color: Color) -> u32 {
    match color {
        Color::Default => 0,
        Color::Indexed(index) => 0x0100_0000 | index as u32,
        Color::Rgb(r, g, b) => 0x0200_0000 | (r as u32) << 16 | (g as u32) << 8 | b as u32,
    }
}

#[test]
fn vt_matches_goldens() {
    own(".screen.json", ".vt.json", SCREEN_PENDING, false, |case| {
        let input = json(&read(&format!("{case}.vt.json")));
        let mut vt = VtScreen::new(input["cols"].as_u64().unwrap() as usize, input["rows"].as_u64().unwrap() as usize, 1000);
        vt.feed(input["input"].as_str().unwrap());
        let lines: Vec<Value> = (0..vt.total_rows())
            .map(|index| {
                let mut runs: Vec<(wd_native::vt::Style, String)> = Vec::new();
                for cell in vt.line(index).iter().filter(|cell| !cell.continuation) {
                    let text = match &cell.text {
                        CellText::None => " ".to_owned(),
                        CellText::Char(c) => c.to_string(),
                        CellText::Cluster(s) => s.to_string(),
                    };
                    match runs.last_mut() {
                        Some((style, run)) if *style == cell.style => run.push_str(&text),
                        _ => runs.push((cell.style, text)),
                    }
                }
                Value::Array(
                    runs.into_iter()
                        .map(|(s, text)| {
                            let attrs = s.bold as u8
                                | (s.dim as u8) << 1
                                | (s.italic as u8) << 2
                                | (s.underline as u8) << 3
                                | (s.inverse as u8) << 4
                                | (s.strikethrough as u8) << 5
                                | (s.hidden as u8) << 6;
                            json!({ "fg": color(s.fg), "bg": color(s.bg), "attrs": attrs, "text": text })
                        })
                        .collect(),
                )
            })
            .collect();
        let (row, col) = vt.cursor();
        let mut screen = json!({
            "cursor": [row, col],
            "cursorVisible": vt.cursor_visible,
            "altScreen": vt.alt_screen_active,
            "bellCount": vt.bell_count,
            "applicationCursorKeys": vt.application_cursor_keys,
            "bracketedPaste": vt.bracketed_paste,
            "sgrMouse": vt.sgr_mouse,
            "focusReporting": vt.focus_reporting,
            "lines": lines,
        });
        if let Some(title) = &vt.title {
            screen["title"] = json!(title);
        }
        screen
    });
}

#[test]
fn every_case_has_its_golden() {
    let names: Vec<String> =
        std::fs::read_dir(dir()).expect("goldens").filter_map(|entry| entry.ok()?.file_name().to_str().map(str::to_owned)).collect();
    let missing: Vec<String> = names
        .iter()
        .filter_map(|name| {
            let wanted = match (name.strip_suffix(".events.jsonl"), name.strip_suffix(".vt.json")) {
                (Some(case), _) => {
                    vec![format!("{case}.lines.jsonl"), format!("{case}.open.lines.jsonl"), format!("{case}.full.lines.jsonl")]
                }
                (_, Some(case)) => vec![format!("{case}.screen.json")],
                _ => return None,
            };
            Some(wanted.into_iter().filter(|wanted| !names.contains(wanted)).collect::<Vec<_>>())
        })
        .flatten()
        .collect();
    assert!(missing.is_empty(), "goldens missing, run WD_CONFORMANCE_WRITE=1 cargo test -p wd-native --test conformance: {missing:?}");
}

#[test]
fn recap_matches_typescript_goldens() {
    check(
        ".recap.json",
        &[],
        |case| json(&read(&format!("{case}.recap.json"))),
        |case| {
            let engine = replay(case);
            let items = &engine.state.items;
            Value::Array(
                (0..=items.len())
                    .map(|boundary| {
                        let pending = boundary % 3;
                        let summary = summarize_since(items, pending, boundary);
                        json!({ "boundary": boundary, "pending": pending, "summary": summary, "line": recap_line(&summary) })
                    })
                    .collect(),
            )
        },
    );
}
