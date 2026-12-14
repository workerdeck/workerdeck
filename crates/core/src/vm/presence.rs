use crate::protocol::{PresenceFrame, TypingSample};
use crate::rest::{Person, SessionInfo};
use serde::Serialize;

pub const PRESENCE_RENEW_SECONDS: f64 = 15.0;
pub const TYPING_INTERVAL_SECONDS: f64 = 3.0;
pub const TYPING_LENGTH_MAX: usize = 4096;
pub const LIVE_BAR_FACES: usize = 4;
pub const CARD_FACES: usize = 2;

const BAR_MIN_CH: u32 = 3;
const BAR_MAX_CH: u32 = 24;
const CHARS_PER_CH: u32 = 12;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LiveBarViewers {
    pub faces: Vec<Person>,
    pub more: usize,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Typist {
    pub person: Person,
    pub length: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CardViewers {
    pub faces: Vec<Person>,
    pub more: usize,
}

pub fn has_company(viewers: &[Person], self_key: Option<&str>) -> bool {
    viewers.iter().any(|person| Some(person.key.as_str()) != self_key)
}

pub fn live_bar_viewers(viewers: &[Person], max: usize) -> LiveBarViewers {
    LiveBarViewers { faces: viewers.iter().take(max).cloned().collect(), more: viewers.len().saturating_sub(max), count: viewers.len() }
}

pub fn typists(viewers: &[Person], typing: &[TypingSample], self_key: Option<&str>) -> Vec<Typist> {
    typing
        .iter()
        .filter(|sample| Some(sample.key.as_str()) != self_key && sample.length > 0)
        .filter_map(|sample| {
            let person = viewers.iter().find(|viewer| viewer.key == sample.key)?;
            Some(Typist { person: person.clone(), length: sample.length })
        })
        .collect()
}

pub const PERSON_PICTURE_MAX: usize = 512 * 1024;

pub fn person_picture_type(bytes: &[u8]) -> Option<&'static str> {
    let header = bytes.get(..12);
    if bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        Some("image/png")
    } else if bytes.starts_with(&[255, 216, 255]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if header.is_some_and(|h| h.starts_with(b"RIFF") && h.ends_with(b"WEBP")) {
        Some("image/webp")
    } else {
        None
    }
}

pub fn person_initial(name: &str) -> String {
    name.trim().chars().next().map_or_else(|| "?".to_owned(), |c| c.to_uppercase().collect())
}

pub fn viewers_label(viewers: &[Person]) -> String {
    let names: Vec<&str> = viewers.iter().map(|person| person.name.as_str()).collect();
    format!("{} here: {}", viewers.len(), names.join(", "))
}

pub fn typing_bar_ch(length: u32) -> u32 {
    BAR_MAX_CH.min(BAR_MIN_CH + length / CHARS_PER_CH)
}

pub fn card_viewers(info: &SessionInfo, max: usize) -> CardViewers {
    let others: Vec<&Person> =
        info.viewers.iter().flatten().filter(|person| Some(person.key.as_str()) != info.viewer_self_key.as_deref()).collect();
    CardViewers { faces: others.iter().take(max).map(|person| (*person).clone()).collect(), more: others.len().saturating_sub(max) }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LiveBarTypist {
    pub person: Person,
    pub length: u32,
    pub bar_ch: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveBarPresence {
    pub faces: Vec<Person>,
    pub typing_keys: Vec<String>,
    pub more: usize,
    pub count: usize,
    pub label: String,
    pub typists: Vec<LiveBarTypist>,
}

// The live bar's right side; None while nobody but this client is here.
pub fn live_bar_presence(viewers: &[Person], typing: &[TypingSample], self_key: Option<&str>) -> Option<LiveBarPresence> {
    if !has_company(viewers, self_key) {
        return None;
    }
    let shown = live_bar_viewers(viewers, LIVE_BAR_FACES);
    let writing = typists(viewers, typing, self_key);
    Some(LiveBarPresence {
        typing_keys: writing.iter().map(|typist| typist.person.key.clone()).collect(),
        faces: shown.faces,
        more: shown.more,
        count: shown.count,
        label: viewers_label(viewers),
        typists: writing
            .into_iter()
            .map(|Typist { person, length }| LiveBarTypist { person, length, bar_ch: typing_bar_ch(length) })
            .collect(),
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftSeen {
    pub text: String,
    pub shell_mode: bool,
    pub reported: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DraftReport {
    pub seen: DraftSeen,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub length: Option<u32>,
}

pub fn draft_length(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

pub fn draft_report(seen: &DraftSeen, text: &str, shell_mode: bool) -> DraftReport {
    if seen.text == text && seen.shell_mode == shell_mode {
        return DraftReport { seen: seen.clone(), length: None };
    }
    if seen.shell_mode && !shell_mode {
        return DraftReport { seen: DraftSeen { text: text.to_owned(), shell_mode, reported: seen.reported }, length: None };
    }
    let length = if shell_mode { 0 } else { draft_length(text) };
    let next = DraftSeen { text: text.to_owned(), shell_mode, reported: length as i64 };
    if length == 0 && seen.reported == 0 {
        DraftReport { seen: next, length: None }
    } else {
        DraftReport { seen: next, length: Some(length) }
    }
}

// The composer's draft as length reports: the first sight only seeds, and a dispose clears a reported draft.
#[derive(Debug, Clone, Default)]
pub struct DraftTracker {
    seen: Option<DraftSeen>,
}

impl DraftTracker {
    pub fn update(&mut self, text: &str, shell_mode: bool, reporting: bool) -> Option<u32> {
        if !reporting {
            self.seen = None;
            return None;
        }
        let Some(seen) = &self.seen else {
            self.seen = Some(DraftSeen { text: text.to_owned(), shell_mode, reported: -1 });
            return None;
        };
        let next = draft_report(seen, text, shell_mode);
        self.seen = Some(next.seen);
        next.length
    }

    pub fn dispose(&mut self) -> Option<u32> {
        let reported = self.seen.take().is_some_and(|seen| seen.reported > 0);
        reported.then_some(0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hint {
    Viewing(bool),
    Typing(u32),
}

// What this client tells the room: focus with a lease renewed while focused, and the draft length at most once per
// interval with a trailing report of the latest. `live` is an attached socket that has a presence key.
#[derive(Debug, Clone, Default)]
pub struct Publisher {
    live: bool,
    focused: bool,
    renew_at: Option<f64>,
    next: f64,
    trailing: Option<(f64, u32)>,
}

impl Publisher {
    fn publishing(&self) -> bool {
        self.live && self.focused
    }

    pub fn update(&mut self, live: bool, focused: bool, now: f64) -> Vec<Hint> {
        if (live, focused) == (self.live, self.focused) {
            return Vec::new();
        }
        let mut hints = Vec::new();
        self.renew_at = None;
        self.trailing = None;
        self.next = 0.0;
        self.live = live;
        self.focused = focused;
        if live {
            hints.push(Hint::Viewing(focused));
            if focused {
                self.renew_at = Some(now + PRESENCE_RENEW_SECONDS);
            }
        }
        hints
    }

    pub fn draft(&mut self, length: u32, now: f64) -> Vec<Hint> {
        if !self.publishing() {
            return Vec::new();
        }
        self.trailing = None;
        if length == 0 {
            return vec![Hint::Typing(0)];
        }
        let length = length.min(TYPING_LENGTH_MAX as u32);
        if self.next > now {
            self.trailing = Some((self.next, length));
            return Vec::new();
        }
        self.next = now + TYPING_INTERVAL_SECONDS;
        vec![Hint::Typing(length)]
    }

    pub fn prompt_sent(&mut self) -> Vec<Hint> {
        if !self.publishing() {
            return Vec::new();
        }
        self.trailing = None;
        vec![Hint::Typing(0)]
    }

    pub fn tick(&mut self, now: f64) -> Vec<Hint> {
        let mut hints = Vec::new();
        if let Some(at) = self.renew_at
            && now >= at
        {
            hints.push(Hint::Viewing(true));
            self.renew_at = Some(now + PRESENCE_RENEW_SECONDS);
        }
        if let Some((at, length)) = self.trailing
            && now >= at
        {
            self.trailing = None;
            self.next = now + TYPING_INTERVAL_SECONDS;
            hints.push(Hint::Typing(length));
        }
        hints
    }

    pub fn wake_at(&self) -> Option<f64> {
        [self.renew_at, self.trailing.map(|(at, _)| at)].into_iter().flatten().reduce(f64::min)
    }
}

// The last frame from the room, with each typing sample's time to live counted from when it arrived.
#[derive(Debug, Clone, Default)]
pub struct Room {
    frame: Option<(PresenceFrame, f64)>,
}

impl Room {
    pub fn set(&mut self, frame: Option<PresenceFrame>, now: f64) {
        self.frame = frame.map(|frame| (frame, now));
    }

    pub fn viewers(&self) -> &[Person] {
        self.frame.as_ref().map_or(&[], |(frame, _)| frame.viewers.as_slice())
    }

    pub fn picture_version(&self) -> Option<i64> {
        self.frame.as_ref().and_then(|(frame, _)| frame.picture_version)
    }

    pub fn typing(&self, now: f64) -> Vec<TypingSample> {
        let Some((frame, received)) = &self.frame else { return Vec::new() };
        frame
            .typing
            .iter()
            .filter_map(|sample| {
                let until = received + sample.ttl_ms / 1000.0;
                (now < until).then(|| TypingSample { ttl_ms: (until - now) * 1000.0, ..sample.clone() })
            })
            .collect()
    }

    pub fn wake_at(&self, now: f64) -> Option<f64> {
        let (frame, received) = self.frame.as_ref()?;
        frame.typing.iter().map(|sample| received + sample.ttl_ms / 1000.0).filter(|until| now < *until).reduce(f64::min)
    }
}
