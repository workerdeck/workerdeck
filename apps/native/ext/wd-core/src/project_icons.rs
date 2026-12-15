use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine;
use futures_channel::oneshot;
use nsh_core::prelude::*;
use wd_native::rest::calls::project_icon;

use crate::gateways::Record;

const CACHED: usize = 32;
const BACKOFF: Duration = Duration::from_secs(30);
pub(crate) const PROJECT_ICON_MAX: usize = 512 * 1024;

enum Begin {
    Ready(Option<String>),
    Wait(oneshot::Receiver<()>),
    Fetch,
}

#[derive(Default)]
struct Loads {
    cache: VecDeque<(String, Option<String>)>,
    loading: HashMap<String, Vec<oneshot::Sender<()>>>,
    failed: HashMap<String, Instant>,
}

impl Loads {
    fn get(&mut self, id: &str) -> Option<Option<String>> {
        let at = self.cache.iter().position(|(key, _)| key == id)?;
        let entry = self.cache.remove(at)?;
        let uri = entry.1.clone();
        self.cache.push_back(entry);
        Some(uri)
    }

    fn begin(&mut self, id: &str, now: Instant) -> Begin {
        if let Some(uri) = self.get(id) {
            return Begin::Ready(uri);
        }
        if self.failed.get(id).is_some_and(|until| *until > now) {
            return Begin::Ready(None);
        }
        if let Some(waiters) = self.loading.get_mut(id) {
            let (tx, rx) = oneshot::channel();
            waiters.push(tx);
            return Begin::Wait(rx);
        }
        self.failed.remove(id);
        self.loading.insert(id.to_owned(), Vec::new());
        Begin::Fetch
    }

    // `Ok` is an answer to keep (an icon or none), `Err` a failure to try again after the backoff.
    fn finish(&mut self, id: &str, outcome: Result<Option<String>, ()>, now: Instant) {
        match outcome {
            Ok(uri) => {
                self.cache.retain(|(key, _)| key != id);
                self.cache.push_back((id.to_owned(), uri));
                while self.cache.len() > CACHED {
                    self.cache.pop_front();
                }
            }
            Err(()) => {
                self.failed.insert(id.to_owned(), now + BACKOFF);
            }
        }
        for waiter in self.loading.remove(id).unwrap_or_default() {
            let _ = waiter.send(());
        }
    }
}

static LOADS: OnceLock<Mutex<Loads>> = OnceLock::new();

fn with<T>(f: impl FnOnce(&mut Loads) -> T) -> T {
    f(&mut LOADS.get_or_init(Mutex::default).lock().unwrap_or_else(|p| p.into_inner()))
}

pub(crate) fn icon_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        return Some("image/png");
    }
    let text = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let start = text.iter().position(|b| !b.is_ascii_whitespace()).map_or(&[][..], |at| &text[at..]);
    (start.starts_with(b"<svg") || start.starts_with(b"<?xml")).then_some("image/svg+xml")
}

