// Reactions under a transcript row, as master's `protocol/src/reactions.ts` and `presence-view.ts` (`reactionGroups`,
// `rowReactionTargets`): a person marks a user message, an assistant text block or a top-level tool call with one of
// four emoji. Claude and provider sessions only; the gateway says so in `attached.presence.reactions`.
use crate::planner::Tone;
use crate::protocol::{Reaction, ReactionsFrame};
use crate::rest::Person;
use crate::rows::{Block, Row};
use crate::transcript::Item;
use serde::Serialize;
use std::collections::HashMap;

pub const REACTION_EMOJI: [&str; 4] = ["heart", "thumbs_up", "laugh", "celebrate"];
pub const REACTION_ID_MAX: usize = 256;
pub const REACTION_FACES: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
pub struct ReactionTarget {
    pub kind: &'static str,
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReactionGroup {
    pub emoji: String,
    pub people: Vec<Person>,
    pub mine: bool,
}

pub fn valid_reaction_id(id: &str) -> bool {
    !id.is_empty() && id.encode_utf16().count() <= REACTION_ID_MAX
}

// The reducer's stand-in ids (`user-<seq>`, `text-<seq>`) name no message the gateway knows.
fn fallback(prefix: &str, id: &str) -> bool {
    id.strip_prefix(prefix).is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
}

pub fn item_target(item: &Item) -> Option<ReactionTarget> {
    let (kind, id) = match item {
        Item::User { id, parent_tool_use_id: None, .. } if !fallback("user-", id) => ("user", id.to_string()),
        Item::AssistantText { id, streaming: false, parent_tool_use_id: None, .. } if !fallback("text-", id) => {
            ("assistant_text", id.to_string())
        }
        Item::ToolCall(call) if call.parent_tool_use_id.is_none() => ("tool_call", call.id.to_string()),
        _ => return None,
    };
    valid_reaction_id(&id).then_some(ReactionTarget { kind, id })
}

pub fn row_targets(row: &Row) -> Vec<ReactionTarget> {
    match row {
        Row::Block(Block::Item(leaf)) => item_target(&leaf.item).into_iter().collect(),
        Row::Block(Block::Run(leaf)) => leaf.run.iter().filter_map(|call| item_target(&Item::ToolCall(call.clone()))).collect(),
        Row::Block(Block::Task(leaf)) => item_target(&Item::ToolCall(leaf.task.clone())).into_iter().collect(),
        Row::Recap { .. } | Row::Brief { .. } => Vec::new(),
    }
}

// Every group under a row, target by target: the footer line draws them in this order.
pub fn row_groups(row: &Row, marks: Option<Marks>) -> Vec<ReactionGroup> {
    match marks {
        Some(marks) if !marks.reactions.is_empty() => {
            row_targets(row).iter().flat_map(|target| reaction_groups(marks.reactions.marks(target), marks.self_key)).collect()
        }
        _ => Vec::new(),
    }
}

// The marks a transcript is planned with, and who this client is among the people in them.
#[derive(Debug, Clone, Copy)]
pub struct Marks<'a> {
    pub reactions: &'a Reactions,
    pub self_key: Option<&'a str>,
}

pub fn reaction_groups(marks: &[Reaction], self_key: Option<&str>) -> Vec<ReactionGroup> {
    REACTION_EMOJI
        .iter()
        .filter_map(|emoji| {
            let people: Vec<Person> = marks.iter().filter(|mark| mark.emoji == *emoji).map(|mark| mark.by.clone()).collect();
            let mine = self_key.is_some_and(|key| people.iter().any(|person| person.key == key));
            (!people.is_empty()).then(|| ReactionGroup { emoji: (*emoji).to_owned(), people, mine })
        })
        .collect()
}

// A target kind a host hands back from a menu, as the core's own `&'static str`; anything else names nothing.
pub fn target_kind(kind: &str) -> Option<&'static str> {
    ["user", "assistant_text", "tool_call"].into_iter().find(|known| *known == kind)
}

// What a long-press on a row offers, for a host that drew the row under `key`: every action carries its argument and
// the `epoch` it was offered in (`LiveSession::menu_epoch`), so a row that moved or a session attached again since
// changes nothing.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RowActions {
    pub row: usize,
    pub key: String,
    pub epoch: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub react: Option<ReactionMenu>,
}

// An emoji's glyph and ink, never the system emoji (the web rule): filled when it is this client's.
pub fn reaction_glyph(emoji: &str, mine: bool) -> (&'static str, Tone) {
    match emoji {
        "heart" => (if mine { "♥" } else { "♡" }, Tone::Red),
        "thumbs_up" => (if mine { "▲" } else { "△" }, Tone::Blue),
        "laugh" => (if mine { "☻" } else { "☺" }, Tone::Yellow),
        _ => (if mine { "✦" } else { "✧" }, Tone::Magenta),
    }
}

