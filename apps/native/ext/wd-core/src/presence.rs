use nsh_core::prelude::*;

/// A person in the room: their initial on a tile in their hue, later their picture.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Person {
    pub key: String,
    pub name: String,
    pub hue: u32,
    pub initial: String,
    pub picture: Option<String>,
}

impl From<wdffi::PresencePerson> for Person {
    fn from(person: wdffi::PresencePerson) -> Self {
        Person { key: person.key, name: person.name, hue: person.hue, initial: person.initial, picture: person.picture }
    }
}

/// Someone writing a message here: a bar as wide as `bar_ch` cells, never the text.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Typist {
    pub person: Person,
    pub bar_ch: u32,
}

/// The live bar's right side while someone else is here.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct Presence {
    /// The first few people here, this app's person among them.
    pub faces: Vec<Person>,
    /// Keys of the faces whose person types now.
    pub typing_keys: Vec<String>,
    pub more: u32,
    pub count: u32,
    /// `N here: names`, for screen readers.
    pub label: String,
    pub typists: Vec<Typist>,
}

impl From<wdffi::LiveBarPresence> for Presence {
    fn from(bar: wdffi::LiveBarPresence) -> Self {
        Presence {
            faces: bar.faces.into_iter().map(Into::into).collect(),
            typing_keys: bar.typing_keys,
            more: bar.more,
            count: bar.count,
            label: bar.label,
            typists: bar.typists.into_iter().map(|typist| Typist { person: typist.person.into(), bar_ch: typist.bar_ch }).collect(),
        }
    }
}
