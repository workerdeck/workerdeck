use crate::rest::MessageAuthor;
use crate::rows::{Block, Row, is_peer_send};
use crate::transcript::Item;
use crate::vm::face::{name_hue, person_hue};
use serde_json::Value;
use std::collections::BTreeMap;

// The speaker rules of `packages/protocol/src/speakers.ts`, checked against its `*.speakers.json` goldens.

pub const UNNAMED_PEER: &str = "peer";
pub const YOU: &str = "You";

#[derive(Debug, Clone, PartialEq)]
pub enum Speaker {
    Person(Option<MessageAuthor>),
    Agent { name: String, session_id: Option<String> },
    Own,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct RowSpeech {
    pub speaker: Option<Speaker>,
    pub peer_send: bool,
}

pub fn author_of(value: Option<&Value>) -> Option<MessageAuthor> {
    let value = value?;
    let name = value.get("name")?.as_str()?.to_owned();
    let login = value.get("login").and_then(Value::as_str).filter(|login| !login.is_empty()).map(str::to_owned);
    Some(MessageAuthor { name, login })
}

pub fn author_key(author: &MessageAuthor) -> String {
    match author.login.as_deref().filter(|login| !login.is_empty()) {
        Some(login) => login.to_lowercase(),
        None => format!("name:{}", author.name),
    }
}

pub fn same_author(a: Option<&MessageAuthor>, b: Option<&MessageAuthor>) -> bool {
    matches!((a, b), (Some(a), Some(b)) if author_key(a) == author_key(b))
}

pub fn message_speaker(origin: Option<&Value>, author: Option<&Value>, you: Option<&MessageAuthor>) -> Speaker {
    let text = |key: &str| origin.and_then(|origin| origin.get(key)).and_then(Value::as_str);
    if text("kind") == Some("peer") {
        return Speaker::Agent { name: text("name").unwrap_or(UNNAMED_PEER).to_owned(), session_id: text("sessionId").map(str::to_owned) };
    }
    Speaker::Person(author_of(author).or_else(|| you.cloned()))
}

pub fn speaker_key(speaker: Option<&Speaker>) -> Option<String> {
    Some(match speaker? {
        Speaker::Own => "self".to_owned(),
        Speaker::Agent { name, .. } => format!("agent:{name}"),
        Speaker::Person(author) => {
            let id = author.as_ref().map(|author| author.login.as_deref().unwrap_or(&author.name)).unwrap_or("");
            format!("person:{id}")
        }
    })
}

pub fn speaker_label(speaker: &Speaker, self_name: &str, you: Option<&MessageAuthor>) -> String {
    match speaker {
        Speaker::Own => self_name.to_owned(),
        Speaker::Agent { name, .. } => name.clone(),
        Speaker::Person(None) => YOU.to_owned(),
        Speaker::Person(Some(author)) => {
            if same_author(Some(author), you) {
                YOU.to_owned()
            } else {
                author.name.clone()
            }
        }
    }
}

pub fn item_speaker(item: &Item, you: Option<&MessageAuthor>) -> Speaker {
    match item {
        Item::User { origin, author, .. } => message_speaker(origin.as_deref(), author.as_deref(), you),
        _ => Speaker::Own,
    }
}

pub fn row_speech(row: Option<&Row>, you: Option<&MessageAuthor>) -> RowSpeech {
    match row {
        None | Some(Row::Recap { .. } | Row::Brief { .. }) => RowSpeech::default(),
        Some(Row::Block(Block::Item(block))) => RowSpeech {
            speaker: Some(item_speaker(&block.item, you)),
            peer_send: matches!(&block.item, Item::ToolCall(call) if is_peer_send(call)),
        },
        Some(Row::Block(_)) => RowSpeech { speaker: Some(Speaker::Own), peer_send: false },
    }
}

pub fn turn_speaker<'a>(previous: &RowSpeech, current: &'a RowSpeech) -> Option<&'a Speaker> {
    let speaker = current.speaker.as_ref()?;
    (speaker_key(Some(speaker)) != speaker_key(previous.speaker.as_ref())).then_some(speaker)
}

pub fn heading_speaker<'a>(previous: &RowSpeech, current: &'a RowSpeech) -> Option<&'a Speaker> {
    if current.peer_send {
        return None;
    }
    turn_speaker(previous, current).or(if previous.peer_send { current.speaker.as_ref() } else { None })
}

// How a row opens in the speaker lane, which only the row before it decides: a face where the speaker changes, a
// name line where a turn opens or a peer send just closed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct Opening {
    pub face: bool,
    pub heading: bool,
}

pub fn opening(previous: Option<&Row>, row: &Row, you: Option<&MessageAuthor>) -> Opening {
    let before = row_speech(previous, you);
    let current = row_speech(Some(row), you);
    Opening { face: turn_speaker(&before, &current).is_some(), heading: heading_speaker(&before, &current).is_some() }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CastAgent {
    pub session_id: String,
    pub name: String,
    pub hue: u16,
}

// Everyone a transcript can name: the session's own agent, the reader and the listed peer agents with their hues.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Cast {
    pub self_name: String,
    pub self_hue: u16,
    pub you: Option<MessageAuthor>,
    pub agents: Vec<CastAgent>,
    // Every peer the transcript has named, by session id (`peer_names_of`): a send acknowledged only by id draws the name.
    pub peer_names: BTreeMap<String, String>,
}

// The web's `peerNamesOf`: an arriving message names its sender, a send's receipt its recipient, and either answers
// for the other direction, later ones included.
pub fn peer_names_of(items: &[Item]) -> BTreeMap<String, String> {
    let mut names = BTreeMap::new();
    for item in items {
        match item {
            Item::User { origin: Some(origin), .. } => {
                let text = |key: &str| origin.get(key).and_then(Value::as_str);
                if let (Some(id), Some(name)) = (text("sessionId"), text("name").filter(|name| !name.is_empty())) {
                    names.insert(id.to_owned(), name.to_owned());
                }
            }
            Item::ToolCall(call) if is_peer_send(call) => {
                if let Some(result) = call.result.as_ref().filter(|result| !result.is_error)
                    && let Some(delivered) = crate::planner::peer_delivered_to(&result.text)
                    && let Some(name) = delivered.name
                {
                    names.insert(delivered.session_id, name);
                }
            }
            _ => {}
        }
    }
    names
}

impl Cast {
    pub fn agent(&self, name: &str, session_id: Option<&str>) -> Option<&CastAgent> {
        session_id
            .and_then(|id| self.agents.iter().find(|agent| agent.session_id == id))
            .or_else(|| self.agents.iter().find(|agent| agent.name == name))
    }

    pub fn hue(&self, speaker: &Speaker) -> u16 {
        match speaker {
            Speaker::Own => self.self_hue,
            Speaker::Person(author) => person_hue(author.as_ref()),
            Speaker::Agent { name, session_id } => {
                self.agent(name, session_id.as_deref()).map_or_else(|| name_hue(name), |agent| agent.hue)
            }
        }
    }

    pub fn face(&self, speaker: &Speaker) -> String {
        match speaker {
            Speaker::Own => "self".to_owned(),
            Speaker::Person(author) => format!("person:{}", author.as_ref().map(author_key).unwrap_or_default()),
            Speaker::Agent { name, session_id } => match self.agent(name, session_id.as_deref()) {
                Some(agent) => format!("session:{}", agent.session_id),
                None => format!("agent:{name}"),
            },
        }
    }

    pub fn label(&self, speaker: &Speaker) -> String {
        speaker_label(speaker, &self.self_name, self.you.as_ref())
    }
}
