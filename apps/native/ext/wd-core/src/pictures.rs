// People's pictures per gateway: a message author's picture reference from the batched `POST /people/pictures`
// (dropped when the room's `pictureVersion` moves), and the picture bytes by revision in a small cache the live bar's
// faces (data URIs) and the transcript's gutter (bitmaps) share. A load in flight is shared; a failed one waits
// `BACKOFF` before the next try, and a 404 or a body that is no image is remembered as none.

use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use base64::Engine;
use futures_channel::mpsc::{UnboundedSender, unbounded};
use futures_channel::oneshot;
use futures_util::StreamExt;
use nsh_core::prelude::*;
use serde_json::{Value, json};
use wd_native::rest::encode_component;
use wd_native::vm::presence::{PERSON_PICTURE_MAX, person_picture_type};

use crate::gateways::Record;

const CACHED: usize = 32;
const LOOKUP_MAX: usize = 128;
const BACKOFF: Duration = Duration::from_secs(30);

type Bytes = Arc<Vec<u8>>;

#[derive(Debug, Clone, PartialEq)]
struct PictureRef {
    key: String,
    picture: String,
}

struct Entry {
    bytes: Option<Bytes>,
    uri: Option<String>,
}

enum Begin {
    Ready(Option<Bytes>),
    Wait(oneshot::Receiver<()>),
    Fetch,
}

#[derive(Default)]
struct Loads {
    cache: VecDeque<(String, Entry)>,
    loading: HashMap<String, Vec<oneshot::Sender<()>>>,
    failed: HashMap<String, Instant>,
    // Loads a transcript waits on (one task each): it joins a GET in flight and takes over if that one is cancelled.
    landing: HashSet<String>,
}

impl Loads {
    fn get(&mut self, id: &str) -> Option<&mut Entry> {
        let at = self.cache.iter().position(|(key, _)| key == id)?;
        let entry = self.cache.remove(at)?;
        self.cache.push_back(entry);
        self.cache.back_mut().map(|(_, entry)| entry)
    }

    fn backing_off(&self, id: &str, now: Instant) -> bool {
        self.failed.get(id).is_some_and(|until| *until > now)
    }

