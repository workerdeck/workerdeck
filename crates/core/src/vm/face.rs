use crate::rest::{ContextReading, SessionStatus};
use crate::vm::session_list::{SessionRow, SessionState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub const FACE_SWATCHES: [&str; 12] =
    ["blue", "indigo", "violet", "rose", "coral", "copper", "amber", "olive", "green", "mint", "teal", "steel"];
pub const CONTEXT_VISIBLE: f64 = 0.2;
pub const CONTEXT_CAUTION: f64 = 0.3;
pub const CONTEXT_CRITICAL: f64 = 0.5;

// The web's `contextWarning`: amber from the first caution, coral once it is critical.
pub fn context_warning(context: Option<f64>) -> Option<&'static str> {
    match context {
        Some(c) if c >= CONTEXT_CRITICAL => Some("coral"),
        Some(c) if c >= CONTEXT_CAUTION => Some("amber"),
        _ => None,
    }
}

pub fn context_percent(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite()).map(|v| v.clamp(0.0, 100.0).floor())
}

pub fn context_fill(context: Option<f64>) -> Option<&'static str> {
    context.filter(|v| *v >= CONTEXT_VISIBLE).map(|v| context_warning(Some(v)).unwrap_or("neutral"))
}

#[derive(Debug, Serialize)]
pub struct ContextGauge {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker: Option<f64>,
}

pub fn context_gauge(usage: Option<&ContextReading>) -> ContextGauge {
    let percent = context_percent(usage.map(|u| u.percentage));
    if let Some(u) = usage
        && percent.is_some()
        && let Some(at) = u.auto_compact_at.filter(|at| *at > 0.0 && *at < u.max_tokens)
    {
        let fill = if u.total_tokens >= at * 0.8 { "amber" } else { "neutral" };
        return ContextGauge { percent, fill: Some(fill), marker: Some(at / u.max_tokens * 100.0) };
    }
    ContextGauge { percent, fill: context_fill(percent.map(|p| p / 100.0)), marker: None }
}

const PROJECT_SWATCHES: [&str; 8] = ["blue", "violet", "green", "copper", "rose", "teal", "olive", "indigo"];
pub const FACE_ANIMALS: [&str; 13] =
    ["fox", "hare", "bear", "cat", "hound", "mouse", "elephant", "owl", "koala", "bat", "deer", "lynx", "ram"];
const BLINK_SAMPLES: usize = 1000;
const MOTION_SAMPLES: usize = 240;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FaceState {
    Idle,
    Asleep,
    Starting,
    Working,
    Attention,
    Failed,
    Closed,
}

impl FaceState {
    fn name(self) -> &'static str {
        match self {
            FaceState::Idle => "idle",
            FaceState::Asleep => "asleep",
            FaceState::Starting => "starting",
            FaceState::Working => "working",
            FaceState::Attention => "attention",
            FaceState::Failed => "failed",
            FaceState::Closed => "closed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FaceTheme {
    Dark,
    Light,
}

pub fn fnv1a(key: &str) -> u32 {
    key.encode_utf16().fold(0x811c_9dc5u32, |hash, unit| (hash ^ unit as u32).wrapping_mul(0x0100_0193))
}

pub const PERSON_HUES: [u16; 12] = [82, 355, 128, 205, 302, 32, 250, 174, 58, 278, 152, 330];
pub const DEFAULT_PERSON_HUE: u16 = 128;

fn author_hue(key: &str) -> u16 {
    PERSON_HUES[fnv1a(key) as usize % PERSON_HUES.len()]
}

pub fn name_hue(name: &str) -> u16 {
    author_hue(&format!("name:{name}"))
}

pub fn person_hue(author: Option<&crate::rest::MessageAuthor>) -> u16 {
    let Some(author) = author else { return DEFAULT_PERSON_HUE };
    match author.login.as_ref().filter(|s| !s.is_empty()) {
        Some(login) => author_hue(&login.to_lowercase()),
        None => name_hue(&author.name),
    }
}

pub fn agent_hue(info: &crate::rest::SessionInfo) -> u16 {
    let color = info.agent.as_ref().and_then(|a| resolve_agent_face(a.face.as_ref(), &a.id).color);
    hue(color.as_deref().unwrap_or_else(|| face_project_of(info))) as u16
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IdentityRole {
    Name,
    Band,
    FaceWash,
}

pub fn identity_color(hue: u16, theme: FaceTheme, role: IdentityRole) -> u32 {
    let (l, c, wash, band_l, mix, bg) = match theme {
        FaceTheme::Dark => (0.8, 0.12, 0.24, 0.3, 0.32, 0.0),
        FaceTheme::Light => (0.5, 0.15, 0.16, 0.93, 0.70, 1.0),
    };
    let (l, c, alpha): (f64, f64, f64) = match role {
        IdentityRole::Name => (l, c, 1.0),
        IdentityRole::FaceWash => (l, c, wash),
        IdentityRole::Band => (band_l * mix + bg * (1.0 - mix), 0.05 * mix, 1.0),
    };
    let [r, g, b] = oklch_srgb(l, c, hue.into()).map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u32);
    ((alpha * 255.0).round() as u32) << 24 | r << 16 | g << 8 | b
}

pub fn project_swatch(key: &str) -> &'static str {
    PROJECT_SWATCHES[(fnv1a(key) as usize) % PROJECT_SWATCHES.len()]
}