// A row menu's reactions: the picker's four land on the row's last target (master's `own`); every earlier target's
// groups are chips, each toggling its own target, never the last one. `tone` is the ink's `Tone::raw` name.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReactionMenu {
    pub target: ReactionTarget,
    pub picks: Vec<ReactionPick>,
    pub chips: Vec<ReactionChip>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReactionPick {
    pub emoji: &'static str,
    pub glyph: &'static str,
    pub tone: &'static str,
    pub mine: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReactionChip {
    pub target: ReactionTarget,
    pub emoji: String,
    pub glyph: &'static str,
    pub tone: &'static str,
    pub mine: bool,
    pub count: usize,
}

pub fn reaction_menu(mut targets: Vec<(ReactionTarget, Vec<ReactionGroup>)>) -> Option<ReactionMenu> {
    let (target, groups) = targets.pop()?;
    let picks = REACTION_EMOJI
        .iter()
        .map(|emoji| {
            let mine = groups.iter().any(|group| group.emoji == *emoji && group.mine);
            let (glyph, tone) = reaction_glyph(emoji, mine);
            ReactionPick { emoji, glyph, tone: tone.raw(), mine }
        })
        .collect();
    let chips = targets
        .into_iter()
        .flat_map(|(target, groups)| {
            groups.into_iter().map(move |group| {
                let (glyph, tone) = reaction_glyph(&group.emoji, group.mine);
                ReactionChip {
                    target: target.clone(),
                    count: group.people.len(),
                    mine: group.mine,
                    glyph,
                    tone: tone.raw(),
                    emoji: group.emoji,
                }
            })
        })
        .collect();
    Some(ReactionMenu { target, picks, chips })
}

// The marks of the conversation on screen, by target; a frame of another conversation or an older revision is ignored.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Reactions {
    conversation: Option<i64>,
    revision: i64,
    index: HashMap<(String, String), Vec<Reaction>>,
}

impl Reactions {
    // True when what shows changed. An equal revision is taken: the gateway republishes more marks at the same one as
    // their targets become known.
    pub fn apply(&mut self, frame: &ReactionsFrame) -> bool {
        self.apply_at(frame, false)
    }

    // A set's answer is a snapshot taken when the set landed: one at the revision already shown may be older than it.
    pub fn apply_answer(&mut self, frame: &ReactionsFrame) -> bool {
        self.apply_at(frame, true)
    }

    fn apply_at(&mut self, frame: &ReactionsFrame, answer: bool) -> bool {
        if self.conversation == Some(frame.conversation) && (frame.revision < self.revision || (answer && frame.revision == self.revision))
        {
            return false;
        }
        let mut index: HashMap<(String, String), Vec<Reaction>> = HashMap::new();
        for mark in &frame.items {
            index.entry((mark.kind.clone(), mark.id.clone())).or_default().push(mark.clone());
        }
        let changed = index != self.index;
        *self = Reactions { conversation: Some(frame.conversation), revision: frame.revision, index };
        changed
    }

    pub fn clear(&mut self) -> bool {
        let had = !self.index.is_empty();
        *self = Reactions::default();
        had
    }

    pub fn marks(&self, target: &ReactionTarget) -> &[Reaction] {
        self.index.get(&(target.kind.to_owned(), target.id.clone())).map_or(&[], Vec::as_slice)
    }

