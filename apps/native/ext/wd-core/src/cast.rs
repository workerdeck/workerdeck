// The speaker lane's cast per open session: who the transcript can name and the faces the renderers draw for a line's
// face key. `self` is the session's own agent (the worker's SessionInfo), `session:<id>` and `agent:<name>` are peers
// on the same gateway (the sessions list); a person has no robot, so the renderer keeps its initial tile.

use std::collections::HashMap;
use std::fmt::Write;
use std::sync::{Mutex, OnceLock};

use nsh_core::prelude::*;
use wdffi::{CastAgent, CastPeer, FaceOp, FaceSeg, FaceSpec, FaceStroke};

use crate::session::SessionView;

#[derive(Default)]
struct Faces {
    own: Option<FaceSpec>,
    peers: Vec<CastPeer>,
    generation: u64,
}

fn table() -> &'static Mutex<HashMap<u32, Faces>> {
    static TABLE: OnceLock<Mutex<HashMap<u32, Faces>>> = OnceLock::new();
    TABLE.get_or_init(Mutex::default)
}

fn with<T>(f: impl FnOnce(&mut HashMap<u32, Faces>) -> T) -> T {
    f(&mut table().lock().unwrap_or_else(|p| p.into_inner()))
}

pub(crate) fn face_spec(handle: u32, key: &str) -> Option<FaceSpec> {
    with(|table| {
        let faces = table.get(&handle)?;
        if key == "self" {
            return faces.own.clone();
        }
        let peer = match (key.strip_prefix("session:"), key.strip_prefix("agent:")) {
            (Some(id), _) => faces.peers.iter().find(|p| p.session_id == id),
            (_, Some(name)) => faces.peers.iter().find(|p| p.name == name),
            _ => None,
        };
        peer?.face.clone()
    })
}

// Bumps whenever a face of the session's cast changes: a renderer keys its cache on it.
#[cfg_attr(not(any(target_os = "ios", target_os = "android")), allow(dead_code))]
pub(crate) fn generation(handle: u32) -> u64 {
    with(|table| table.get(&handle).map_or(0, |faces| faces.generation))
}

pub(crate) fn set_own(handle: u32, face: Option<FaceSpec>) {
    with(|table| {
        let faces = table.entry(handle).or_default();
        if faces.own != face {
            faces.own = face;
            faces.generation += 1;
        }
    });
}

// True when the peers changed, so the lane is planned again with them.
pub(crate) fn set_peers(handle: u32, peers: Vec<CastPeer>) -> bool {
    with(|table| {
        let faces = table.entry(handle).or_default();
        if faces.peers == peers {
            return false;
        }
        faces.peers = peers;
        faces.generation += 1;
        true
    })
}

pub(crate) fn forget(handle: u32) {
    with(|table| table.remove(&handle));
}

pub(crate) fn agents(peers: &[CastPeer]) -> Vec<CastAgent> {
    peers.iter().map(|p| CastAgent { session_id: p.session_id.clone(), name: p.name.clone(), hue: p.hue }).collect()
}

pub(crate) fn peers_of(host_id: &str, session_id: &str) -> Vec<CastPeer> {
    crate::sessions::list().cast_peers(host_id.to_owned(), session_id.to_owned())
}

// After a list poll: each open session takes the peers its gateway lists now.
pub(crate) fn recast() {
    for view in global::<Vec<SessionView>>().get() {
        let peers = peers_of(&view.host_id, &view.session_id);
        if set_peers(view.handle, peers.clone()) {
            crate::session::set_lane(view.handle, agents(&peers));
        }
    }
}

