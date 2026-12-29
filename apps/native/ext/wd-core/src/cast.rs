// The speaker lane's cast per open session: who the transcript can name and the faces the renderers draw for a line's
// face key. `self` is the session's own agent (the worker's SessionInfo), `session:<id>` and `agent:<name>` are peers
// on the same gateway (the sessions list); `person:<authorKey>` is a message's author, drawn from their picture
// (`face_picture`) once it is here and as an initial tile until then.

use std::collections::HashMap;
use std::fmt::Write;
use std::sync::{Arc, Mutex, OnceLock};

use nsh_core::prelude::*;
use wdffi::{CastAgent, CastPeer, FaceOp, FaceSeg, FaceSpec, FaceStroke};

use crate::session::SessionView;

#[derive(Default)]
struct Faces {
    host_id: String,
    identity: Option<FaceSpec>,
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

// A person's picture for the face key `person:<authorKey>`, its bytes as the gateway sent them (PNG, JPEG, WebP or
// GIF); `None` draws the initial tile, and asks for the picture: when it lands, `generation` moves and the faces
// repaint.
#[cfg_attr(not(any(target_os = "ios", target_os = "android")), allow(dead_code))]
pub(crate) fn face_picture(handle: u32, key: &str) -> Option<Arc<Vec<u8>>> {
    let host_id = || with(|table| table.get(&handle).map(|faces| faces.host_id.clone()));
    if let Some(person) = key.strip_prefix("person-key:").filter(|person| !person.is_empty()) {
        return crate::pictures::person_picture(&host_id()?, person);
    }
    let author = key.strip_prefix("person:").filter(|author| !author.is_empty())?;
    crate::pictures::author_picture(&host_id()?, author)
}

// A person's picture on `host_id` changed: every open session there draws its faces again.
pub(crate) fn repaint_host(host_id: &str) {
    let handles = with(|table| {
        let mut handles = Vec::new();
        for (handle, faces) in table.iter_mut().filter(|(_, faces)| faces.host_id == host_id) {
            faces.generation += 1;
            handles.push(*handle);
        }
        handles
    });
    for handle in handles {
        crate::session::recast(handle, None);
    }
}

// Bumps whenever a face of the session's cast changes: a renderer keys its cache on it.
#[cfg_attr(not(any(target_os = "ios", target_os = "android")), allow(dead_code))]
pub(crate) fn generation(handle: u32) -> u64 {
    with(|table| table.get(&handle).map_or(0, |faces| faces.generation))
}

// A slot lives from open to close: later updates never bring a closed session back.
// Returns the lane's agents to open with.
pub(crate) fn register(handle: u32, host_id: &str, peers: Vec<CastPeer>) -> Vec<CastAgent> {
    let peers = ordered(peers);
    let lane = agents(&peers);
    with(|table| table.insert(handle, Faces { host_id: host_id.to_owned(), peers, ..Faces::default() }));
    lane
}

// True when the own face changed, so the renderers repaint the faces they show.
pub(crate) fn set_own(handle: u32, face: Option<FaceSpec>) -> bool {
    with(|table| {
        let Some(faces) = table.get_mut(&handle).filter(|faces| faces.own != face) else { return false };
        faces.own = face;
        faces.generation += 1;
        true
    })
}

// What a list poll changed for a session: the lane's agents (plan again) and the faces (repaint), apart.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Recast {
    pub lane: Option<Vec<CastAgent>>,
    pub faces: bool,
}

pub(crate) fn set_peers(handle: u32, peers: Vec<CastPeer>) -> Recast {
    let peers = ordered(peers);
    with(|table| {
        let Some(faces) = table.get_mut(&handle) else { return Recast::default() };
        let lane = (agents(&faces.peers) != agents(&peers)).then(|| agents(&peers));
        let drawn = |peers: &[CastPeer]| peers.iter().map(|p| (p.session_id.clone(), p.face.clone())).collect::<Vec<_>>();
        let changed = drawn(&faces.peers) != drawn(&peers);
        if changed {
            faces.generation += 1;
        }
        faces.peers = peers;
        Recast { lane, faces: changed }
    })
}

// The list's order moves with parking and waking; the lane's does not. By name, so a name shared by two sessions
// resolves the same way every time.
fn ordered(mut peers: Vec<CastPeer>) -> Vec<CastPeer> {
    peers.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.session_id.cmp(&b.session_id)));
    peers
}

pub(crate) fn forget(handle: u32) {
    with(|table| table.remove(&handle));
}

pub(crate) fn agents(peers: &[CastPeer]) -> Vec<CastAgent> {
    peers.iter().map(|p| CastAgent { session_id: p.session_id.clone(), name: p.name.clone(), hue: p.hue }).collect()
}

pub(crate) fn identity_of(host_id: &str, session_id: &str) -> Option<FaceSpec> {
    crate::sessions::list().cast_identity(host_id.to_owned(), session_id.to_owned())
}

pub(crate) fn set_identity(handle: u32, identity: Option<FaceSpec>) -> bool {
    with(|table| {
        let Some(faces) = table.get_mut(&handle).filter(|faces| faces.identity != identity) else { return false };
        faces.identity = identity;
        true
    })
}

pub(crate) fn identity(handle: u32) -> Option<FaceSpec> {
    with(|table| table.get(&handle)?.identity.clone())
}