// A project heading's tile in its faces' swatch: the wash behind, the glow for its glyph, as sRGB hex.
pub fn project_tile(key: &str, theme: FaceTheme) -> (String, String) {
    let swatch = project_swatch(key);
    let hex = |tone: &str| {
        let (l, c) = tone_values(theme, tone);
        let [r, g, b] = oklch_srgb(l, c, hue(swatch)).map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u32);
        format!("#{r:02x}{g:02x}{b:02x}")
    };
    (hex("wash"), hex(if theme == FaceTheme::Dark { "glow" } else { "deep" }))
}

pub fn face_project_of(info: &crate::rest::SessionInfo) -> &'static str {
    project_swatch(info.project.as_ref().map(|p| p.root.as_str()).unwrap_or(&info.cwd))
}

fn is_swatch(name: &str) -> bool {
    FACE_SWATCHES.contains(&name)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AgentFace {
    pub v: u8,
    pub animal: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

pub fn resolve_agent_face(face: Option<&Value>, agent_id: &str) -> AgentFace {
    let field = |name: &str| face.and_then(|value| value.get(name)).and_then(Value::as_str);
    let animal =
        field("animal").filter(|a| FACE_ANIMALS.contains(a)).unwrap_or_else(|| FACE_ANIMALS[fnv1a(agent_id) as usize % FACE_ANIMALS.len()]);
    AgentFace { v: 2, animal: animal.into(), color: field("color").filter(|c| is_swatch(c)).map(str::to_owned) }
}

pub fn face_state_of(row: &SessionRow, state: Option<SessionState>) -> FaceState {
    let info = &row.info;
    match state.unwrap_or(row.state) {
        SessionState::Attention => FaceState::Attention,
        SessionState::Ended if info.status == SessionStatus::Failed => FaceState::Failed,
        SessionState::Ended => FaceState::Closed,
        SessionState::Working if info.status == SessionStatus::Starting => FaceState::Starting,
        SessionState::Working => FaceState::Working,
        SessionState::Idle if info.engine_asleep == Some(true) => FaceState::Asleep,
        SessionState::Idle => FaceState::Idle,
    }
}

pub(crate) fn hue(swatch: &str) -> f64 {
    match swatch {
        "indigo" => 278.0,
        "violet" => 302.0,
        "rose" => 355.0,
        "coral" => 32.0,
        "copper" => 58.0,
        "amber" => 82.0,
        "olive" => 120.0,
        "green" => 152.0,
        "mint" => 174.0,
        "teal" => 205.0,
        _ => 250.0,
    }
}

fn tone_values(theme: FaceTheme, tone: &str) -> (f64, f64) {
    match (theme, tone) {
        (FaceTheme::Dark, "wash") => (0.34, 0.05),
        (FaceTheme::Dark, "base") => (0.64, 0.095),
        (FaceTheme::Dark, "deep") => (0.48, 0.08),
        (FaceTheme::Dark, "soft") => (0.82, 0.05),
        (FaceTheme::Dark, "glow") => (0.86, 0.15),
        (FaceTheme::Dark, "screen") => (0.25, 0.025),
        (FaceTheme::Dark, _) => (0.23, 0.03),
        (FaceTheme::Light, "wash") => (0.91, 0.045),
        (FaceTheme::Light, "base") => (0.7, 0.11),
        (FaceTheme::Light, "deep") => (0.54, 0.1),
        (FaceTheme::Light, "soft") => (0.93, 0.04),
        (FaceTheme::Light, "glow") => (0.8, 0.16),
        (FaceTheme::Light, "screen") => (0.3, 0.03),
        (FaceTheme::Light, _) => (0.27, 0.035),
    }
}

fn fixed(value: f64, digits: usize) -> f64 {
    format!("{value:.digits$}").parse().unwrap_or(value)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum Seg {
    M(f64, f64),
    L(f64, f64),
    Q(f64, f64, f64, f64),
    Z,
}

fn path_numbers(body: &str) -> Vec<f64> {
    let mut out = Vec::new();
    let bytes = body.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let start = i;
        if bytes[i] == b'-' {
            i += 1;
        }
        let digits = i;
        let mut dot = false;
        while i < bytes.len() && (bytes[i].is_ascii_digit() || (bytes[i] == b'.' && !dot)) {
            dot |= bytes[i] == b'.';
            i += 1;
        }
        if i > digits {
            out.extend(body[start..i].parse::<f64>().ok());
        } else {
            i = start + 1;
        }
    }
    out
}

pub fn absolute_path(d: &str) -> Vec<Seg> {
    let mut out = Vec::new();
    let (mut x, mut y, mut sx, mut sy) = (0.0, 0.0, 0.0, 0.0);
    let mut control: Option<(f64, f64)> = None;
    let starts: Vec<usize> = d.char_indices().filter(|(_, c)| "MmLlHhVvQqTtZz".contains(*c)).map(|(i, _)| i).collect();
    for (index, &at) in starts.iter().enumerate() {
        let op = d.as_bytes()[at] as char;
        let n = path_numbers(&d[at + 1..starts.get(index + 1).copied().unwrap_or(d.len())]);
        let rel = op.is_ascii_lowercase();
        let upper = op.to_ascii_uppercase();
        if upper == 'Z' {
            out.push(Seg::Z);
            (x, y) = (sx, sy);
            control = None;
            continue;
        }
        let step = match upper {
            'H' | 'V' => 1,
            'Q' => 4,
            _ => 2,
        };
        for (i, a) in n.chunks(step).enumerate() {
            if a.len() < step {
                break;
            }
            match upper {
                'H' => {
                    x = if rel { x + a[0] } else { a[0] };
                    out.push(Seg::L(x, y));
                    control = None;
                }
                'V' => {
                    y = if rel { y + a[0] } else { a[0] };
                    out.push(Seg::L(x, y));
                    control = None;
                }
                'Q' => {
                    let c = if rel { (x + a[0], y + a[1]) } else { (a[0], a[1]) };
                    (x, y) = if rel { (x + a[2], y + a[3]) } else { (a[2], a[3]) };
                    out.push(Seg::Q(c.0, c.1, x, y));
                    control = Some(c);
                }
                'T' => {
                    let c = control.map_or((x, y), |(cx, cy)| (2.0 * x - cx, 2.0 * y - cy));
                    (x, y) = if rel { (x + a[0], y + a[1]) } else { (a[0], a[1]) };
                    out.push(Seg::Q(c.0, c.1, x, y));
                    control = Some(c);
                }
                _ => {
                    (x, y) = if rel { (x + a[0], y + a[1]) } else { (a[0], a[1]) };
                    let r#move = upper == 'M' && i == 0;
                    out.push(if r#move { Seg::M(x, y) } else { Seg::L(x, y) });
                    if r#move {
                        (sx, sy) = (x, y);
                    }
                    control = None;
                }
            }
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct FaceDrawing {
    pub opacity: f64,
    pub ops: Vec<FaceOp>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum FaceOp {
    Push(FaceGroup),
    Pop,
    Rect(FaceRect),
    Path(FacePath),
}

#[derive(Debug, Clone, PartialEq)]
pub struct FaceGroup {
    pub transform: [f64; 6],
    pub clip: Vec<FaceClip>,
    pub motions: Vec<FaceMotion>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaceClip {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaceStroke {
    pub color: u32,
    pub width: f64,
    pub round_cap: bool,
    pub round_join: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FaceRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    pub fill: Option<u32>,
    pub stroke: Option<FaceStroke>,
    pub opacity: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FacePath {
    pub segs: Vec<Seg>,
    pub fill: Option<u32>,
    pub stroke: Option<FaceStroke>,
    pub opacity: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]

pub enum MotionKind {
    Blink,
    Flick,
    Pulse,
    Cursor,
    Look,
    Write,
    Call,
    Rest,
    Soft,
    Open,
    Rise,
    Perk,
}
pub const MOTION_KINDS: [MotionKind; 12] = [
    MotionKind::Blink,
    MotionKind::Flick,
    MotionKind::Pulse,
    MotionKind::Cursor,
    MotionKind::Look,
    MotionKind::Write,
    MotionKind::Call,
    MotionKind::Rest,
    MotionKind::Soft,
    MotionKind::Open,
    MotionKind::Rise,
    MotionKind::Perk,
];
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FaceMotion {
    pub kind: MotionKind,
    pub duration: f64,
    pub delay: f64,
    pub iterations: u32,
    pub reverse: bool,
    pub origin_x: f64,
    pub origin_y: f64,
}
const IDENTITY: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

fn mul(m: [f64; 6], n: [f64; 6]) -> [f64; 6] {
    [
        m[0] * n[0] + m[2] * n[1],
        m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3],
        m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4],
        m[1] * n[4] + m[3] * n[5] + m[5],
    ]
}

fn srgb_decode(v: f64) -> f64 {
    let sign = v.signum();
    let v = v.abs();
    sign * if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
}

fn srgb_encode(v: f64) -> f64 {
    let sign = v.signum();
    let v = v.abs();
    sign * if v <= 0.003_130_8 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }
}

fn oklch_srgb(l: f64, c: f64, h: f64) -> [f64; 3] {
    let (sin, cos) = h.to_radians().sin_cos();
    let (a, b) = (c * cos, c * sin);
    let l_ = (l + 0.396_337_777_4 * a + 0.215_803_757_3 * b).powi(3);
    let m_ = (l - 0.105_561_345_8 * a - 0.063_854_172_8 * b).powi(3);
    let s_ = (l - 0.089_484_177_5 * a - 1.291_485_548 * b).powi(3);
    [
        srgb_encode(4.076_741_662_1 * l_ - 3.307_711_591_3 * m_ + 0.230_969_929_2 * s_),
        srgb_encode(-1.268_438_004_6 * l_ + 2.609_757_401_1 * m_ - 0.341_319_396_5 * s_),
        srgb_encode(-0.004_196_086_3 * l_ - 0.703_418_614_7 * m_ + 1.707_614_701 * s_),
    ]
}

fn hex_srgb(hex: &str) -> [f64; 3] {
    let digits = hex.trim_start_matches('#');
    let wide: String = if digits.len() == 3 { digits.chars().flat_map(|c| [c, c]).collect() } else { digits.to_owned() };
    let value = u32::from_str_radix(&wide, 16).unwrap_or(0);
    [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map(|c| c as f64 / 255.0)
}

fn display_p3(srgb: [f64; 3]) -> u32 {
    let [r, g, b] = srgb.map(srgb_decode);
    let p3 = [
        0.822_461_968_7 * r + 0.177_538_031_3 * g,
        0.033_194_198_4 * r + 0.966_805_801_6 * g,
        0.017_082_630_9 * r + 0.072_397_440_7 * g + 0.910_519_928_4 * b,
    ];
    let [r, g, b] = p3.map(|c| (srgb_encode(c).clamp(0.0, 1.0) * 255.0).round() as u32);
    0xff00_0000 | (r << 16) | (g << 8) | b
}

#[derive(Deserialize)]
struct Shape {
    ear: String,
    shade: String,
    head: String,
    chin: String,
    antlers: Option<String>,
    y: f64,
    scale: f64,
}

#[derive(Deserialize)]
struct Geometry {
    shapes: HashMap<String, Shape>,
    glyphs: HashMap<String, Vec<[f64; 5]>>,
}

static FOLD: std::sync::LazyLock<Geometry> = std::sync::LazyLock::new(|| serde_json::from_str(include_str!("fold.json")).unwrap());

fn transform(x: f64, y: f64, angle: f64, scale: f64) -> [f64; 6] {
    let (sin, cos) = angle.to_radians().sin_cos();
    [cos * scale, sin * scale, -sin * scale, cos * scale, x, y]
}

fn pivot(x: f64, y: f64, angle: f64, scale: f64) -> [f64; 6] {
    mul(transform(x, y, angle, scale), transform(-x, -y, 0.0, 1.0))
}

fn group(transform: [f64; 6], motion: Option<FaceMotion>) -> FaceOp {
    FaceOp::Push(FaceGroup { transform, clip: vec![], motions: motion.into_iter().collect() })
}

fn polygon(points: &str, color: u32, opacity: f64) -> FaceOp {
    FaceOp::Path(FacePath { segs: absolute_path(&format!("M{points}Z")), fill: Some(color), stroke: None, opacity })
}

pub fn face_drawing(
    animal: &str,
    color: &str,
    state: FaceState,
    kind: Option<&str>,
    phase: &str,
    size: f64,
    theme: FaceTheme,
) -> FaceDrawing {
    use MotionKind::*;
    let mode = if state == FaceState::Working {
        kind.filter(|k| matches!(*k, "reading" | "writing" | "command")).unwrap_or("thinking")
    } else {
        state.name()
    };
    let shape = FOLD.shapes.get(animal).unwrap_or(&FOLD.shapes["fox"]);
    let (l, c) = tone_values(theme, "base");
    let rgb = oklch_srgb(l, if color == "steel" { fixed(c * 0.18, 3) } else { c }, hue(color));
    let base = display_p3(rgb);
    let light = display_p3(rgb.map(|v| v * 0.32 + 0.68));
    let delay = if phase.is_empty() { 0.0 } else { -f64::from(fnv1a(phase) % 7000) / 1000.0 };
    let motion =
        |kind, duration, origin_x, origin_y| FaceMotion { kind, duration, origin_x, origin_y, delay, iterations: 0, reverse: false };
    let mut ops = vec![];
    if mode == "attention" {
        let width = 64.0 / size.max(1.0);
        let inset = -0.64 - width / 2.0;
        let stroke = FaceStroke {
            color: display_p3(hex_srgb(if theme == FaceTheme::Dark { "#f5a623" } else { "#f0a020" })),
            width,
            round_cap: false,
            round_join: false,
        };
        ops.push(FaceOp::Rect(FaceRect {
            x: inset,
            y: inset,
            width: 32.0 - 2.0 * inset,
            height: 32.0 - 2.0 * inset,
            radius: 11.32 + width / 2.0,
            fill: None,
            stroke: Some(stroke),
            opacity: 1.0,
        }));
    }
    let shift = |y| transform(0.0, y, 0.0, 1.0);
    let pose = match mode {
        "thinking" => mul(pivot(16.0, 22.4, -7.0, 1.0), shift(-0.64)),
        "reading" => mul(pivot(16.0, 22.4, 3.0, 1.0), shift(0.64)),
        "writing" => mul(pivot(16.0, 22.4, 6.0, 1.0), shift(0.96)),
        "attention" => mul(shift(-0.96), pivot(16.0, 22.4, 0.0, 0.95)),
        "asleep" => mul(shift(1.6), pivot(16.0, 22.4, -6.0, 0.95)),
        "starting" => shift(-0.64),
        _ => IDENTITY,
    };
    ops.push(group(pose, (mode == "asleep").then(|| motion(Soft, 4.8, 16.0, 28.8))));
    for left in [true, false] {
        let mirror = if left { IDENTITY } else { [-1.0, 0.0, 0.0, 1.0, 32.0, 0.0] };
        let angle = match mode {
            "starting" => 6.0,
            "attention" => 11.0,
            "asleep" => -16.0,
            "failed" => -22.0,
            "thinking" if left => -13.0,
            _ => 0.0,
        };
        let tip = match mode {
            "starting" => Some(motion(Perk, 2.2, 8.0, 12.8)),
            "idle" if left => Some(motion(Flick, 11.0, 8.0, 12.8)),
            _ => None,
        };
        ops.push(group(mul(mirror, pivot(8.0, 12.8, angle, 1.0)), tip));
        ops.push(polygon(&shape.ear, base, 1.0));
        ops.push(polygon(&shape.shade, display_p3(hex_srgb("#101923")), 0.32));
        ops.push(FaceOp::Pop);
    }
    if let Some(d) = &shape.antlers {
        ops.push(FaceOp::Path(FacePath {
            segs: absolute_path(d),
            fill: None,
            stroke: Some(FaceStroke { color: base, width: 2.0, round_cap: false, round_join: false }),
            opacity: 1.0,
        }));
    }
    ops.push(polygon(&shape.head, base, 1.0));
    ops.push(polygon(&shape.chin, light, 1.0));
    let track = match mode {
        "reading" => Some(motion(Look, 2.7, 0.0, 0.0)),
        "writing" => Some(motion(Write, 1.5, 0.0, 0.0)),
        "attention" => Some(motion(Call, 2.0, 0.0, 0.0)),
        "asleep" => Some(motion(Rest, 5.0, 0.0, 0.0)),
        _ => None,
    };
    ops.push(group(transform(16.0, shape.y, 0.0, shape.scale), track));
    let lids = match mode {
        "idle" => Some(motion(Blink, 6.0, 0.0, 0.0)),
        "starting" => Some(motion(Open, 2.2, 0.0, 1.0)),
        _ => None,
    };
    for (i, &[x, y, length, width, angle]) in FOLD.glyphs[mode].iter().enumerate() {
        let beat = match mode {
            "thinking" => Some(FaceMotion { delay: delay + i as f64 * 0.18, ..motion(Pulse, 1.5, 0.0, 0.0) }),
            "command" if i == 2 => Some(motion(Cursor, 1.0, 0.0, -2.0)),
            "starting" if i == 2 => Some(motion(Rise, 2.2, 0.0, 0.0)),
            _ => None,
        };
        if i < 2 && lids.is_some() {
            ops.push(group(IDENTITY, lids));
        }
        ops.push(group(transform(x, y, angle, 1.0), beat));
        ops.push(FaceOp::Rect(FaceRect {
            x: -width / 2.0,
            y: -length / 2.0,
            width,
            height: length,
            radius: 0.0,
            fill: Some(light),
            stroke: None,
            opacity: 1.0,
        }));
        ops.push(FaceOp::Pop);
        if i < 2 && lids.is_some() {
            ops.push(FaceOp::Pop);
        }
    }
    ops.extend([FaceOp::Pop, FaceOp::Pop]);
    FaceDrawing { opacity: if mode == "closed" { 0.55 } else { 1.0 }, ops }
}

#[derive(Debug, Clone, Copy, Default)]
struct Xf {
    tx: f64,
    ty: f64,
    sx: f64,
    sy: f64,
    rot: f64,
}

const NO_XF: Xf = Xf { tx: 0.0, ty: 0.0, sx: 1.0, sy: 1.0, rot: 0.0 };

fn tx(tx: f64) -> Option<Xf> {
    Some(Xf { tx, ..NO_XF })
}

fn ty(ty: f64) -> Option<Xf> {
    Some(Xf { ty, ..NO_XF })
}

fn sy(sy: f64) -> Option<Xf> {
    Some(Xf { sy, ..NO_XF })
}

fn sc(sx: f64, sy: f64) -> Option<Xf> {
    Some(Xf { sx, sy, ..NO_XF })
}

#[derive(Debug, Clone, Copy)]
enum Ease {
    Bezier(f64, f64, f64, f64),
    Steps(u32),
}

const EASE: Ease = Ease::Bezier(0.25, 0.1, 0.25, 1.0);
const EASE_IN_OUT: Ease = Ease::Bezier(0.42, 0.0, 0.58, 1.0);

fn bezier(p1: f64, p2: f64, t: f64) -> f64 {
    3.0 * (1.0 - t).powi(2) * t * p1 + 3.0 * (1.0 - t) * t * t * p2 + t.powi(3)
}

fn ease(e: Ease, p: f64) -> f64 {
    match e {
        Ease::Steps(n) => ((p * n as f64).floor() / n as f64).min(1.0),
        Ease::Bezier(x1, y1, x2, y2) => {
            let (mut lo, mut hi) = (0.0, 1.0);
            for _ in 0..40 {
                let mid = (lo + hi) / 2.0;
                if bezier(x1, x2, mid) < p {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            bezier(y1, y2, (lo + hi) / 2.0)
        }
    }
}

type Key = (&'static [f64], Option<Xf>, Option<f64>);

struct Keyframes {
    ease: Ease,
    keys: Vec<Key>,
}

fn keyframes(kind: MotionKind) -> Keyframes {
    use MotionKind::*;
    let rotate = |rot| Some(Xf { rot, ..NO_XF });
    let move_by = |tx, ty| Some(Xf { tx, ty, ..NO_XF });
    let (ease, keys): (Ease, Vec<Key>) = match kind {
        Blink => (EASE, vec![(&[0.0, 0.92, 0.98, 1.0], sy(1.0), None), (&[0.95], sy(0.15), None)]),
        Flick => (EASE, vec![(&[0.0, 0.62, 0.69, 1.0], rotate(0.0), None), (&[0.64], rotate(-14.0), None), (&[0.66], rotate(5.0), None)]),
        Pulse | Cursor => (
            Ease::Steps(if kind == Pulse { 9 } else { 6 }),
            vec![(&[0.0, 1.0], sc(1.0, 1.0), Some(1.0)), (&[0.5], sc(0.72, 0.72), Some(0.35))],
        ),
        Look => (Ease::Steps(16), vec![(&[0.0, 1.0], tx(-1.6), None), (&[0.5], tx(1.6), None)]),
        Write => (
            Ease::Steps(6),
            vec![
                (&[0.0, 1.0], move_by(-0.96, 0.4), None),
                (&[0.25], move_by(-0.32, -0.4), None),
                (&[0.5], move_by(0.32, 0.4), None),
                (&[0.75], move_by(0.96, -0.4), None),
            ],
        ),
        Call => (Ease::Steps(4), vec![(&[0.0, 0.24, 1.0], ty(0.0), None), (&[0.12], ty(-0.96), None)]),
        Rest => (Ease::Steps(30), vec![(&[0.0, 1.0], ty(0.0), Some(1.0)), (&[0.5], ty(0.64), Some(0.55))]),
        Soft => (
            Ease::Steps(29),
            vec![(&[0.0, 1.0], sc(1.0, 1.0), None), (&[0.5], Some(Xf { ty: -0.448, sx: 1.008, sy: 1.018, ..NO_XF }), None)],
        ),
        Open => (EASE_IN_OUT, vec![(&[0.0, 0.17, 1.0], sy(0.43), None), (&[0.38], sy(1.18), None), (&[0.5, 0.84], sy(1.0), None)]),
        Rise => (EASE_IN_OUT, vec![(&[0.0, 0.18, 1.0], ty(0.64), None), (&[0.4], ty(-0.96), None), (&[0.56, 0.75], ty(-0.64), None)]),
        Perk => {
            (EASE_IN_OUT, vec![(&[0.0, 0.15, 1.0], rotate(-7.0), None), (&[0.39], rotate(5.0), None), (&[0.54, 0.76], rotate(0.0), None)])
        }
    };
    Keyframes { ease, keys }
}

fn track<T: Copy>(frames: &Keyframes, pick: impl Fn(&Key) -> Option<T>) -> Vec<(f64, T)> {
    let mut out: Vec<(f64, T)> = frames.keys.iter().filter_map(|k| pick(k).map(|v| k.0.iter().map(move |&at| (at, v)))).flatten().collect();
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    out
}

fn at_track<T: Copy>(track: &[(f64, T)], p: f64, e: Ease, lerp: impl Fn(T, T, f64) -> T) -> Option<T> {
    let first = track.first()?;
    if p <= first.0 {
        return Some(first.1);
    }
    for pair in track.windows(2) {
        let ((a, va), (b, vb)) = (pair[0], pair[1]);
        if p <= b {
            let span = b - a;
            return Some(if span <= 0.0 { vb } else { lerp(va, vb, ease(e, (p - a) / span)) });
        }
    }
    track.last().map(|l| l.1)
}

fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

// Samples per cycle, each `[tx, ty, sx, sy, rotate degrees, opacity]`; a client looks them up by progress and lerps.
pub fn motion_samples(kind: MotionKind) -> Vec<[f64; 6]> {
    let frames = keyframes(kind);
    let transforms = track(&frames, |k| k.1);
    let opacities = track(&frames, |k| k.2);
    let n = if kind == MotionKind::Blink { BLINK_SAMPLES } else { MOTION_SAMPLES };
    (0..=n)
        .map(|i| {
            let p = i as f64 / n as f64;
            let xf = at_track(&transforms, p, frames.ease, |a, b, t| Xf {
                tx: lerp(a.tx, b.tx, t),
                ty: lerp(a.ty, b.ty, t),
                sx: lerp(a.sx, b.sx, t),
                sy: lerp(a.sy, b.sy, t),
                rot: lerp(a.rot, b.rot, t),
            })
            .unwrap_or(NO_XF);
            let opacity = at_track(&opacities, p, frames.ease, lerp).unwrap_or(1.0);
            [xf.tx, xf.ty, xf.sx, xf.sy, xf.rot, opacity]
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_project_tile_is_two_hex_colours_of_its_swatch() {
        let (wash, glyph) = project_tile("/work/app", FaceTheme::Dark);
        assert_eq!(wash.len(), 7);
        assert_eq!(glyph.len(), 7);
        assert_ne!(wash, glyph);
        assert_eq!(project_tile("/work/app", FaceTheme::Dark), (wash, glyph));
    }

    #[test]
    fn oklch_lands_on_known_srgb() {
        let [r, g, b] = oklch_srgb(0.627_955, 0.257_683, 29.233_885);
        assert!((r - 1.0).abs() < 1e-3 && g.abs() < 1e-3 && b.abs() < 1e-3, "{r} {g} {b}");
        assert_eq!(display_p3([1.0, 1.0, 1.0]), 0xffff_ffff);
        assert_eq!(display_p3(hex_srgb("#000")), 0xff00_0000);
    }

    #[test]
    fn all_animals_draw_the_generated_glyphs_in_balanced_groups() {
        for animal in FACE_ANIMALS {
            let shape = &FOLD.shapes[animal];
            for (mode, glyph) in &FOLD.glyphs {
                let state = serde_json::from_value(Value::String(mode.clone())).unwrap_or(FaceState::Working);
                let drawing = face_drawing(animal, "mint", state, Some(mode), "a", 28.0, FaceTheme::Dark);
                let mut stack = Vec::new();
                let mut paths = Vec::new();
                let mut strokes = Vec::new();
                for op in drawing.ops {
                    match op {
                        FaceOp::Push(g) => stack.push(g.transform),
                        FaceOp::Pop => {
                            stack.pop().unwrap();
                        }
                        FaceOp::Path(path) => paths.push(path),
                        FaceOp::Rect(r) if r.fill.is_some() => {
                            let t = stack.last().unwrap();
                            assert_eq!(r.fill, paths.last().unwrap().fill);
                            strokes.push([t[4], t[5], r.height, r.width, t[1].atan2(t[0]).to_degrees().round()]);
                        }
                        FaceOp::Rect(_) => assert_eq!(mode, "attention"),
                    }
                }
                assert!(stack.is_empty());
                assert_eq!(paths.len(), 6 + usize::from(shape.antlers.is_some()));
                assert_eq!(paths[0].segs, paths[2].segs);
                assert_ne!(paths[0].fill, paths.last().unwrap().fill);
                assert_eq!(&strokes, glyph);
                assert_eq!(drawing.opacity, if mode == "closed" { 0.55 } else { 1.0 });
            }
        }
    }
}
