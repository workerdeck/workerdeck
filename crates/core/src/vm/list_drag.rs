// The list drag's pure resolution, ported from `packages/ui/src/lib/row-drag.ts` and the placement half of
// `team-drop.ts`. Goldens: `list-drag.*`.
use super::session_list::SessionRow;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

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

// Where the lifted card's gap shows in the drawn list: before `before`, or at the end of `group`'s cards; `member` draws
// it as a team's member.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Place {
    pub before: Option<String>,
    pub group: String,
    pub member: bool,
}

// What a drop here asks for, and the gap that shows it; no `place` is the card's own.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Stop {
    pub target: DragTarget,
    pub place: Option<Place>,
}

// `own`: the lead of the team the card was lifted from. `group`: the project it is drawn in. `groups`: each top-level
// card's project. `urgent`: the cards a team draws first.
#[derive(Debug, Clone, Default)]
pub struct StopContext {
    pub dragged: String,
    pub origin: Slot,
    pub own: Option<String>,
    pub group: String,
    pub groups: HashMap<String, String>,
    pub joinable: HashMap<String, Joinable>,
    pub urgent: HashSet<String>,
}

pub fn team_lane(lead: &str) -> String {
    format!("team:{lead}")
}

fn team_of(row: &DragRow) -> Option<&str> {
    row.lane.strip_prefix("team:")
}

// The drawn cards without the lifted one, its gap closed: where they rest whatever place the gap shows at.
pub fn rest_stack(rows: &[DragRow], dragged: &str) -> Vec<DragRow> {
    let gap = rows.iter().find(|row| row.key == dragged).map(|row| (row.top, row.height));
    let mut stack: Vec<DragRow> = rows
        .iter()
        .filter(|row| row.key != dragged)
        .map(|row| match gap {
            Some((top, height)) if row.top > top => DragRow { top: row.top - height, ..row.clone() },
            _ => row.clone(),
        })
        .collect();
    stack.sort_by(|a, b| a.top.total_cmp(&b.top));
    stack
}

fn team_stop(stack: &[DragRow], lead: &str, before: Option<&str>, ctx: &StopContext) -> Option<Stop> {
    let own = ctx.own.as_deref() == Some(lead);
    if !own {
        match ctx.joinable.get(lead)? {
            Joinable::Yes(true) => {}
            Joinable::Yes(false) => return None,
            Joinable::No(message) => {
                let refusal = Some(Refusal { key: lead.into(), message: message.clone() });
                return Some(Stop { target: DragTarget { slot: ctx.origin.clone(), refusal, ..DragTarget::default() }, place: None });
            }
        }
    }
    let lane = team_lane(lead);
    let others: Vec<(String, bool)> =
        stack.iter().filter(|row| row.lane == lane).map(|row| (row.key.clone(), ctx.urgent.contains(&row.key))).collect();
    let stay = Stop { target: slot_only(ctx.origin.clone()), place: None };
    if own && others.is_empty() {
        return Some(stay);
    }
    let before = showable_before(&others, ctx.urgent.contains(&ctx.dragged), before);
    let slot = Slot { lane, before };
    if own && same_slot(&slot, &ctx.origin) {
        return Some(stay);
    }
    let group = ctx.groups.get(lead)?.clone();
    let within = |row: &&DragRow| match team_of(row) {
        Some(other) => ctx.groups.get(other) == Some(&group),
        None => row.lane == group,
    };
    let after = || {
        let last = stack.iter().rposition(|row| row.lane == slot.lane).or_else(|| stack.iter().position(|row| row.key == lead))?;
        stack.get(last + 1).filter(within).map(|row| row.key.clone())
    };
    let place = Place { before: slot.before.clone().or_else(after), group, member: true };
    Some(Stop { target: DragTarget { slot, join: (!own).then(|| lead.to_string()), ..DragTarget::default() }, place: Some(place) })
}

// The stop outside every team at this boundary: a member leaves its team there, in the project it is drawn in; a
// card of no team has only the place it was lifted from.
fn outer_stop(above: Option<&DragRow>, below: Option<&DragRow>, known: bool, ctx: &StopContext) -> Option<Stop> {
    let here = |row: &DragRow| team_of(row).map_or(Some(&row.lane), |lead| ctx.groups.get(lead)) == Some(&ctx.group);
    let ends = above.is_some_and(here) && !below.is_some_and(here);
    let next = below.filter(|row| team_of(row).is_none() && row.lane == ctx.group);
    if ctx.own.is_none() {
        // A project's only measured card has no neighbour to mark its place: every boundary that is not inside
        // its project is the one it rests at.
        let alone = !above.is_some_and(here) && !below.is_some_and(here);
        let home = match (&ctx.origin.before, next) {
            (Some(before), Some(next)) => before == &next.key,
            (Some(_), None) => !known && (ends || alone),
            (None, Some(_)) => false,
            (None, None) => ends || alone,
        };
        return home.then(|| Stop { target: slot_only(ctx.origin.clone()), place: None });
    }
    if next.is_none() && !ends {
        return None;
    }
    let place = Place { before: next.map(|row| row.key.clone()), group: ctx.group.clone(), member: false };
    Some(Stop { target: DragTarget { slot: ctx.origin.clone(), leave: Some(true), ..DragTarget::default() }, place: Some(place) })
}

