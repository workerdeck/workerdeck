use serde_json::json;
use std::path::Path;
use wd_native::controller::live::LiveSession;
use wd_native::planner::{Ink, InkRun, LineTail, Mark, Metrics, Role, Tone, Wrap, wrap_body};
use wd_native::snapshot::{VERSION, lines_block, shell_grid, transcript_layout, transcript_lines};

const METRICS: Metrics = Metrics { cell: 8.0, line: 16.0, width: 800.0, font_size: 13.0 };

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> &'a [u8] {
        let slice = &self.bytes[self.at..self.at + n];
        self.at += n;
        slice
    }
    fn u8(&mut self) -> u8 {
        self.take(1)[0]
    }
    fn u16(&mut self) -> u16 {
        u16::from_le_bytes(self.take(2).try_into().unwrap())
    }
    fn u32(&mut self) -> u32 {
        u32::from_le_bytes(self.take(4).try_into().unwrap())
    }
    fn f32(&mut self) -> f32 {
        f32::from_le_bytes(self.take(4).try_into().unwrap())
    }
    fn str16(&mut self) -> String {
        let n = self.u16() as usize;
        String::from_utf8(self.take(n).to_vec()).unwrap()
    }
    fn str32(&mut self) -> String {
        let n = self.u32() as usize;
        String::from_utf8(self.take(n).to_vec()).unwrap()
    }
}

fn session() -> LiveSession {
    let mut live = LiveSession::new(0, true, "n".into(), METRICS, None);
    live.opened();
    live.received(
        &json!({"type": "attached", "protocolVersion": 1, "replayingFrom": 0, "acks": true,
            "session": {"id": "s1", "status": "running", "cwd": "/repo", "createdAt": 1, "lastSeq": 0, "pendingPermissionCount": 0}})
        .to_string(),
        0.0,
    );
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/conformance/subagent.events.jsonl");
    for line in std::fs::read_to_string(path).unwrap().lines().filter(|line| !line.is_empty()) {
        live.received(line, 0.0);
    }
    live.take_effects();
    live
}

#[test]
fn the_layout_carries_every_row_key_and_height_in_order() {
    let live = session();
    let view = live.view();
    let bytes = transcript_layout(view);
    let mut r = Reader { bytes: &bytes, at: 0 };
    assert_eq!(r.u8(), VERSION);
    assert_eq!(r.u32() as usize, view.rows().len());
    for index in 0..view.rows().len() {
        assert_eq!(r.str16(), view.rows().rows[index].key());
        assert_eq!(r.f32(), view.book().height(index) as f32);
        r.u8();
    }
    r.take(4 + 8);
    assert_eq!(r.at, bytes.len());
}

#[test]
fn lines_decode_to_the_planned_text_and_skip_nothing() {
    let live = session();
    let view = live.view();
    let rows = view.rows().len();
    let bytes = transcript_lines(view, 0, rows + 5);
    let mut r = Reader { bytes: &bytes, at: 0 };
    assert_eq!(r.u8(), VERSION);
    assert_eq!((r.u32(), r.u32() as usize), (0, rows));
    for index in 0..rows {
        let planned = view.plan(index);
        assert_eq!(r.u32() as usize, planned.len());
        for line in &planned {
            r.take(4);
            let flags = r.bytes[r.at - 1];
            r.take(4);
            assert_eq!(r.str16(), line.gutter);
            assert_eq!(r.str32(), line.text);
            let runs = r.u16() as usize;
            r.take(runs * 9);
            if flags & 0x80 != 0 {
                r.take(8);
            }
            if flags & 0x40 != 0 {
                r.str16();
                r.take(16);
                r.str16();
                r.take(8 + 2);
                r.str16();
                r.str16();
                r.str16();
            }
            assert_eq!(r.take(8), [0, line.tail.mark as u8, 0xFF, 0xFF, 0, 0, 0, 0], "a plain line's tail carries its mark only");
        }
    }
    assert_eq!(r.at, bytes.len());
}

