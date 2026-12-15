// The list drag's pure resolution, ported from `packages/ui/src/lib/row-drag.ts` and the placement half of
// `team-drop.ts`. Goldens: `list-drag.*`.
use super::session_list::SessionRow;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DragRowKind {
    Row,
    Pinned,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DragRow {
    pub key: String,
    pub lane: String,
    pub kind: DragRowKind,
    pub top: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Slot {
    pub lane: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Refusal {
    pub key: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct DragTarget {
    pub slot: Slot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub join: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leave: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refusal: Option<Refusal>,
}

// `true` joins the target's team, a string is why it may not; a key absent from the map leads no team at all.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Joinable {
    Yes(bool),
    No(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TeamBlock {
    pub lane: String,
    pub lead: String,
    pub top: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionDragContext {
    pub dragged: String,
    pub origin: Slot,
    #[serde(default)]
    pub joinable: HashMap<String, Joinable>,
    #[serde(default)]
    pub team: Option<TeamBlock>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DropZone {
    Before,
    Join,
    After,
}

pub fn drop_zone(offset_y: f64, height: f64) -> DropZone {
    if height <= 0.0 {
        return DropZone::Join;
    }
    let at = offset_y / height;
    if at < 0.25 {
        DropZone::Before
    } else if at > 0.75 {
        DropZone::After
    } else {
        DropZone::Join
    }
}

pub fn same_slot(a: &Slot, b: &Slot) -> bool {
    a.lane == b.lane && a.before == b.before
}

fn hit_at<'a>(rows: &'a [DragRow], y: f64, dragged: &str) -> Option<&'a DragRow> {
    let others: Vec<&DragRow> = rows.iter().filter(|row| row.key != dragged).collect();
    let first = others.iter().copied().fold(None::<&DragRow>, |best, row| match best {
        Some(b) if b.top <= row.top => Some(b),
        _ => Some(row),
    });
    let last = others.iter().copied().fold(None::<&DragRow>, |best, row| match best {
        Some(b) if b.top + b.height >= row.top + row.height => Some(b),
        _ => Some(row),
    });
    if let Some(first) = first
        && y < first.top
    {
        return Some(first);
    }
    if let Some(last) = last
        && y >= last.top + last.height
    {
        return Some(last);
    }
    others.into_iter().find(|row| y >= row.top && y < row.top + row.height)
}

fn lane_rows<'a>(rows: &'a [DragRow], lane: &str, dragged: &str) -> Vec<&'a DragRow> {
    rows.iter().filter(|row| row.lane == lane && row.key != dragged && matches!(row.kind, DragRowKind::Row | DragRowKind::Pinned)).collect()
}

fn next_in(rows: &[DragRow], hit: &DragRow, dragged: &str) -> Option<String> {
    let lane = lane_rows(rows, &hit.lane, dragged);
    let at = lane.iter().position(|row| std::ptr::eq(*row, hit));
    let next = match at {
        Some(i) => lane.get(i + 1),
        None => lane.first(),
    };
    next.map(|row| row.key.clone())
}

fn first_in(rows: &[DragRow], lane: &str, dragged: &str) -> Option<String> {
    lane_rows(rows, lane, dragged).first().map(|row| row.key.clone())
}

pub fn origin_slot(rows: &[DragRow], key: &str) -> Option<Slot> {
    let me = rows.iter().find(|row| row.key == key)?;
    let lane: Vec<&DragRow> =
        rows.iter().filter(|row| row.lane == me.lane && matches!(row.kind, DragRowKind::Row | DragRowKind::Pinned)).collect();
    let at = lane.iter().position(|row| std::ptr::eq(*row, me));
    let before = match at {
        Some(i) => lane.get(i + 1),
        None => lane.first(),
    };
    Some(Slot { lane: me.lane.clone(), before: before.map(|row| row.key.clone()) })
}

fn halves(rows: &[DragRow], hit: &DragRow, y: f64, dragged: &str) -> Slot {
    if hit.kind == DragRowKind::Pinned {
        return Slot { lane: hit.lane.clone(), before: Some(hit.key.clone()) };
    }
    let upper = y < hit.top + hit.height / 2.0;
    Slot { lane: hit.lane.clone(), before: if upper { Some(hit.key.clone()) } else { next_in(rows, hit, dragged) } }
}

fn slot_only(slot: Slot) -> DragTarget {
    DragTarget { slot, ..DragTarget::default() }
}

// Hit-testing runs against layout positions, never animated ones, and a pointer over no row keeps the last answer,
// so moving the gap can never flip it back.
pub fn session_target(rows: &[DragRow], y: f64, current: &DragTarget, ctx: &SessionDragContext) -> DragTarget {
    let hit = hit_at(rows, y, &ctx.dragged);
    let dragged = ctx.dragged.as_str();
    if let Some(team) = &ctx.team {
        let leave = DragTarget { slot: ctx.origin.clone(), leave: Some(true), ..DragTarget::default() };
        if y >= team.top && y < team.bottom {
            let Some(hit) = hit else { return current.clone() };
            if hit.lane == team.lane {
                return slot_only(halves(rows, hit, y, dragged));
            }
            if hit.key == team.lead {
                return if drop_zone(y - hit.top, hit.height) == DropZone::Before {
                    leave
                } else {
                    slot_only(Slot { lane: team.lane.clone(), before: first_in(rows, &team.lane, dragged) })
                };
            }
            return current.clone();
        }
        let Some(hit) = hit else {
            return if current.leave == Some(true) { current.clone() } else { leave };
        };
        if hit.kind == DragRowKind::Row && drop_zone(y - hit.top, hit.height) == DropZone::Join {
            match ctx.joinable.get(&hit.key) {
                Some(Joinable::Yes(true)) => {
                    return DragTarget { slot: current.slot.clone(), join: Some(hit.key.clone()), ..DragTarget::default() };
                }
                Some(Joinable::No(message)) => {
                    return DragTarget {
                        slot: current.slot.clone(),
                        leave: Some(true),
                        refusal: Some(Refusal { key: hit.key.clone(), message: message.clone() }),
                        ..DragTarget::default()
                    };
                }
                _ => {}
            }
        }
        return leave;
    }

    let Some(hit) = hit else { return current.clone() };
    let verdict = if hit.kind == DragRowKind::Row { ctx.joinable.get(&hit.key) } else { None };
    if let Some(verdict) = verdict
        && drop_zone(y - hit.top, hit.height) == DropZone::Join
    {
        match verdict {
            Joinable::Yes(true) => {
                return DragTarget { slot: current.slot.clone(), join: Some(hit.key.clone()), ..DragTarget::default() };
            }
            Joinable::No(message) => {
                return DragTarget {
                    slot: current.slot.clone(),
                    refusal: Some(Refusal { key: hit.key.clone(), message: message.clone() }),
                    ..DragTarget::default()
                };
            }
            _ => {}
        }
    }
    slot_only(current.slot.clone())
}

// A team draws the members that need a person first, whatever their stored order, so a member only ever shows among
// its own kind and a place among the others is one the list cannot draw. `others` is the team as drawn without the
// mover, each with whether it is drawn first; the answer is the nearest place the list will show, as the member the
// mover lands before.
pub fn showable_before(others: &[(String, bool)], first: bool, before: Option<&str>) -> Option<String> {
    let at = before.and_then(|b| others.iter().position(|(key, _)| key == b)).unwrap_or(others.len());
    let split = others.iter().filter(|(_, first)| *first).count();
    let at = if first { at.min(split) } else { at.max(split) };
    others.get(at).map(|(key, _)| key.clone())
}

// Where that place is in the team's stored order (`others`, without the mover): before the member it names when
// that one is of the mover's kind, else after the last of its kind.
pub fn stored_place(others: &[(String, bool)], first: bool, before: Option<&str>) -> usize {
    let named = |kind: Option<bool>| before.and_then(|b| others.iter().position(|(key, f)| key == b && kind.is_none_or(|k| *f == k)));
    if let Some(at) = named(Some(first)) {
        return at;
    }
    if !first {
        return others.len();
    }
    others.iter().rposition(|(_, first)| *first).map_or_else(|| named(None).unwrap_or(others.len()), |last| last + 1)
}

// Why `dragged` may not join `lead`'s team: `teamDropRefusal`, but a lead on another gateway is always refused, since
// the native clients send a move through the mover's own gateway and do not name a paired gateway's agent yet.
pub fn team_drop_refusal(dragged: &SessionRow, lead: &SessionRow) -> Option<String> {
    let mover = dragged.info.agent.as_ref();
    let target = lead.info.agent.as_ref();
    if let Some(remote) = &dragged.remote {
        return Some(format!("{} runs on {}; move it from there", mover.map_or("that agent", |a| a.name.as_str()), remote.gateway));
    }
    if let Some(remote) = &lead.remote {
        if !remote.online {
            return Some(format!("{} is {}", remote.gateway, if remote.unpaired == Some(true) { "unavailable" } else { "offline" }));
        }
        return Some(format!("a team on {} cannot be joined from this app yet", remote.gateway));
    }
    if dragged.host_id != lead.host_id {
        return Some(format!("a team on {} cannot be joined from this app yet", lead.host_name));
    }
    let Some(target) = target else { return Some("only an agent can lead a team".into()) };
    let Some(mover) = mover else { return Some("only an agent can join a team".into()) };
    if mover.id == target.id || dragged.info.id == lead.info.id {
        return Some("an agent cannot lead its own team".into());
    }
    if target.lead.is_some() {
        return Some(format!("{} is a member of a team; teams are one level deep", target.name));
    }
    if mover.leads == Some(true) {
        return Some(format!("{} leads a team; teams are one level deep", mover.name));
    }
    None
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SiblingOrder {
    pub index: usize,
    pub order: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Placement {
    pub order: f64,
    pub siblings: Vec<SiblingOrder>,
}

// The mover lands at `index` among the team's other members (their current `order`s, in drawn order); the team is
// renumbered densely from 0 and only the members whose order changes are listed.
pub fn place_member(others: &[Option<f64>], index: usize) -> Placement {
    let siblings = others
        .iter()
        .enumerate()
        .map(|(i, order)| (i, *order, if i < index { i } else { i + 1 } as f64))
        .filter(|(_, order, next)| *order != Some(*next))
        .map(|(index, _, order)| SiblingOrder { index, order })
        .collect();
    Placement { order: index as f64, siblings }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(key: &str, lane: &str, top: f64) -> DragRow {
        DragRow { key: key.into(), lane: lane.into(), kind: DragRowKind::Row, top, height: 36.0 }
    }

    #[test]
    fn a_member_reorders_inside_its_team_by_halves() {
        let rows = vec![row("lead", "g", 0.0), row("a", "team:lead", 40.0), row("b", "team:lead", 80.0), row("c", "team:lead", 120.0)];
        let ctx = SessionDragContext {
            dragged: "a".into(),
            origin: Slot { lane: "team:lead".into(), before: Some("b".into()) },
            joinable: HashMap::new(),
            team: Some(TeamBlock { lane: "team:lead".into(), lead: "lead".into(), top: 0.0, bottom: 156.0 }),
        };
        let current = DragTarget { slot: ctx.origin.clone(), ..DragTarget::default() };
        let got = session_target(&rows, 130.0, &current, &ctx);
        assert_eq!(got.slot, Slot { lane: "team:lead".into(), before: Some("c".into()) });
        let got = session_target(&rows, 150.0, &current, &ctx);
        assert_eq!(got.slot, Slot { lane: "team:lead".into(), before: None });
    }

    #[test]
    fn placing_renumbers_only_what_moves() {
        let got = place_member(&[Some(0.0), Some(1.0), Some(2.0)], 1);
        assert_eq!(got.order, 1.0);
        assert_eq!(got.siblings, vec![SiblingOrder { index: 1, order: 2.0 }, SiblingOrder { index: 2, order: 3.0 }]);
    }
}