// The stop of a lifted card whose top edge is at `top`, over the drawn cards as measured with its gap wherever it
// shows. The cards rest as `rest_stack` has them, so the gap moving never changes the answer; the card passes a
// neighbour when its top crosses that one's middle. A boundary under a team's last member, or under a card that can
// lead, holds two stops: into the team above its line, out of every team below it.
pub fn stop_at(rows: &[DragRow], top: f64, ctx: &StopContext) -> Stop {
    let stack = rest_stack(rows, &ctx.dragged);
    let at = stack.iter().filter(|row| row.top + row.height / 2.0 < top).count();
    let above = at.checked_sub(1).and_then(|i| stack.get(i));
    let below = stack.get(at);
    let inner = above.and_then(|a| match team_of(a) {
        Some(lead) => team_stop(&stack, lead, below.filter(|b| b.lane == a.lane).map(|b| b.key.as_str()), ctx),
        None => team_stop(&stack, &a.key, below.filter(|b| team_of(b) == Some(a.key.as_str())).map(|b| b.key.as_str()), ctx),
    });
    let continues = match (above, below) {
        (Some(a), Some(b)) => team_of(b).is_some_and(|lead| lead == team_of(a).unwrap_or(&a.key)),
        _ => false,
    };
    let known = ctx.origin.before.as_ref().is_some_and(|before| stack.iter().any(|row| &row.key == before));
    let outer = if continues { None } else { outer_stop(above, below, known, ctx) };
    let stay = Stop { target: slot_only(ctx.origin.clone()), place: None };
    let Some(a) = above else { return outer.unwrap_or(stay) };
    let line = a.top + a.height;
    // Under a card with room below it (a heading, the list's end) its team is only joined close under it.
    let apart = below.is_none_or(|b| b.top - line > 1.0);
    let reach = line + a.height / 2.0;
    // The card's own place gets a band around the line, so bringing it back never reads as the other stop.
    let band = below.map_or(a.height / 8.0, |b| (a.height / 8.0).min((b.top + b.height / 2.0 - line) / 2.0));
    match (inner, outer) {
        (Some(inner), Some(outer)) => {
            let split = if inner == stay {
                line + band
            } else if outer == stay {
                line - band
            } else {
                line
            };
            if top < split { inner } else { outer }
        }
        (Some(inner), None) if !apart || top < reach => inner,
        (None, Some(outer)) => outer,
        _ => stay,
    }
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

    // lead 0..64, a 64..116, b 116..168, solo 168..232, plain 232..296, all in project `g`.
    fn drawn() -> Vec<DragRow> {
        let card = |key: &str, lane: &str, top: f64, height: f64| DragRow {
            key: key.into(),
            lane: lane.into(),
            kind: DragRowKind::Row,
            top,
            height,
        };
        vec![
            card("lead", "g", 0.0, 64.0),
            card("a", "team:lead", 64.0, 52.0),
            card("b", "team:lead", 116.0, 52.0),
            card("solo", "g", 168.0, 64.0),
            card("plain", "g", 232.0, 64.0),
        ]
    }

    fn context(dragged: &str, own: Option<&str>, before: Option<&str>) -> StopContext {
        let groups = ["lead", "solo", "plain"].into_iter().map(|key| (key.to_string(), "g".to_string())).collect();
        let joinable = [
            ("lead".to_string(), Joinable::Yes(true)),
            ("solo".to_string(), Joinable::Yes(true)),
            ("plain".to_string(), Joinable::No("only an agent can lead a team".into())),
        ]
        .into_iter()
        .filter(|(key, _)| key != dragged)
        .collect();
        StopContext {
            dragged: dragged.into(),
            origin: Slot { lane: own.map_or_else(|| "g".to_string(), team_lane), before: before.map(str::to_string) },
            own: own.map(str::to_string),
            group: "g".into(),
            groups,
            joinable,
            urgent: HashSet::new(),
        }
    }

    #[test]
    fn a_lifted_card_at_rest_stays_wherever_its_gap_shows() {
        let member = context("a", Some("lead"), Some("b"));
        assert_eq!(stop_at(&drawn(), 64.0, &member).place, None);
        let mut moved = drawn();
        moved[1].top = 116.0;
        moved[2].top = 64.0;
        assert_eq!(stop_at(&moved, 64.0, &member).place, None);
        let solo = context("solo", None, Some("plain"));
        let rest = stop_at(&drawn(), 168.0, &solo);
        assert_eq!((rest.place, rest.target.join), (None, None));
    }

    #[test]
    fn a_member_passes_its_neighbour_at_the_middle_and_leaves_below_the_team() {
        let ctx = context("a", Some("lead"), Some("b"));
        assert_eq!(stop_at(&drawn(), 89.0, &ctx).place, None);
        let last = stop_at(&drawn(), 91.0, &ctx);
        assert_eq!(last.target.slot, Slot { lane: "team:lead".into(), before: None });
        assert_eq!(last.place, Some(Place { before: Some("solo".into()), group: "g".into(), member: true }));
        let out = stop_at(&drawn(), 117.0, &ctx);
        assert_eq!(out.target.leave, Some(true));
        assert_eq!(out.place, Some(Place { before: Some("solo".into()), group: "g".into(), member: false }));
    }

    #[test]
    fn a_member_joins_another_agent_under_it_and_is_refused_by_a_plain_session() {
        let ctx = context("a", Some("lead"), Some("b"));
        let join = stop_at(&drawn(), 160.0, &ctx);
        assert_eq!(join.target.join.as_deref(), Some("solo"));
        assert_eq!(join.place, Some(Place { before: Some("plain".into()), group: "g".into(), member: true }));
        let root = stop_at(&drawn(), 185.0, &ctx);
        assert_eq!((root.target.leave, root.place.map(|p| p.before)), (Some(true), Some(Some("plain".into()))));
        let refused = stop_at(&drawn(), 230.0, &ctx);
        assert_eq!(refused.target.refusal.map(|r| r.key), Some("plain".into()));
        assert_eq!(refused.place, None);
        let end = stop_at(&drawn(), 250.0, &ctx);
        assert_eq!(end.place, Some(Place { before: None, group: "g".into(), member: false }));
    }

    #[test]
    fn an_agent_of_no_team_takes_a_place_among_a_teams_members() {
        let ctx = context("solo", None, Some("plain"));
        let between = stop_at(&drawn(), 100.0, &ctx);
        assert_eq!(between.target.join.as_deref(), Some("lead"));
        assert_eq!(between.target.slot, Slot { lane: "team:lead".into(), before: Some("b".into()) });
        let first = stop_at(&drawn(), 40.0, &ctx);
        assert_eq!(first.target.slot.before.as_deref(), Some("a"));
        let last = stop_at(&drawn(), 150.0, &ctx);
        assert_eq!(last.target.slot.before, None);
        assert_eq!(last.place, Some(Place { before: Some("plain".into()), group: "g".into(), member: true }));
        assert_eq!(stop_at(&drawn(), 10.0, &ctx).place, None);
    }

    fn card(key: &str, lane: &str, top: f64, height: f64) -> DragRow {
        DragRow { key: key.into(), lane: lane.into(), kind: DragRowKind::Row, top, height }
    }

    #[test]
    fn a_teams_last_member_brought_back_to_its_place_stays_and_leaves_only_well_below_it() {
        let only = vec![card("lead", "g", 0.0, 64.0), card("b", "team:lead", 64.0, 52.0)];
        let mut ctx = context("b", Some("lead"), None);
        let home = stop_at(&only, 64.0, &ctx);
        assert_eq!((home.target.leave, home.place), (None, None));
        assert_eq!(stop_at(&only, 70.0, &ctx).target.leave, None);
        assert_eq!(stop_at(&only, 58.0, &ctx).target.leave, None);
        assert_eq!(stop_at(&only, 90.0, &ctx).target.leave, Some(true));
        let shown = vec![card("lead", "g", 0.0, 64.0), card("solo", "g", 64.0, 64.0), card("b", "g", 128.0, 64.0)];
        assert_eq!(stop_at(&shown, 64.0, &ctx).target.leave, None, "with its gap shown out of the team it still comes home");

        ctx = context("b", Some("lead"), None);
        let tail = stop_at(&drawn(), 116.0, &ctx);
        assert_eq!((tail.target.leave, tail.place), (None, None), "the last of several members");
        assert_eq!(stop_at(&drawn(), 140.0, &ctx).target.leave, Some(true));
    }

    #[test]
    fn a_projects_only_card_keeps_its_place_under_another_projects_agent() {
        let rows = vec![card("lead", "g", 0.0, 64.0), card("b", "h", 120.0, 64.0)];
        let mut ctx = context("b", None, None);
        ctx.group = "h".into();
        ctx.origin = Slot { lane: "h".into(), before: None };
        ctx.groups.insert("b".into(), "h".into());
        let home = stop_at(&rows, 120.0, &ctx);
        assert_eq!((home.target.join, home.place), (None, None));
        assert_eq!(stop_at(&rows, 100.0, &ctx).target.join, None, "far under the other project's agent is no join");
        assert_eq!(stop_at(&rows, 300.0, &ctx).target.join, None);
        assert_eq!(stop_at(&rows, 40.0, &ctx).target.join.as_deref(), Some("lead"), "just under its middle is");

        let between = vec![card("lead", "g", 0.0, 64.0), card("b", "h", 120.0, 64.0), card("z", "z", 240.0, 64.0)];
        ctx.groups.insert("z".into(), "z".into());
        assert_eq!(stop_at(&between, 120.0, &ctx).target.join, None, "another project following changes nothing");
    }
}
