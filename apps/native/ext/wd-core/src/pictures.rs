use std::collections::VecDeque;
use std::sync::Mutex;

use base64::Engine;
use nsh_core::prelude::*;
use wd_native::rest::encode_component;
use wd_native::vm::presence::{PERSON_PICTURE_MAX, person_picture_type};

const CACHED: usize = 32;

static CACHE: Mutex<VecDeque<(String, Option<String>)>> = Mutex::new(VecDeque::new());

fn cached(id: &str) -> Option<Option<String>> {
    let mut cache = CACHE.lock().unwrap();
    let at = cache.iter().position(|(key, _)| key == id)?;
    let entry = cache.remove(at)?;
    let src = entry.1.clone();
    cache.push_back(entry);
    Some(src)
}

fn remember(id: String, src: Option<String>) {
    let mut cache = CACHE.lock().unwrap();
    cache.retain(|(key, _)| *key != id);
    cache.push_back((id, src));
    while cache.len() > CACHED {
        cache.pop_front();
    }
}

fn data_uri(bytes: &[u8]) -> Option<String> {
    if bytes.len() > PERSON_PICTURE_MAX {
        return None;
    }
    let mime = person_picture_type(bytes)?;
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// People's pictures, by the revision the gateway named.
#[module]
pub struct Pictures;

#[module]
impl Pictures {
    /// The picture of the person `key` on gateway `host_id` at revision `picture`, as a `data:` URI; `null` when it is
    /// gone, unreadable or not an image, and the initial tile stays.
    pub async fn src(host_id: String, key: String, picture: String) -> Option<String> {
        let id = format!("{host_id}\u{0}{key}\u{0}{picture}");
        if let Some(src) = cached(&id) {
            return src;
        }
        crate::gateways::load();
        let record = crate::gateways::records().into_iter().find(|r| r.id == host_id)?;
        let url = format!("{}/people/picture?key={}&picture={}", record.api(), encode_component(&key), encode_component(&picture));
        let mut ask = HttpRequest::new("GET", url);
        if !record.auth_key.is_empty() {
            ask = ask.header("authorization", format!("Bearer {}", record.auth_key));
        }
        let src = match fetch(ask).await {
            Ok(response) if response.ok() => data_uri(&response.body),
            Ok(response) if response.status() == 404 => None,
            _ => return None,
        };
        remember(id, src.clone());
        src
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_image_within_the_limit_becomes_a_data_uri() {
        assert_eq!(data_uri(&[255, 216, 255, 1]).as_deref(), Some("data:image/jpeg;base64,/9j/AQ=="));
        assert_eq!(data_uri(b"<svg/>"), None);
        let mut big = vec![255, 216, 255];
        big.resize(PERSON_PICTURE_MAX + 1, 0);
        assert_eq!(data_uri(&big), None);
    }

    #[test]
    fn the_cache_keeps_the_most_recent_and_drops_the_oldest() {
        for n in 0..=CACHED {
            remember(format!("t{n}"), Some(n.to_string()));
        }
        assert_eq!(cached("t0"), None);
        assert_eq!(cached("t1"), Some(Some("1".into())));
        remember("new".into(), None);
        assert_eq!(cached("t1"), Some(Some("1".into())));
        assert_eq!(cached("t2"), None);
        assert_eq!(cached("new"), Some(None));
    }
}