#[test]
fn the_line_tail_carries_role_mark_hue_face_and_ink() {
    let mut line = wrap_body("Approved by   Ana", &METRICS, &Wrap { tone: Tone::Faint, ..Wrap::default() }).remove(0);
    line.tail = LineTail {
        role: Role::Footer,
        mark: Mark::ToolDone,
        hue: Some(58),
        face: "self".into(),
        inks: vec![
            InkRun { start: 0, len: 8, ink: Ink::Tone(Tone::Green) },
            InkRun { start: 9, len: 2, ink: Ink::Hue(355) },
            InkRun { start: 14, len: 3, ink: Ink::Face { hue: 58, face: "person:ana@example.com".into() } },
        ],
    };
    let bytes = lines_block(&[line]);
    let mut r = Reader { bytes: &bytes, at: 0 };
    assert_eq!(r.u8(), VERSION);
    assert_eq!((r.u32(), r.u32(), r.u32()), (0, 1, 1));
    r.take(8);
    r.str16();
    assert_eq!(r.str32(), "Approved by   Ana");
    assert_eq!(r.u16(), 0);
    assert_eq!(
        (r.u8(), r.u8(), r.u16(), r.str16()),
        (2, Mark::ALL.iter().position(|m| m.raw() == "tool-done").unwrap() as u8, 58, "self".to_owned())
    );
    assert_eq!(r.u16(), 3);
    assert_eq!((r.u32(), r.u32(), r.u8(), r.u16()), (0, 8, 1, Tone::ALL.iter().position(|t| t.raw() == "green").unwrap() as u16));
    assert_eq!((r.u32(), r.u32(), r.u8(), r.u16()), (9, 2, 2, 355));
    assert_eq!((r.u32(), r.u32(), r.u8(), r.u16(), r.str16()), (14, 3, 3, 58, "person:ana@example.com".to_owned()));
    assert_eq!(r.at, bytes.len());
}

#[test]
fn mark_names_follow_the_web_row_marks() {
    let web = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/ui/src/components/terminal/row-mark.tsx"))
        .unwrap();
    let union = web.split("export type RowMarkName =").nth(1).unwrap().split("\n\n").next().unwrap();
    let names: Vec<&str> = union.split('\'').skip(1).step_by(2).collect();
    assert_eq!(names, Mark::ALL[1..].iter().map(|mark| mark.raw()).collect::<Vec<_>>());
}

#[test]
fn the_shell_grid_reads_back_the_screen() {
    let mut live = session();
    live.open_shell("sh_1", None, 20, 4);
    live.received(
        &json!({"type": "shell_attached", "shellId": "sh_1", "cols": 20, "rows": 4, "scrollback": "hello\r\nworld",
            "shell": {"id": "sh_1", "sessionId": "s1", "ordinal": 2, "command": "bash", "label": "bash", "cwd": "/repo",
                "owner": "user", "status": "running", "startedAt": 1, "bytes": 0, "cols": 20, "rows": 4}})
        .to_string(),
        0.0,
    );
    let shell = live.shell("sh_1").unwrap();
    let bytes = shell_grid(shell, 0, 100);
    let mut r = Reader { bytes: &bytes, at: 0 };
    assert_eq!(r.u8(), VERSION);
    r.take(8);
    assert_eq!((r.u16(), r.u16(), r.u32()), (20, 4, 4));
    assert_eq!((r.u16(), r.u16()), (1, 5));
    assert_eq!(r.u8() & 0b1101, 0b1101);
    assert_eq!((r.str16(), r.str16()), ("#2 bash".to_owned(), "running".to_owned()));
    assert_eq!((r.u32(), r.u32()), (0, 4));
    let mut text = Vec::new();
    for _ in 0..4 {
        let runs = r.u16();
        let mut line = String::new();
        for _ in 0..runs {
            r.take(11);
            line.push_str(&r.str32());
        }
        text.push(line.trim_end().to_owned());
    }
    assert_eq!(text, ["hello", "world", "", ""]);
    assert_eq!(r.at, bytes.len());
}

#[test]
fn tone_and_band_tables_follow_the_wire_bytes() {
    use wd_native::planner::{Band, Tone};
    for (i, tone) in Tone::ALL.iter().enumerate() {
        assert_eq!(*tone as usize, i, "{}", tone.raw());
    }
    for (i, band) in Band::ALL.iter().enumerate() {
        assert_eq!(*band as usize, i, "{}", band.raw());
    }
}
