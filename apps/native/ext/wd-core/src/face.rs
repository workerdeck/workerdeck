// An agent's face for TSX: the card carries the core's recipe (`Face`), `Faces.drawing` turns it into flat Canvas ops
// at a size and appearance, and `Faces.motions` hands the motion keyframes over once, thinned to the points that
// matter, so the Canvas runs them as native animations.

use nsh_core::prelude::*;
use wdffi::{FaceDrawing, FaceMotionKind, FaceOp, FaceSeg, FaceSlot, FaceSpec, FaceState, FaceStroke};

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct FacePart {
    pub kind: String,
    pub color: Option<String>,
}

/// An agent's face recipe, as the list hands it to `Faces.drawing`.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Face {
    pub backdrop: Option<String>,
    pub tile: FacePart,
    pub antenna: FacePart,
    pub visor: FacePart,
    pub eyes: FacePart,
    pub mouth: FacePart,
    pub project: String,
    pub phase: String,
    /// `idle`, `asleep`, `starting`, `working`, `attention`, `failed` or `closed`.
    pub state: String,
    pub context: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct FaceClipRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct FaceMove {
    pub kind: String,
    /// Seconds.
    pub duration: f64,
    pub delay: f64,
    /// 0 repeats forever.
    pub iterations: u32,
    pub reverse: bool,
    pub origin_x: f64,
    pub origin_y: f64,
}

/// One drawing step: `push` (a group: `transform`, `clip`, `moves`), `pop`, `rect` or `path` (`d`, SVG syntax).
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct FaceStep {
    pub op: String,
    pub transform: Vec<f64>,
    pub clip: Vec<FaceClipRect>,
    pub moves: Vec<FaceMove>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    pub d: String,
    pub fill: Option<String>,
    pub stroke: Option<String>,
    pub stroke_width: f64,
    pub round_cap: bool,
    pub round_join: bool,
    pub opacity: f64,
}

/// A face ready to draw in its 32-unit box (scale by size / 32).
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct FacePicture {
    pub opacity: f64,
    pub steps: Vec<FaceStep>,
}

/// One channel of a motion (`0` tx, `1` ty, `2` sx, `3` sy, `4` rotate degrees, `5` opacity) as keyframes over one
/// cycle: `offsets` from 0 to 1, `values` at them.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct MotionChannel {
    pub channel: u32,
    pub offsets: Vec<f64>,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct MotionTrack {
    pub kind: String,
    pub channels: Vec<MotionChannel>,
}

pub(crate) fn state_name(state: FaceState) -> &'static str {
    match state {
        FaceState::Idle => "idle",
        FaceState::Asleep => "asleep",
        FaceState::Starting => "starting",
        FaceState::Working => "working",
        FaceState::Attention => "attention",
        FaceState::Failed => "failed",
        FaceState::Closed => "closed",
    }
}

fn state_of(name: &str) -> FaceState {
    match name {
        "asleep" => FaceState::Asleep,
        "starting" => FaceState::Starting,
        "working" => FaceState::Working,
        "attention" => FaceState::Attention,
        "failed" => FaceState::Failed,
        "closed" => FaceState::Closed,
        _ => FaceState::Idle,
    }
}

fn kind_name(kind: FaceMotionKind) -> String {
    format!("{kind:?}").to_lowercase()
}

impl From<FaceSpec> for Face {
    fn from(spec: FaceSpec) -> Self {
        let part = |slot: FaceSlot| FacePart { kind: slot.kind, color: slot.color };
        Face {
            backdrop: spec.backdrop,
            tile: part(spec.tile),
            antenna: part(spec.antenna),
            visor: part(spec.visor),
            eyes: part(spec.eyes),
            mouth: part(spec.mouth),
            project: spec.project,
            phase: spec.phase,
            state: state_name(spec.state).into(),
            context: spec.context,
        }
    }
}

impl From<Face> for FaceSpec {
    fn from(face: Face) -> Self {
        let slot = |part: FacePart| FaceSlot { kind: part.kind, color: part.color };
        FaceSpec {
            backdrop: face.backdrop,
            tile: slot(face.tile),
            antenna: slot(face.antenna),
            visor: slot(face.visor),
            eyes: slot(face.eyes),
            mouth: slot(face.mouth),
            project: face.project,
            phase: face.phase,
            state: state_of(&face.state),
            context: face.context,
        }
    }
}

