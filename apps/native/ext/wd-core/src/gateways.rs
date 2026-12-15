// The saved gateways: one JSON blob in the platform's secret store (auth keys included), as the iOS app kept them.
// TSX sees `Gateway` (never a key) through `Gateways.list()`, and writes through `save` / `remove`.

use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use wd_native::vm::gateway::{api_base, cleartext_refusal, gateway_name, normalize_base_url, parse_pairing_link};

use crate::secrets;

const BLOB: &str = "gateways";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub auth_key: String,
}

impl Record {
    pub fn display_name(&self) -> String {
        let name = self.name.trim();
        if name.is_empty() { gateway_name(&self.base_url) } else { name.to_owned() }
    }

    pub fn api(&self) -> String {
        api_base(&normalize_base_url(&self.base_url))
    }

    pub fn local(&self) -> bool {
        let base = normalize_base_url(&self.base_url);
        ["//localhost", "//127.0.0.1", "//[::1]"].iter().any(|host| base.contains(host))
    }
}

/// A gateway the app reaches, as screens show it.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Gateway {
    /// Its id, stable across edits.
    pub id: String,
    /// Its name, else its address.
    pub name: String,
    /// The address as typed.
    pub address: String,
    /// It has an auth key.
    pub keyed: bool,
}

/// What a pasted pairing link holds.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Pairing {
    /// The gateway's root address.
    pub address: String,
    /// Its auth key.
    pub key: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Saved(pub Vec<Record>);

pub(crate) fn records() -> Vec<Record> {
    global::<Saved>().get().0
}

fn view(records: &[Record]) -> Vec<Gateway> {
    records
        .iter()
        .map(|r| Gateway { id: r.id.clone(), name: r.display_name(), address: r.base_url.clone(), keyed: !r.auth_key.is_empty() })
        .collect()
}

fn persist(records: &[Record]) -> Result<(), String> {
    secrets::save(BLOB, &serde_json::to_string(records).map_err(|e| e.to_string())?)
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Loaded(bool);

pub(crate) fn load() {
    if global::<Loaded>().get().0 {
        return;
    }
    global::<Loaded>().set(Loaded(true));
    let records = match secrets::load(BLOB) {
        Ok(Some(json)) => serde_json::from_str(&json).unwrap_or_default(),
        Ok(None) => Vec::new(),
        Err(error) => {
            log::error!("gateways: {error}");
            Vec::new()
        }
    };
    global::<Vec<Gateway>>().set(view(&records));
    global::<Saved>().set(Saved(records));
}

fn store(records: Vec<Record>) -> Result<(), String> {
    persist(&records)?;
    global::<Vec<Gateway>>().set(view(&records));
    global::<Saved>().set(Saved(records));
    Ok(())
}

fn fresh_id() -> String {
    format!("{:x}{:08x}", nsh_core::time::unix_ms() as u64, std::process::id() ^ (records().len() as u32).wrapping_mul(0x9e37_79b9))
}

/// The saved gateways and what changes them.
#[module]
pub struct Gateways;

#[module]
impl Gateways {
    /// The saved gateways, in the order they were added.
    pub fn list(_cx: &mut ModuleCx) -> Signal<Vec<Gateway>> {
        load();
        global::<Vec<Gateway>>()
    }

    /// Saves a gateway (`id` null: a new one, or the saved one at the same address) and answers its id. `authKey` null keeps the saved key. Refuses an
    /// address that does not parse, and plain http to a public host.
    pub fn save(id: Option<String>, name: String, address: String, auth_key: Option<String>, _cx: &mut ModuleCx) -> Result<String, String> {
        let base = normalize_base_url(&address);
        if address.trim().is_empty() {
            return Err("Enter the gateway's address.".into());
        }
        if let Some(refusal) = cleartext_refusal(&base) {
            return Err(refusal);
        }
        load();
        let mut records = records();
        let same_address = records.iter().find(|r| normalize_base_url(&r.base_url) == base);
        let (id, name) = match (id, same_address) {
            (Some(id), _) => (id, name),
            (None, Some(old)) if name.trim().is_empty() => (old.id.clone(), old.name.clone()),
            (None, Some(old)) => (old.id.clone(), name),
            (None, None) => (fresh_id(), name),
        };
        let key = match (auth_key, records.iter().find(|r| r.id == id)) {
            (Some(key), _) => key.trim().to_owned(),
            (None, Some(old)) => old.auth_key.clone(),
            (None, None) => String::new(),
        };
        let record = Record { id: id.clone(), name: name.trim().to_owned(), base_url: address.trim().to_owned(), auth_key: key };
        match records.iter_mut().find(|r| r.id == id) {
            Some(slot) => *slot = record,
            None => records.push(record),
        }
        store(records)?;
        crate::sessions::refresh_soon();
        Ok(id)
    }

    /// Forgets a gateway and its key.
    pub fn remove(id: String, _cx: &mut ModuleCx) -> Result<(), String> {
        load();
        let records: Vec<Record> = records().into_iter().filter(|r| r.id != id).collect();
        store(records)?;
        crate::sessions::forget(&id);
        Ok(())
    }

    /// Reads a pairing link (`https://host/#pair=key`); null when the text is not one.
    pub fn parse_pairing(text: String) -> Option<Pairing> {
        parse_pairing_link(&text).map(|link| Pairing { address: link.base_url, key: link.key })
    }
}