    fn begin(&mut self, id: &str, now: Instant) -> Begin {
        if let Some(entry) = self.get(id) {
            return Begin::Ready(entry.bytes.clone());
        }
        if self.backing_off(id, now) {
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

    // `Ok` is an answer to keep (a picture or none), `Err` a failure to try again after the backoff.
    fn finish(&mut self, id: &str, outcome: Result<Option<Vec<u8>>, ()>, now: Instant) {
        match outcome {
            Ok(bytes) => {
                self.cache.retain(|(key, _)| key != id);
                self.cache.push_back((id.to_owned(), Entry { bytes: bytes.map(Arc::new), uri: None }));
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

enum Lookup {
    Known(Option<PictureRef>),
    Asked { flush: bool },
    Waiting,
}

#[derive(Default)]
struct Host {
    version: Option<i64>,
    epoch: u64,
    refs: HashMap<String, Option<PictureRef>>,
    asked: BTreeSet<String>,
    in_flight: HashSet<String>,
    retry_at: HashMap<String, Instant>,
    flushing: bool,
}

impl Host {
    fn lookup(&mut self, author: &str, now: Instant) -> Lookup {
        if let Some(known) = self.refs.get(author) {
            return Lookup::Known(known.clone());
        }
        if self.in_flight.contains(author) || self.retry_at.get(author).is_some_and(|at| *at > now) {
            return Lookup::Waiting;
        }
        if self.asked.contains(author) {
            return if std::mem::replace(&mut self.flushing, true) { Lookup::Waiting } else { Lookup::Asked { flush: true } };
        }
        self.retry_at.remove(author);
        self.asked.insert(author.to_owned());
        Lookup::Asked { flush: !std::mem::replace(&mut self.flushing, true) }
    }

    // The next batch to ask for, with the epoch its answer must still match; none ends the flush.
    fn batch(&mut self) -> Option<(u64, Vec<String>)> {
        if self.asked.is_empty() {
            self.flushing = false;
            return None;
        }
        let all: Vec<String> = std::mem::take(&mut self.asked).into_iter().collect();
        let (batch, rest) = all.split_at(all.len().min(LOOKUP_MAX));
        self.asked = rest.iter().cloned().collect();
        self.in_flight.extend(batch.iter().cloned());
        Some((self.epoch, batch.to_vec()))
    }

    // Stores a batch's answer (`None`: the lookup failed) and returns the pictures to load.
    fn answered(&mut self, epoch: u64, batch: &[String], refs: Option<HashMap<String, PictureRef>>, now: Instant) -> Vec<PictureRef> {
        for author in batch {
            self.in_flight.remove(author);
        }
        if epoch != self.epoch {
            // Asked before the pictures changed: asked again in this epoch, by the flush still running.
            self.asked.extend(batch.iter().cloned());
            return Vec::new();
        }
        let Some(mut refs) = refs else {
            for author in batch {
                self.retry_at.insert(author.clone(), now + BACKOFF);
            }
            return Vec::new();
        };
        let mut found = Vec::new();
        for author in batch {
            let known = refs.remove(author);
            found.extend(known.clone());
            self.refs.insert(author.clone(), known);
        }
        found
    }

    // A flush that ends early (its task was cancelled) gives its batch back and lets the next lookup flush.
    fn abandon(&mut self, batch: &[String]) {
        for author in batch {
            self.in_flight.remove(author);
            self.asked.insert(author.clone());
        }
        self.flushing = false;
    }

    // True when the gateway's pictures changed since the refs were asked for: they are dropped.
    fn version(&mut self, version: Option<i64>) -> bool {
        let Some(version) = version else { return false };
        let moved = self.version.is_some_and(|known| known != version);
        self.version = Some(version);
        if moved {
            self.epoch += 1;
            self.refs.clear();
            self.retry_at.clear();
        }
        moved
    }
}

#[derive(Default)]
struct State {
    loads: Loads,
    hosts: HashMap<String, Host>,
}

static STATE: OnceLock<Mutex<State>> = OnceLock::new();

fn with<T>(f: impl FnOnce(&mut State) -> T) -> T {
    f(&mut STATE.get_or_init(Mutex::default).lock().unwrap_or_else(|p| p.into_inner()))
}

fn load_id(host_id: &str, key: &str, picture: &str) -> String {
    format!("{host_id}\u{0}{key}\u{0}{picture}")
}

fn image(bytes: Vec<u8>) -> Option<Vec<u8>> {
    (bytes.len() <= PERSON_PICTURE_MAX && person_picture_type(&bytes).is_some()).then_some(bytes)
}

fn data_uri(bytes: &[u8]) -> Option<String> {
    let mime = person_picture_type(bytes)?;
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

fn authorized(record: &Record, ask: HttpRequest) -> HttpRequest {
    if record.auth_key.is_empty() { ask } else { ask.header("authorization", format!("Bearer {}", record.auth_key)) }
}

fn gateway(host_id: &str) -> Option<Record> {
    crate::gateways::load();
    crate::gateways::records().into_iter().find(|r| r.id == host_id)
}

// nsh 0.9's `fetch` buffers the whole body before it answers, so the size limit bounds what is kept, not what is
// read; the gateway stores at most `PERSON_PICTURE_MAX` per picture.
async fn fetch_picture(host_id: &str, key: &str, picture: &str) -> Result<Option<Vec<u8>>, ()> {
    let record = gateway(host_id).ok_or(())?;
    let url = format!("{}/people/picture?key={}&picture={}", record.api(), encode_component(key), encode_component(picture));
    match fetch(authorized(&record, HttpRequest::new("GET", url))).await {
        Ok(response) if response.ok() => Ok(image(response.body)),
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
            with(|s| s.loads.loading.remove(&id));
        }
    }
}

async fn load(host_id: &str, key: &str, picture: &str) -> Option<Bytes> {
    let id = load_id(host_id, key, picture);
    loop {
        match with(|s| s.loads.begin(&id, Instant::now())) {
            Begin::Ready(bytes) => return bytes,
            Begin::Wait(done) => {
                if done.await.is_ok() {
                    return with(|s| s.loads.get(&id).and_then(|entry| entry.bytes.clone()));
                }
            }
            Begin::Fetch => {
                let mut leading = Leading { id: Some(id.clone()) };
                let outcome = fetch_picture(host_id, key, picture).await;
                leading.id = None;
                let failed = outcome.is_err();
                let bytes = with(|s| {
                    s.loads.finish(&id, outcome, Instant::now());
                    s.loads.get(&id).and_then(|entry| entry.bytes.clone())
                });
                // Once per completed load: the transcripts' faces draw it, or look again when the backoff ends.
                if bytes.is_some() {
                    crate::cast::repaint_host(host_id);
                } else if failed {
                    post(Want::RepaintAfter(host_id.to_owned(), BACKOFF + Duration::from_secs(1)));
                }
                return bytes;
            }
        }
    }
}

// A lookup id is tagged with its namespace, an author's `authorKey` behind `AUTHOR` and a person's presence key behind
// `KEYED`, so both share one table, one batch and one `pictureVersion` reset and never alias (a login may start with
// any character).
const AUTHOR: &str = "a:";
const KEYED: &str = "k:";

fn parse_refs(body: &Value) -> HashMap<String, PictureRef> {
    let side = |name: &str, keyed: bool| {
        let entries = body.get(name).and_then(Value::as_object).into_iter().flatten();
        entries.filter_map(move |(id, value)| {
            let text = |name: &str| value.get(name).and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_owned);
            let id = format!("{}{id}", if keyed { KEYED } else { AUTHOR });
            Some((id, PictureRef { key: text("key")?, picture: text("picture")? }))
        })
    };
    side("authors", false).chain(side("keys", true)).collect()
}

async fn ask_refs(host_id: &str, batch: &[String]) -> Option<HashMap<String, PictureRef>> {
    let record = gateway(host_id)?;
    let side = |tag: &str| batch.iter().filter_map(|id| id.strip_prefix(tag)).collect::<Vec<&str>>();
    let (authors, keys) = (side(AUTHOR), side(KEYED));
    let body = json!({ "authors": authors, "keys": keys }).to_string().into_bytes();
    let ask = HttpRequest::new("POST", format!("{}/people/pictures", record.api())).header("content-type", "application/json").body(body);
    let response = fetch(authorized(&record, ask)).await.ok().filter(|response| response.ok())?;
    Some(parse_refs(&serde_json::from_slice(&response.body).ok()?))
}

// One turn of the executor, so the faces a render asks for in one pass share a batch.
struct YieldOnce(bool);

impl Future for YieldOnce {
    type Output = ();
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        if std::mem::replace(&mut self.0, true) {
            return Poll::Ready(());
        }
        cx.waker().wake_by_ref();
        Poll::Pending
    }
}

// Armed from the lookup that asks for a flush until the flush ends: a want that is never delivered, a task cancelled
// before its first poll or in flight, each gives its batch back and lets the next lookup flush.
struct Flushing {
    host_id: String,
    batch: Option<Vec<String>>,
}

impl Drop for Flushing {
    fn drop(&mut self) {
        if let Some(batch) = self.batch.take() {
            with(|s| s.hosts.entry(self.host_id.clone()).or_default().abandon(&batch));
        }
    }
}

async fn flush(mut flushing: Flushing) {
    let host_id = flushing.host_id.clone();
    YieldOnce(false).await;
    while let Some((epoch, batch)) = with(|s| s.hosts.entry(host_id.clone()).or_default().batch()) {
        flushing.batch = Some(batch.clone());
        let refs = ask_refs(&host_id, &batch).await;
        flushing.batch = Some(Vec::new());
        let failed = refs.is_none();
        let now = Instant::now();
        let (cached, to_load) = with(|s| {
            let found = s.hosts.entry(host_id.clone()).or_default().answered(epoch, &batch, refs, now);
            let (cached, to_load): (Vec<_>, Vec<_>) =
                found.into_iter().partition(|found| s.loads.get(&load_id(&host_id, &found.key, &found.picture)).is_some());
            let to_load: Vec<_> = to_load.into_iter().filter_map(|found| Some((landing(s, &host_id, &found)?, found))).collect();
            (!cached.is_empty(), to_load)
        });
        if failed {
            post(Want::RepaintAfter(host_id.clone(), BACKOFF + Duration::from_secs(1)));
        }
        // Already here (the live bar loaded it): one repaint; the rest repaint as their loads complete.
        if cached {
            crate::cast::repaint_host(&host_id);
        }
        for (landing, found) in to_load {
            drop(spawn(land(landing, host_id.clone(), found)));
        }
    }
    flushing.batch = None;
}

struct Landing {
    id: String,
}

impl Drop for Landing {
    fn drop(&mut self) {
        with(|s| s.loads.landing.remove(&self.id));
    }
}

// The one land task for a picture, unless one waits already. Made under the lock, never dropped under it.
fn landing(s: &mut State, host_id: &str, found: &PictureRef) -> Option<Landing> {
    let id = load_id(host_id, &found.key, &found.picture);
    s.loads.landing.insert(id.clone()).then(|| Landing { id })
}

async fn land(landing: Landing, host_id: String, found: PictureRef) {
    load(&host_id, &found.key, &found.picture).await;
    drop(landing);
}

enum Want {
    Flush(Flushing),
    Land(Landing, String, PictureRef),
    RepaintAfter(String, Duration),
}

static WANTS: Mutex<Option<UnboundedSender<Want>>> = Mutex::new(None);

fn wants() -> std::sync::MutexGuard<'static, Option<UnboundedSender<Want>>> {
    WANTS.lock().unwrap_or_else(|p| p.into_inner())
}

// On the UI thread, before a transcript asks for a face: what faces ask for from any thread runs here. Detached from
// the caller's owner, so closing the screen that opened a session never ends it; started again should it end anyway.
pub(crate) fn start() {
    let mut wants = wants();
    if wants.as_ref().is_some_and(|tx| !tx.is_closed()) {
        return;
    }
    let (tx, mut rx) = unbounded();
    Owner::detached().run(|| {
        drop(spawn(async move {
            while let Some(want) = rx.next().await {
                match want {
                    Want::Flush(flushing) => drop(spawn(flush(flushing))),
                    Want::Land(landing, host_id, found) => drop(spawn(land(landing, host_id, found))),
                    Want::RepaintAfter(host_id, delay) if delay.is_zero() => crate::cast::repaint_host(&host_id),
                    Want::RepaintAfter(host_id, delay) => drop(spawn(async move {
                        timer(delay).await;
                        crate::cast::repaint_host(&host_id);
                    })),
                }
            }
        }))
    });
    *wants = Some(tx);
}

fn post(want: Want) {
    if let Some(tx) = wants().as_ref() {
        let _ = tx.unbounded_send(want);
    }
}

// The picture of the message author `author` (`authorKey`) on gateway `host_id` once it is here; until then `None`,
// and its lookup and load start: a landed picture repaints the gateway's transcripts (`cast::repaint_host`).
pub(crate) fn author_picture(host_id: &str, author: &str) -> Option<Bytes> {
    picture_of(host_id, &format!("{AUTHOR}{author}"))
}

fn picture_of(host_id: &str, id: &str) -> Option<Bytes> {
    let now = Instant::now();
    let want = with(|s| {
        let host = s.hosts.entry(host_id.to_owned()).or_default();
        match host.lookup(id, now) {
            Lookup::Known(None) | Lookup::Waiting | Lookup::Asked { flush: false } => Err(None),
            Lookup::Asked { flush: true } => Ok(Want::Flush(Flushing { host_id: host_id.to_owned(), batch: Some(Vec::new()) })),
            Lookup::Known(Some(found)) => held_or_land(s, host_id, found, now),
        }
    });
    answer(want)
}

// The picture of the person with presence key `key` (a reactions footer's `person-key:<key>`), the same way: looked up
// by key, so a `pictureVersion` move asks again even when no reactions frame follows.
pub(crate) fn person_picture(host_id: &str, key: &str) -> Option<Bytes> {
    picture_of(host_id, &format!("{KEYED}{key}"))
}

fn held_or_land(s: &mut State, host_id: &str, found: PictureRef, now: Instant) -> Result<Want, Option<Bytes>> {
    let id = load_id(host_id, &found.key, &found.picture);
    if let Some(entry) = s.loads.get(&id) {
        return Err(entry.bytes.clone());
    }
    if s.loads.backing_off(&id, now) {
        return Err(None);
    }
    landing(s, host_id, &found).map(|landing| Want::Land(landing, host_id.to_owned(), found)).ok_or(None)
}

fn answer(want: Result<Want, Option<Bytes>>) -> Option<Bytes> {
    match want {
        Ok(want) => {
            post(want);
            None
        }
        Err(bytes) => bytes,
    }
}

// The room's `pictureVersion` for a session on `host_id`: when it moved, every author's picture is asked for again.
pub(crate) fn version(host_id: &str, version: Option<i64>) {
    if with(|s| s.hosts.entry(host_id.to_owned()).or_default().version(version)) {
        post(Want::RepaintAfter(host_id.to_owned(), Duration::ZERO));
    }
}

/// People's pictures, by the revision the gateway named.
#[module]
pub struct Pictures;

#[module]
impl Pictures {
    /// The picture of the person `key` on gateway `host_id` at revision `picture`, as a `data:` URI; `null` when it is
    /// gone, unreadable or not an image, and the initial tile stays.
    pub async fn src(host_id: String, key: String, picture: String) -> Option<String> {
        let bytes = load(&host_id, &key, &picture).await?;
        let id = load_id(&host_id, &key, &picture);
        let uri = with(|s| match s.loads.get(&id) {
            Some(entry) => entry.uri.get_or_insert_with(|| data_uri(&bytes).unwrap_or_default()).clone(),
            None => data_uri(&bytes).unwrap_or_default(),
        });
        (!uri.is_empty()).then_some(uri)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(key: &str) -> PictureRef {
        PictureRef { key: key.into(), picture: "r1".into() }
    }

    #[test]
    fn only_an_image_within_the_limit_is_kept() {
        assert_eq!(image(vec![255, 216, 255, 1]), Some(vec![255, 216, 255, 1]));
        assert_eq!(data_uri(&[255, 216, 255, 1]).as_deref(), Some("data:image/jpeg;base64,/9j/AQ=="));
        assert_eq!(image(b"<svg/>".to_vec()), None);
        let mut big = vec![255, 216, 255];
        big.resize(PERSON_PICTURE_MAX + 1, 0);
        assert_eq!(image(big), None);
    }

    #[test]
    fn a_load_in_flight_is_shared_and_its_waiters_wake_with_it() {
        let now = Instant::now();
        let mut loads = Loads::default();
        assert!(matches!(loads.begin("a", now), Begin::Fetch));
        let Begin::Wait(mut waiter) = loads.begin("a", now) else { panic!("a second load waits") };
        loads.finish("a", Ok(Some(vec![1])), now);
        assert_eq!(waiter.try_recv(), Ok(Some(())));
        assert!(matches!(loads.begin("a", now), Begin::Ready(Some(bytes)) if *bytes == vec![1]));
    }

    #[test]
    fn a_failure_backs_off_and_a_missing_picture_is_remembered() {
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
            loads.finish(&id, Ok(Some(vec![n as u8])), now);
        }
        assert!(loads.get("t0").is_none());
        assert!(loads.get("t1").is_some());
        let _ = loads.begin("new", now);
        loads.finish("new", Ok(None), now);
        assert!(loads.get("t1").is_some());
        assert!(loads.get("t2").is_none());
    }

    #[test]
    fn authors_are_asked_once_per_batch_and_their_answers_kept() {
        let now = Instant::now();
        let mut host = Host::default();
        assert!(matches!(host.lookup("ada", now), Lookup::Asked { flush: true }));
        assert!(matches!(host.lookup("name:Bo", now), Lookup::Asked { flush: false }));
        assert!(matches!(host.lookup("ada", now), Lookup::Waiting));
        let (epoch, batch) = host.batch().unwrap();
        assert_eq!(batch, vec!["ada".to_owned(), "name:Bo".to_owned()]);
        assert!(matches!(host.lookup("ada", now), Lookup::Waiting));
        let refs = HashMap::from([("ada".to_owned(), found("p1"))]);
        assert_eq!(host.answered(epoch, &batch, Some(refs), now), vec![found("p1")]);
        assert!(matches!(host.lookup("ada", now), Lookup::Known(Some(r)) if r == found("p1")));
        assert!(matches!(host.lookup("name:Bo", now), Lookup::Known(None)));
        assert!(host.batch().is_none());
        assert!(matches!(host.lookup("eve", now), Lookup::Asked { flush: true }));
    }

    #[test]
    fn a_batch_holds_at_most_the_lookup_limit() {
        let now = Instant::now();
        let mut host = Host::default();
        for n in 0..LOOKUP_MAX + 2 {
            let _ = host.lookup(&format!("a{n:03}"), now);
        }
        assert_eq!(host.batch().unwrap().1.len(), LOOKUP_MAX);
        assert_eq!(host.batch().unwrap().1.len(), 2);
        assert!(host.batch().is_none());
    }

    #[test]
    fn a_failed_lookup_waits_and_a_new_picture_version_drops_every_answer() {
        let now = Instant::now();
        let mut host = Host::default();
        assert!(!host.version(Some(1)));
        let _ = host.lookup("ada", now);
        let (epoch, batch) = host.batch().unwrap();
        assert!(host.answered(epoch, &batch, None, now).is_empty());
        assert!(matches!(host.lookup("ada", now), Lookup::Waiting));
        assert!(matches!(host.lookup("ada", now + BACKOFF + Duration::from_secs(1)), Lookup::Asked { .. }));
        let (epoch, batch) = host.batch().unwrap();
        let _ = host.answered(epoch, &batch, Some(HashMap::from([("ada".to_owned(), found("p1"))])), now);
        assert!(!host.version(Some(1)));
        assert!(matches!(host.lookup("ada", now), Lookup::Known(Some(_))));
        let _ = host.lookup("bo", now);
        let (stale, batch) = host.batch().unwrap();
        assert!(host.version(Some(2)));
        assert!(host.answered(stale, &batch, Some(HashMap::from([("bo".to_owned(), found("p2"))])), now).is_empty());
        assert!(matches!(host.lookup("ada", now), Lookup::Asked { .. }));
    }

    #[test]
    fn a_batch_asked_before_the_pictures_changed_is_asked_again() {
        let now = Instant::now();
        let mut host = Host::default();
        host.version(Some(1));
        let _ = host.lookup("bo", now);
        let (stale, batch) = host.batch().unwrap();
        assert!(host.version(Some(2)));
        assert!(matches!(host.lookup("bo", now), Lookup::Waiting), "still in flight");
        assert!(host.answered(stale, &batch, Some(HashMap::from([("bo".to_owned(), found("p1"))])), now).is_empty());
        let (epoch, again) = host.batch().expect("requeued in the flush still running");
        assert_eq!((epoch, again.clone()), (stale + 1, vec!["bo".to_owned()]));
        assert_eq!(host.answered(epoch, &again, Some(HashMap::from([("bo".to_owned(), found("p1"))])), now), vec![found("p1")]);
    }

    #[test]
    fn a_cancelled_flush_gives_its_batch_back_and_the_next_lookup_flushes_it() {
        let now = Instant::now();
        let mut host = Host::default();
        let _ = host.lookup("ada", now);
        let (_, batch) = host.batch().unwrap();
        host.abandon(&batch);
        assert!(matches!(host.lookup("ada", now), Lookup::Asked { flush: true }));
        assert!(matches!(host.lookup("ada", now), Lookup::Waiting));
        assert_eq!(host.batch().unwrap().1, vec!["ada".to_owned()]);
    }

    #[test]
    fn a_cancelled_leading_load_wakes_its_waiters_to_start_over() {
        let now = Instant::now();
        let id = "cancelled-lead";
        assert!(matches!(with(|s| s.loads.begin(id, now)), Begin::Fetch));
        let Begin::Wait(mut waiter) = with(|s| s.loads.begin(id, now)) else { panic!("a second load waits") };
        drop(Leading { id: Some(id.to_owned()) });
        assert!(waiter.try_recv().is_err(), "the waiter hears the lead is gone");
        assert!(matches!(with(|s| s.loads.begin(id, now)), Begin::Fetch), "the next load leads");
        drop(Leading { id: Some(id.to_owned()) });
    }

    #[test]
    fn a_flush_want_that_never_runs_lets_the_next_lookup_flush() {
        let now = Instant::now();
        let host = "never-flushed";
        assert!(matches!(with(|s| s.hosts.entry(host.into()).or_default().lookup("ada", now)), Lookup::Asked { flush: true }));
        assert!(matches!(with(|s| s.hosts.entry(host.into()).or_default().lookup("ada", now)), Lookup::Waiting));
        drop(Want::Flush(Flushing { host_id: host.into(), batch: Some(Vec::new()) }));
        assert!(matches!(with(|s| s.hosts.entry(host.into()).or_default().lookup("ada", now)), Lookup::Asked { flush: true }));
    }

    #[test]
    fn one_land_waits_per_picture_and_its_end_frees_the_slot() {
        let found = PictureRef { key: "landed".into(), picture: "r1".into() };
        let first = with(|s| landing(s, "h", &found)).expect("the first land");
        assert!(with(|s| landing(s, "h", &found)).is_none(), "one waits already");
        drop(first);
        assert!(with(|s| landing(s, "h", &found)).is_some_and(|again| {
            drop(again);
            true
        }));
    }

    #[test]
    fn the_lookup_answer_reads_each_author_with_a_picture() {
        let body = json!({ "authors": { "ada": { "key": "ada", "picture": "r1" }, "bo": { "key": "bo" } }, "keys": {} });
        assert_eq!(parse_refs(&body), HashMap::from([("a:ada".to_owned(), PictureRef { key: "ada".into(), picture: "r1".into() })]));
        let body = json!({ "authors": { "#k1": { "key": "x", "picture": "r1" } }, "keys": { "k1": { "key": "k1", "picture": "r2" } } });
        assert_eq!(
            parse_refs(&body),
            HashMap::from([
                ("a:#k1".to_owned(), PictureRef { key: "x".into(), picture: "r1".into() }),
                ("k:k1".to_owned(), PictureRef { key: "k1".into(), picture: "r2".into() }),
            ]),
            "an author whose login starts like a tag stays an author"
        );
    }

    // A reaction's person is looked up by presence key: the same marks across a `pictureVersion` move ask again, a
    // person without a picture before included, so no reactions frame has to follow an upload.
    #[test]
    fn a_keyed_person_is_asked_again_when_the_picture_version_moves() {
        let now = Instant::now();
        let mut host = Host::default();
        assert!(!host.version(Some(1)));
        let _ = host.lookup("k:k1", now);
        let (epoch, batch) = host.batch().unwrap();
        assert_eq!(batch, ["k:k1"]);
        let _ = host.answered(epoch, &batch, Some(HashMap::new()), now);
        assert!(matches!(host.lookup("k:k1", now), Lookup::Known(None)), "no picture yet");
        assert!(host.version(Some(2)));
        assert!(matches!(host.lookup("k:k1", now), Lookup::Asked { .. }), "an upload is looked up again");
        let (epoch, batch) = host.batch().unwrap();
        let _ = host.answered(epoch, &batch, Some(HashMap::from([("k:k1".to_owned(), found("k1"))])), now);
        assert!(matches!(host.lookup("k:k1", now), Lookup::Known(Some(_))));
    }
}