// The core packs Display P3 channels; CSS hex is sRGB, so convert (linear P3 to linear sRGB, clamped to its gamut).
fn color(argb: u32) -> String {
    let decode = |c: u32| {
        let v = f64::from(c & 0xff) / 255.0;
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    let encode = |v: f64| {
        let v = v.clamp(0.0, 1.0);
        let e = if v <= 0.003_130_8 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        (e * 255.0).round() as u32
    };
    let (r, g, b) = (decode(argb >> 16), decode(argb >> 8), decode(argb));
    let rgb = (
        encode(1.224_940_2 * r - 0.224_940_2 * g),
        encode(-0.042_056_9 * r + 1.042_056_9 * g),
        encode(-0.019_637_6 * r - 0.078_636_1 * g + 1.098_273_7 * b),
    );
    let hex = (rgb.0 << 16) | (rgb.1 << 8) | rgb.2;
    let alpha = argb >> 24;
    if alpha == 0xff { format!("#{hex:06x}") } else { format!("#{hex:06x}{alpha:02x}") }
}

fn svg(segs: &[FaceSeg]) -> String {
    let mut d = String::new();
    for seg in segs {
        match *seg {
            FaceSeg::Move { x, y } => d.push_str(&format!("M{x} {y}")),
            FaceSeg::Line { x, y } => d.push_str(&format!("L{x} {y}")),
            FaceSeg::Quad { cx, cy, x, y } => d.push_str(&format!("Q{cx} {cy} {x} {y}")),
            FaceSeg::Close => d.push('Z'),
        }
    }
    d
}

fn paint(step: &mut FaceStep, fill: Option<u32>, stroke: Option<FaceStroke>, opacity: f64) {
    step.fill = fill.map(color);
    if let Some(s) = stroke {
        step.stroke = Some(color(s.color));
        step.stroke_width = s.width;
        step.round_cap = s.round_cap;
        step.round_join = s.round_join;
    }
    step.opacity = opacity;
}

fn step(op: FaceOp) -> FaceStep {
    match op {
        FaceOp::Push { group } => FaceStep {
            op: "push".into(),
            transform: group.transform,
            clip: group
                .clip
                .into_iter()
                .map(|c| FaceClipRect { x: c.x, y: c.y, width: c.width, height: c.height, radius: c.radius })
                .collect(),
            moves: group
                .motions
                .into_iter()
                .map(|m| FaceMove {
                    kind: kind_name(m.kind),
                    duration: m.duration,
                    delay: m.delay,
                    iterations: m.iterations,
                    reverse: m.reverse,
                    origin_x: m.origin_x,
                    origin_y: m.origin_y,
                })
                .collect(),
            ..FaceStep::default()
        },
        FaceOp::Pop => FaceStep { op: "pop".into(), ..FaceStep::default() },
        FaceOp::Rect { rect } => {
            let mut s = FaceStep {
                op: "rect".into(),
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                radius: rect.radius,
                ..FaceStep::default()
            };
            paint(&mut s, rect.fill, rect.stroke, rect.opacity);
            s
        }
        FaceOp::Path { path } => {
            let mut s = FaceStep { op: "path".into(), d: svg(&path.segs), ..FaceStep::default() };
            paint(&mut s, path.fill, path.stroke, path.opacity);
            s
        }
    }
}

fn picture(drawing: FaceDrawing) -> FacePicture {
    FacePicture { opacity: drawing.opacity, steps: drawing.ops.into_iter().map(step).collect() }
}

// Drops the samples a straight line through their neighbours already gives (within `epsilon`: points for moves,
// degrees for turns, fractions for scale and opacity), so a blink that rests for most of its cycle keeps a handful of
// keyframes instead of a thousand.
const EPSILON: [f64; 6] = [0.01, 0.01, 0.002, 0.002, 0.25, 0.002];

fn thin(values: &[f64], epsilon: f64) -> (Vec<f64>, Vec<f64>) {
    let n = values.len();
    let at = |i: usize| i as f64 / (n - 1) as f64;
    let mut keep = vec![0usize];
    let mut anchor = 0usize;
    for i in 1..n - 1 {
        let next = i + 1;
        let fits = (anchor + 1..next).all(|j| {
            let t = (at(j) - at(anchor)) / (at(next) - at(anchor));
            (values[anchor] + (values[next] - values[anchor]) * t - values[j]).abs() <= epsilon
        });
        if !fits {
            keep.push(i);
            anchor = i;
        }
    }
    keep.push(n - 1);
    (keep.iter().map(|&i| at(i)).collect(), keep.iter().map(|&i| values[i]).collect())
}

const REST: [f64; 6] = [0.0, 0.0, 1.0, 1.0, 0.0, 1.0];

fn track(kind: FaceMotionKind, samples: &[f32]) -> MotionTrack {
    let frames = samples.len() / 6;
    let channels = (0..6)
        .filter_map(|c| {
            let values: Vec<f64> = (0..frames).map(|i| f64::from(samples[i * 6 + c])).collect();
            if frames < 2 || values.iter().all(|v| (v - REST[c]).abs() <= EPSILON[c]) {
                return None;
            }
            let (offsets, values) = thin(&values, EPSILON[c]);
            Some(MotionChannel { channel: c as u32, offsets, values })
        })
        .collect();
    MotionTrack { kind: kind_name(kind), channels }
}

/// A project heading's tile, in the swatch its agents' faces take.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct ProjectTile {
    pub background: String,
    pub foreground: String,
}