pub(crate) fn live_face(handle: u32, mut face: FaceSpec) -> FaceSpec {
    with(|table| {
        if let Some(identity) = table.get(&handle).and_then(|faces| faces.identity.as_ref()).filter(|id| id.phase == face.phase) {
            face.animal.clone_from(&identity.animal);
            face.color.clone_from(&identity.color);
        }
    });
    face
}

pub(crate) fn peers_of(host_id: &str, session_id: &str) -> Vec<CastPeer> {
    crate::sessions::list().cast_peers(host_id.to_owned(), session_id.to_owned())
}

// After a list poll: each open session takes the peers its gateway lists now.
pub(crate) fn recast() {
    for view in global::<Vec<SessionView>>().get() {
        let recast = set_peers(view.handle, peers_of(&view.host_id, &view.session_id));
        if set_identity(view.handle, identity_of(&view.host_id, &view.session_id)) {
            crate::session::refresh_identity(view.handle);
        }
        if recast != Recast::default() {
            crate::session::recast(view.handle, recast.lane);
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
    let drawing = wdffi::face_drawing(face_spec(handle, key)?, size, dark);
    let mut out = format!("face {}\n", drawing.opacity);
    let inline = size <= 14.0;
    if inline {
        out.push_str("push 0.75 0 0 0.75 4 4\n");
    }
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
    if inline {
        out.push_str("pop\n");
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
    use wdffi::FaceState;

    fn animal() -> FaceSpec {
        FaceSpec {
            animal: "deer".into(),
            color: "mint".into(),
            kind: None,
            phase: String::new(),
            state: FaceState::Idle,
        }
    }

    fn peer(id: &str, name: &str, face: Option<FaceSpec>) -> CastPeer {
        CastPeer { session_id: id.into(), name: name.into(), hue: 200, face }
    }

    #[test]
    fn keys_resolve_to_the_own_face_and_listed_peers_and_a_change_bumps_the_generation() {
        let handle = 9001;
        register(handle, "h", vec![peer("s2", "Astra-Builder", Some(animal()))]);
        assert!(set_own(handle, Some(animal())));
        assert!(!set_own(handle, Some(animal())), "the same face repaints nothing");
        let generation = generation(handle);
        assert!(face_spec(handle, "self").is_some());
        assert!(face_spec(handle, "session:s2").is_some());
        assert!(face_spec(handle, "agent:Astra-Builder").is_some());
        assert!(face_spec(handle, "agent:Nobody").is_none());
        assert!(face_spec(handle, "person:toby").is_none());
        assert!(face_picture(handle, "person:toby").is_none(), "the tile until the picture lands");
        assert!(face_picture(handle, "person:").is_none());
        let ops = face_ops(handle, "self", 20.0, true).unwrap();
        assert!(ops.starts_with("face ") && ops.lines().any(|l| l.starts_with("path ") || l.starts_with("rect ")), "{ops}");
        let inline = face_ops(handle, "self", 14.0, true).unwrap();
        let (_, body) = ops.split_once('\n').unwrap();
        assert_eq!(inline, format!("face 1\npush 0.75 0 0 0.75 4 4\n{body}pop\n"));
        set_own(handle, None);
        assert_eq!(super::generation(handle), generation + 1);
        forget(handle);
        assert_eq!(super::generation(handle), 0);
    }

    #[test]
    fn a_poll_replaces_the_live_and_speaker_animal_without_changing_the_pose() {
        let handle = 9010;
        register(handle, "h", Vec::new());
        let working = FaceSpec { animal: "fox".into(), state: FaceState::Working, kind: Some("command".into()), ..animal() };
        set_own(handle, Some(working.clone()));
        let before = generation(handle);
        let hare = FaceSpec { animal: "hare".into(), ..animal() };
        assert!(set_identity(handle, Some(hare.clone())));
        assert!(!set_identity(handle, Some(hare)));
        let live = live_face(handle, working.clone());
        assert_eq!(live, FaceSpec { animal: "hare".into(), ..working });
        assert!(set_own(handle, Some(live.clone())));
        assert_eq!(face_spec(handle, "self"), Some(live));
        assert_eq!(generation(handle), before + 1);
        forget(handle);
    }

    #[test]
    fn a_closed_session_stays_closed_when_late_chrome_and_a_poll_arrive() {
        let handle = 9002;
        register(handle, "h", Vec::new());
        forget(handle);
        assert!(!set_own(handle, Some(animal())));
        assert_eq!(set_peers(handle, vec![peer("s2", "Astra-Builder", None)]), Recast::default());
        assert!(face_spec(handle, "self").is_none());
        assert_eq!(generation(handle), 0);
        assert!(with(|table| !table.contains_key(&handle)));
    }

    #[test]
    fn a_reorder_plans_nothing_and_a_face_only_change_repaints_without_planning() {
        let handle = 9003;
        let (a, b) = (peer("s2", "Astra", Some(animal())), peer("s3", "Mythos", None));
        register(handle, "h", vec![a.clone(), b.clone()]);
        assert_eq!(set_peers(handle, vec![b.clone(), a.clone()]), Recast::default());
        let mut asleep = animal();
        asleep.state = FaceState::Asleep;
        let recast = set_peers(handle, vec![peer("s2", "Astra", Some(asleep)), b.clone()]);
        assert_eq!(recast, Recast { lane: None, faces: true });
        let recast = set_peers(handle, vec![peer("s2", "Astra-Builder", None), b]);
        assert!(recast.lane.is_some_and(|lane| lane[0].name == "Astra-Builder"));
        forget(handle);
    }
}