pub(crate) fn data_uri(bytes: &[u8]) -> Option<String> {
    if bytes.len() > PROJECT_ICON_MAX {
        return None;
    }
    let mime = icon_type(bytes)?;
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

fn gateway(host_id: &str) -> Option<Record> {
    crate::gateways::load();
    crate::gateways::records().into_iter().find(|r| r.id == host_id)
}

async fn fetch_icon(host_id: &str, session_id: &str) -> Result<Option<String>, ()> {
    let record = gateway(host_id).ok_or(())?;
    let mut ask = HttpRequest::new("GET", format!("{}{}", record.api(), project_icon(session_id).path));
    if !record.auth_key.is_empty() {
        ask = ask.header("authorization", format!("Bearer {}", record.auth_key));
    }
    match fetch(ask).await {
        Ok(response) if response.ok() => Ok(data_uri(&response.body)),
        Ok(response) if response.status() == 404 => Ok(None),
        _ => Err(()),
    }
}

// The leading load's task can be cancelled with its owner: its slot then goes, and the loads waiting on it start over.
struct Leading {
    id: Option<String>,
}

impl Drop for Leading {
    fn drop(&mut self) {
        if let Some(id) = self.id.take() {
            with(|s| s.loading.remove(&id));
        }
    }
}

async fn load(host_id: &str, session_id: &str, hash: &str) -> Option<String> {
    let id = format!("{host_id}\u{0}{hash}");
    loop {
        match with(|s| s.begin(&id, Instant::now())) {
            Begin::Ready(uri) => return uri,
            Begin::Wait(done) => {
                if done.await.is_ok() {
                    return with(|s| s.get(&id).flatten());
                }
            }
            Begin::Fetch => {
                let mut leading = Leading { id: Some(id.clone()) };
                let outcome = fetch_icon(host_id, session_id).await;
                leading.id = None;
                return with(|s| {
                    s.finish(&id, outcome, Instant::now());
                    s.get(&id).flatten()
                });
            }
        }
    }
}

/// Projects' pictures, by the hash the list named.
#[module]
pub struct ProjectIcons;

#[module]
impl ProjectIcons {
    /// The picture of the project with icon `hash` on gateway `host_id`, read through its session `session_id`, as a
    /// `data:` URI; `null` when it is gone, too large or not a PNG or SVG, and the heading keeps its letter.
    pub async fn src(host_id: String, session_id: String, hash: String) -> Option<String> {
        load(&host_id, &session_id, &hash).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: [u8; 9] = [137, 80, 78, 71, 13, 10, 26, 10, 0];

    #[test]
    fn a_png_or_an_svg_within_the_limit_becomes_a_data_uri() {
        assert_eq!(data_uri(&PNG).as_deref(), Some("data:image/png;base64,iVBORw0KGgoA"));
        assert_eq!(icon_type(b"<svg xmlns='http://www.w3.org/2000/svg'/>"), Some("image/svg+xml"));
        assert_eq!(icon_type(b"\xEF\xBB\xBF\n  <?xml version='1.0'?><svg/>"), Some("image/svg+xml"));
        assert_eq!(icon_type(&[255, 216, 255, 1]), None, "a JPEG is no project icon");
        assert_eq!(icon_type(b"<html></html>"), None);
        assert_eq!(icon_type(b""), None);
        let mut big = PNG.to_vec();
        big.resize(PROJECT_ICON_MAX + 1, 0);
        assert_eq!(data_uri(&big), None);
    }

    #[test]
    fn a_load_in_flight_is_shared_and_its_waiters_wake_with_it() {
        let now = Instant::now();
        let mut loads = Loads::default();
        assert!(matches!(loads.begin("a", now), Begin::Fetch));
        let Begin::Wait(mut waiter) = loads.begin("a", now) else { panic!("a second load waits") };
        loads.finish("a", Ok(Some("data:x".into())), now);
        assert_eq!(waiter.try_recv(), Ok(Some(())));
        assert!(matches!(loads.begin("a", now), Begin::Ready(Some(uri)) if uri == "data:x"));
    }

    #[test]
    fn a_failure_backs_off_and_a_missing_icon_is_remembered() {
        let now = Instant::now();
        let mut loads = Loads::default();
        assert!(matches!(loads.begin("a", now), Begin::Fetch));
        loads.finish("a", Err(()), now);
        assert!(matches!(loads.begin("a", now + Duration::from_secs(1)), Begin::Ready(None)));
        assert!(matches!(loads.begin("a", now + BACKOFF + Duration::from_secs(1)), Begin::Fetch));
        loads.finish("a", Ok(None), now);
        assert!(matches!(loads.begin("a", now + BACKOFF * 9), Begin::Ready(None)));
    }

    #[test]
    fn the_cache_keeps_the_most_recent_and_drops_the_oldest() {
        let now = Instant::now();
        let mut loads = Loads::default();
        for n in 0..=CACHED {
            let id = format!("t{n}");
            let _ = loads.begin(&id, now);
            loads.finish(&id, Ok(Some(id.clone())), now);
        }
        assert!(loads.get("t0").is_none());
        assert_eq!(loads.get("t1"), Some(Some("t1".to_owned())));
        let _ = loads.begin("new", now);
        loads.finish("new", Ok(None), now);
        assert!(loads.get("t1").is_some());
        assert!(loads.get("t2").is_none());
    }

    #[test]
    fn a_cancelled_leading_load_wakes_its_waiters_to_start_over() {
        let now = Instant::now();
        let id = "cancelled-lead";
        assert!(matches!(with(|s| s.begin(id, now)), Begin::Fetch));
        let Begin::Wait(mut waiter) = with(|s| s.begin(id, now)) else { panic!("a second load waits") };
        drop(Leading { id: Some(id.to_owned()) });
        assert!(waiter.try_recv().is_err(), "the waiter hears the lead is gone");
        assert!(matches!(with(|s| s.begin(id, now)), Begin::Fetch), "the next load leads");
        drop(Leading { id: Some(id.to_owned()) });
    }
}