/// Agents' faces: the core draws them, the Canvas replays the drawing.
#[module]
pub struct Faces;

#[module]
impl Faces {
    pub fn name_color(hue: u32, dark: bool) -> String {
        use wd_native::vm::face::{identity_color, FaceTheme, IdentityRole};
        let theme = if dark { FaceTheme::Dark } else { FaceTheme::Light };
        color(identity_color((hue % 360) as u16, theme, IdentityRole::Name))
    }

    /// A person tile's ground in `hue`: the name colour washed thin.
    pub fn wash_color(hue: u32, dark: bool) -> String {
        use wd_native::vm::face::{identity_color, FaceTheme, IdentityRole};
        let theme = if dark { FaceTheme::Dark } else { FaceTheme::Light };
        color(identity_color((hue % 360) as u16, theme, IdentityRole::FaceWash))
    }

    /// The face at `size` points in the dark or light appearance; `context` fills the backdrop to the context used.
    pub fn drawing(face: Face, size: f64, dark: bool, context: bool) -> FacePicture {
        picture(wdffi::face_drawing(face.into(), size, dark, context))
    }

    /// The tile of the project at `root` (its folder) in the dark or light appearance.
    pub fn project_tile(root: String, dark: bool) -> ProjectTile {
        let theme = if dark { wd_native::vm::face::FaceTheme::Dark } else { wd_native::vm::face::FaceTheme::Light };
        let (background, foreground) = wd_native::vm::face::project_tile(&root, theme);
        ProjectTile { background, foreground }
    }

    /// Every motion's keyframes, by kind.
    pub fn motions() -> Vec<MotionTrack> {
        wdffi::face_motion_tables().into_iter().map(|t| track(t.kind, &t.samples)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thinning_keeps_the_corners_of_a_blink() {
        let mut values = vec![1.0; 1000];
        for v in &mut values[500..520] {
            *v = 0.1;
        }
        let (offsets, kept) = thin(&values, 0.002);
        assert!(kept.len() <= 8, "{kept:?}");
        assert_eq!(offsets.first(), Some(&0.0));
        assert_eq!(offsets.last(), Some(&1.0));
        assert!(kept.contains(&0.1));
    }

    #[test]
    fn every_motion_moves_something() {
        for track in Faces::motions() {
            assert!(!track.channels.is_empty(), "{} has no channel", track.kind);
            for c in &track.channels {
                assert_eq!(c.offsets.len(), c.values.len());
                assert!(c.offsets.len() < 200, "{} channel {} kept {}", track.kind, c.channel, c.offsets.len());
            }
        }
    }

    #[test]
    fn colors_drop_an_opaque_alpha() {
        assert_eq!(color(0xffff_ffff), "#ffffff");
        assert_eq!(color(0xff00_0000), "#000000");
        assert_eq!(color(0x8080_8080), "#80808080");
        assert_eq!(color(0xffff_0000), "#ff0000");
    }
}
