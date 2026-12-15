use wd_native::rest::Person;
use wd_native::vm::presence as vm;

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PresencePerson {
    pub key: String,
    pub name: String,
    pub hue: u32,
    pub initial: String,
    pub picture: Option<String>,
}

impl From<&Person> for PresencePerson {
    fn from(person: &Person) -> Self {
        PresencePerson {
            key: person.key.clone(),
            name: person.name.clone(),
            hue: person.hue.round().rem_euclid(360.0) as u32,
            initial: vm::person_initial(&person.name),
            picture: person.picture.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PresenceTypist {
    pub person: PresencePerson,
    pub length: u32,
    pub bar_ch: u32,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct LiveBarPresence {
    pub faces: Vec<PresencePerson>,
    pub typing_keys: Vec<String>,
    pub more: u32,
    pub count: u32,
    pub label: String,
    pub typists: Vec<PresenceTypist>,
}

impl From<vm::LiveBarPresence> for LiveBarPresence {
    fn from(bar: vm::LiveBarPresence) -> Self {
        LiveBarPresence {
            faces: bar.faces.iter().map(Into::into).collect(),
            typing_keys: bar.typing_keys,
            more: bar.more as u32,
            count: bar.count as u32,
            label: bar.label,
            typists: bar
                .typists
                .iter()
                .map(|typist| PresenceTypist { person: (&typist.person).into(), length: typist.length, bar_ch: typist.bar_ch })
                .collect(),
        }
    }
}