    pub fn is_empty(&self) -> bool {
        self.index.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rows::ItemBlock;

    fn person(key: &str) -> Person {
        Person { key: key.into(), name: key.to_uppercase(), hue: 30.0, picture: None }
    }

    fn mark(kind: &str, id: &str, emoji: &str, by: &str) -> Reaction {
        Reaction { kind: kind.into(), id: id.into(), emoji: emoji.into(), by: person(by) }
    }

    fn row(item: Item) -> Row {
        Row::Block(Block::Item(ItemBlock { key: "k".into(), item, index: 0 }))
    }

    fn user(id: &str, parent: Option<&str>) -> Item {
        Item::User {
            id: id.into(),
            text: "hi".into(),
            parent_tool_use_id: parent.map(Into::into),
            attachments: None,
            origin: None,
            author: None,
        }
    }

    #[test]
    fn a_menu_picks_on_the_last_target_and_chips_keep_their_own() {
        let target = |id: &str| ReactionTarget { kind: "tool_call", id: id.into() };
        let groups = |marks: &[Reaction]| reaction_groups(marks, Some("me"));
        let first = [mark("tool_call", "a", "heart", "me"), mark("tool_call", "a", "laugh", "dan"), mark("tool_call", "a", "laugh", "ada")];
        let last = [mark("tool_call", "b", "celebrate", "me")];
        let menu = reaction_menu(vec![(target("a"), groups(&first)), (target("b"), groups(&last))]).unwrap();
        assert_eq!(menu.target, target("b"));
        let picks: Vec<(&str, &str, bool)> = menu.picks.iter().map(|pick| (pick.emoji, pick.glyph, pick.mine)).collect();
        assert_eq!(picks, [("heart", "♡", false), ("thumbs_up", "△", false), ("laugh", "☺", false), ("celebrate", "✦", true)]);
        assert_eq!(menu.picks[0].tone, "red");
        let chips: Vec<(&str, &str, bool, usize)> =
            menu.chips.iter().map(|chip| (chip.target.id.as_str(), chip.emoji.as_str(), chip.mine, chip.count)).collect();
        assert_eq!(chips, [("a", "heart", true, 1), ("a", "laugh", false, 2)]);
        assert!(reaction_menu(Vec::new()).is_none());
        assert_eq!(target_kind("assistant_text"), Some("assistant_text"));
        assert_eq!(target_kind("shell"), None);
    }

    #[test]
    fn only_settled_top_level_messages_with_real_ids_take_reactions() {
        assert_eq!(row_targets(&row(user("u1", None))), vec![ReactionTarget { kind: "user", id: "u1".into() }]);
        assert!(row_targets(&row(user("user-12", None))).is_empty());
        assert_eq!(row_targets(&row(user("user-x", None))).len(), 1);
        assert!(row_targets(&row(user("u1", Some("t")))).is_empty());
        let text = |id: &str, streaming| Item::AssistantText { id: id.into(), text: "t".into(), streaming, parent_tool_use_id: None };
        assert_eq!(row_targets(&row(text("m-0", false))), vec![ReactionTarget { kind: "assistant_text", id: "m-0".into() }]);
        assert!(row_targets(&row(text("m-0", true))).is_empty());
        assert!(row_targets(&row(text("text-4", false))).is_empty());
        assert!(row_targets(&row(user(&"x".repeat(REACTION_ID_MAX + 1), None))).is_empty());
        assert_eq!(row_targets(&row(user(&"é".repeat(REACTION_ID_MAX / 2 + 1), None))).len(), 1, "counted in UTF-16 units");
        assert!(row_targets(&row(user(&"😀".repeat(REACTION_ID_MAX / 2 + 1), None))).is_empty());
    }

    #[test]
    fn groups_follow_the_emoji_order_and_say_which_are_mine() {
        let marks = [mark("user", "u", "laugh", "bo"), mark("user", "u", "heart", "ada"), mark("user", "u", "laugh", "me")];
        let groups = reaction_groups(&marks, Some("me"));
        assert_eq!(
            groups.iter().map(|g| (g.emoji.as_str(), g.people.len(), g.mine)).collect::<Vec<_>>(),
            [("heart", 1, false), ("laugh", 2, true)]
        );
        assert!(reaction_groups(&[], Some("me")).is_empty());
    }

    #[test]
    fn an_equal_revision_can_bring_more_marks() {
        let mut reactions = Reactions::default();
        let frame = |items| ReactionsFrame { conversation: 2, revision: 5, items };
        assert!(!reactions.apply(&frame(vec![])));
        assert!(reactions.apply(&frame(vec![mark("user", "u", "heart", "ada")])));
        assert_eq!(reactions.marks(&ReactionTarget { kind: "user", id: "u".into() }).len(), 1);
    }

    #[test]
    fn a_frame_replaces_the_marks_unless_it_is_older() {
        let mut reactions = Reactions::default();
        let frame = |revision, items| ReactionsFrame { conversation: 2, revision, items };
        assert!(reactions.apply(&frame(3, vec![mark("user", "u", "heart", "ada")])));
        let target = ReactionTarget { kind: "user", id: "u".into() };
        assert_eq!(reactions.marks(&target).len(), 1);
        assert!(!reactions.apply(&frame(2, vec![])), "an older revision is late");
        assert!(!reactions.apply(&frame(3, vec![mark("user", "u", "heart", "ada")])), "the same marks again show nothing new");
        assert!(!reactions.apply_answer(&frame(3, vec![])), "an answer at the shown revision is no news");
        assert!(reactions.apply(&frame(4, vec![])));
        assert!(reactions.marks(&target).is_empty());
        assert!(!reactions.apply(&ReactionsFrame { conversation: 3, revision: 1, items: vec![] }), "nothing shows either way");
    }
}