// A face as flat drawing ops, one per line, for the native renderers. Geometry is in the face's 32-unit box, colours
// are ARGB hex in Display P3, motions are dropped (a still pose):
//   face <opacity>
//   push <a> <b> <c> <d> <e> <f>[ clip <x> <y> <w> <h> <r>]*
//   pop
//   rect <x> <y> <w> <h> <r> <paint>
//   path <paint> <d: M L Q Z, absolute>
// where <paint> is `<fill|-> <stroke|-> <stroke width> <round cap 0|1> <round join 0|1> <opacity>`.
#[cfg_attr(not(any(target_os = "ios", target_os = "android")), allow(dead_code))]
pub(crate) fn face_ops(handle: u32, key: &str, size: f64, dark: bool) -> Option<String> {
    let drawing = wdffi::face_drawing(face_spec(handle, key)?, size, dark, false);
    let mut out = format!("face {}\n", drawing.opacity);
    for op in drawing.ops {
        match op {
            FaceOp::Push { group } => {
                let t = if group.transform.len() == 6 { group.transform } else { vec![1.0, 0.0, 0.0, 1.0, 0.0, 0.0] };
                let _ = write!(out, "push {} {} {} {} {} {}", t[0], t[1], t[2], t[3], t[4], t[5]);
                for c in group.clip {
                    let _ = write!(out, " clip {} {} {} {} {}", c.x, c.y, c.width, c.height, c.radius);
                }
                out.push('\n');
            }
            FaceOp::Pop => out.push_str("pop\n"),
            FaceOp::Rect { rect: r } => {
                let _ = writeln!(out, "rect {} {} {} {} {} {}", r.x, r.y, r.width, r.height, r.radius, paint(r.fill, r.stroke, r.opacity));
            }
            FaceOp::Path { path } => {
                let _ = writeln!(out, "path {} {}", paint(path.fill, path.stroke, path.opacity), svg(&path.segs));
            }
        }
    }
    Some(out)
}

fn paint(fill: Option<u32>, stroke: Option<FaceStroke>, opacity: f64) -> String {
    let hex = |c: Option<u32>| c.map_or_else(|| "-".to_owned(), |c| format!("{c:08x}"));
    let (width, cap, join) = stroke.map_or((0.0, false, false), |s| (s.width, s.round_cap, s.round_join));
    format!("{} {} {} {} {} {}", hex(fill), hex(stroke.map(|s| s.color)), width, u8::from(cap), u8::from(join), opacity)
}

fn svg(segs: &[FaceSeg]) -> String {
    let mut d = String::new();
    for seg in segs {
        let _ = match *seg {
            FaceSeg::Move { x, y } => write!(d, "M{x} {y}"),
            FaceSeg::Line { x, y } => write!(d, "L{x} {y}"),
            FaceSeg::Quad { cx, cy, x, y } => write!(d, "Q{cx} {cy} {x} {y}"),
            FaceSeg::Close => write!(d, "Z"),
        };
    }
    d
}

#[cfg(test)]
mod tests {
    use super::*;
    use wdffi::{FaceSlot, FaceState};

    fn robot() -> FaceSpec {
        let slot = |kind: &str| FaceSlot { kind: kind.into(), color: None };
        FaceSpec {
            backdrop: None,
            tile: slot("soft"),
            antenna: slot("none"),
            visor: slot("none"),
            eyes: slot("bar"),
            mouth: slot("none"),
            project: "workerdeck".into(),
            phase: String::new(),
            state: FaceState::Idle,
            context: None,
        }
    }

    #[test]
    fn keys_resolve_to_the_own_face_and_listed_peers_and_a_change_bumps_the_generation() {
        let handle = 9001;
        set_own(handle, Some(robot()));
        let peer = CastPeer { session_id: "s2".into(), name: "Astra-Builder".into(), hue: 200, face: Some(robot()) };
        assert!(set_peers(handle, vec![peer.clone()]));
        assert!(!set_peers(handle, vec![peer]), "the same peers plan nothing again");
        let generation = generation(handle);
        assert!(face_spec(handle, "self").is_some());
        assert!(face_spec(handle, "session:s2").is_some());
        assert!(face_spec(handle, "agent:Astra-Builder").is_some());
        assert!(face_spec(handle, "agent:Nobody").is_none());
        assert!(face_spec(handle, "person:toby").is_none());
        let ops = face_ops(handle, "self", 20.0, true).unwrap();
        assert!(ops.starts_with("face ") && ops.lines().any(|l| l.starts_with("path ") || l.starts_with("rect ")), "{ops}");
        set_own(handle, None);
        assert_eq!(super::generation(handle), generation + 1);
        forget(handle);
        assert_eq!(super::generation(handle), 0);
    }
}
