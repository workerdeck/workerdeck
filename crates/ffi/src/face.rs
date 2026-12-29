use wd_native::vm::face::{self as vm, FaceTheme, MOTION_KINDS, MotionKind};
use wd_native::vm::session_list::SessionRow;

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum FaceState {
    Idle,
    Asleep,
    Starting,
    Working,
    Attention,
    Failed,
    Closed,
}

impl From<vm::FaceState> for FaceState {
    fn from(state: vm::FaceState) -> Self {
        match state {
            vm::FaceState::Idle => FaceState::Idle,
            vm::FaceState::Asleep => FaceState::Asleep,
            vm::FaceState::Starting => FaceState::Starting,
            vm::FaceState::Working => FaceState::Working,
            vm::FaceState::Attention => FaceState::Attention,
            vm::FaceState::Failed => FaceState::Failed,
            vm::FaceState::Closed => FaceState::Closed,
        }
    }
}

impl From<FaceState> for vm::FaceState {
    fn from(state: FaceState) -> Self {
        match state {
            FaceState::Idle => vm::FaceState::Idle,
            FaceState::Asleep => vm::FaceState::Asleep,
            FaceState::Starting => vm::FaceState::Starting,
            FaceState::Working => vm::FaceState::Working,
            FaceState::Attention => vm::FaceState::Attention,
            FaceState::Failed => vm::FaceState::Failed,
            FaceState::Closed => vm::FaceState::Closed,
        }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FaceSpec {
    pub animal: String,
    pub color: String,
    pub kind: Option<String>,
    pub phase: String,
    pub state: FaceState,
}

pub fn face_spec(row: &SessionRow) -> Option<FaceSpec> {
    session_face(&row.info, vm::face_state_of(row, None).into(), row.info.activity.as_ref().and_then(|a| a.kind.as_ref()))
}

pub(crate) fn session_face(
    info: &wd_native::rest::SessionInfo,
    state: FaceState,
    activity: Option<&wd_native::rest::ActivityKind>,
) -> Option<FaceSpec> {
    use wd_native::rest::ActivityKind;
    let agent = info.agent.as_ref()?;
    let face = vm::resolve_agent_face(agent.face.as_ref(), &agent.id);
    let kind = activity.map(|k| {
        match k {
            ActivityKind::Reading => "reading",
            ActivityKind::Writing => "writing",
            ActivityKind::Command => "command",
            ActivityKind::Thinking => "thinking",
            ActivityKind::Working => "working",
        }
        .to_owned()
    });
    Some(FaceSpec {
        animal: face.animal,
        color: face.color.unwrap_or_else(|| vm::face_project_of(info).into()),
        kind,
        phase: agent.id.clone(),
        state,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum FaceMotionKind {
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
impl From<MotionKind> for FaceMotionKind {
    fn from(kind: MotionKind) -> Self {
        match kind {
            MotionKind::Blink => Self::Blink,
            MotionKind::Flick => Self::Flick,
            MotionKind::Pulse => Self::Pulse,
            MotionKind::Cursor => Self::Cursor,
            MotionKind::Look => Self::Look,
            MotionKind::Write => Self::Write,
            MotionKind::Call => Self::Call,
            MotionKind::Rest => Self::Rest,
            MotionKind::Soft => Self::Soft,
            MotionKind::Open => Self::Open,
            MotionKind::Rise => Self::Rise,
            MotionKind::Perk => Self::Perk,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct FaceMotion {
    pub kind: FaceMotionKind,
    pub duration: f64,
    pub delay: f64,
    pub iterations: u32,
    pub reverse: bool,
    pub origin_x: f64,
    pub origin_y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct FaceClip {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct FaceStroke {
    pub color: u32,
    pub width: f64,
    pub round_cap: bool,
    pub round_join: bool,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FaceGroup {
    pub transform: Vec<f64>,
    pub clip: Vec<FaceClip>,
    pub motions: Vec<FaceMotion>,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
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

#[derive(Debug, Clone, Copy, PartialEq, uniffi::Enum)]
pub enum FaceSeg {
    Move { x: f64, y: f64 },
    Line { x: f64, y: f64 },
    Quad { cx: f64, cy: f64, x: f64, y: f64 },
    Close,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FacePath {
    pub segs: Vec<FaceSeg>,
    pub fill: Option<u32>,
    pub stroke: Option<FaceStroke>,
    pub opacity: f64,
}

#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum FaceOp {
    Push { group: FaceGroup },
    Pop,
    Rect { rect: FaceRect },
    Path { path: FacePath },
}

// Colours are ARGB in Display P3. Geometry is in the face's 32-unit view box; scale by size / 32.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FaceDrawing {
    pub opacity: f64,
    pub ops: Vec<FaceOp>,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FaceMotionTable {
    pub kind: FaceMotionKind,
    // Six floats per sample, `[tx, ty, sx, sy, rotate degrees, opacity]`, evenly spaced over one cycle, both ends included.
    pub samples: Vec<f32>,
}

fn stroke(s: vm::FaceStroke) -> FaceStroke {
    FaceStroke { color: s.color, width: s.width, round_cap: s.round_cap, round_join: s.round_join }
}

fn op(op: vm::FaceOp) -> FaceOp {
    match op {
        vm::FaceOp::Push(g) => FaceOp::Push {
            group: FaceGroup {
                transform: g.transform.to_vec(),
                clip: g.clip.into_iter().map(|c| FaceClip { x: c.x, y: c.y, width: c.width, height: c.height, radius: c.radius }).collect(),
                motions: g
                    .motions
                    .into_iter()
                    .map(|m| FaceMotion {
                        kind: m.kind.into(),
                        duration: m.duration,
                        delay: m.delay,
                        iterations: m.iterations,
                        reverse: m.reverse,
                        origin_x: m.origin_x,
                        origin_y: m.origin_y,
                    })
                    .collect(),
            },
        },
        vm::FaceOp::Pop => FaceOp::Pop,
        vm::FaceOp::Rect(r) => FaceOp::Rect {
            rect: FaceRect {
                x: r.x,
                y: r.y,
                width: r.width,
                height: r.height,
                radius: r.radius,
                fill: r.fill,
                stroke: r.stroke.map(stroke),
                opacity: r.opacity,
            },
        },
        vm::FaceOp::Path(p) => FaceOp::Path {
            path: FacePath {
                segs: p
                    .segs
                    .into_iter()
                    .map(|s| match s {
                        vm::Seg::M(x, y) => FaceSeg::Move { x, y },
                        vm::Seg::L(x, y) => FaceSeg::Line { x, y },
                        vm::Seg::Q(cx, cy, x, y) => FaceSeg::Quad { cx, cy, x, y },
                        vm::Seg::Z => FaceSeg::Close,
                    })
                    .collect(),
                fill: p.fill,
                stroke: p.stroke.map(stroke),
                opacity: p.opacity,
            },
        },
    }
}

#[uniffi::export]
pub fn face_drawing(spec: FaceSpec, size: f64, dark: bool) -> FaceDrawing {
    let drawing = vm::face_drawing(
        &spec.animal,
        &spec.color,
        spec.state.into(),
        spec.kind.as_deref(),
        &spec.phase,
        size,
        if dark { FaceTheme::Dark } else { FaceTheme::Light },
    );
    FaceDrawing { opacity: drawing.opacity, ops: drawing.ops.into_iter().map(op).collect() }
}

#[uniffi::export]
pub fn face_motion_tables() -> Vec<FaceMotionTable> {
    MOTION_KINDS
        .iter()
        .map(|&kind| FaceMotionTable {
            kind: kind.into(),
            samples: vm::motion_samples(kind).into_iter().flat_map(|s| s.map(|v| v as f32)).collect(),
        })
        .collect()
}
