use wd_native::protocol::{PresenceFrame, TypingSample};
use wd_native::vm::presence::Room;

#[test]
fn a_typing_sample_expires_at_its_deadline_and_never_wakes_again_after_it() {
    let mut room = Room::default();
    let sample = TypingSample { key: "dan".into(), length: 4, ttl_ms: 1.0 };
    room.set(Some(PresenceFrame { picture_version: None, conversation: 1, ended: false, viewers: Vec::new(), typing: vec![sample] }), 1.0);
    assert_eq!(room.wake_at(1.0), Some(1.001));
    assert_eq!(room.typing(1.0005).len(), 1);
    assert!(room.typing(1.001).is_empty());
    assert_eq!(room.wake_at(1.001), None);
}
