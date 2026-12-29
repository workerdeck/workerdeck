use wdffi::{DragFrame, FleetRetry, ListDrop, ListError, ListFacet, ListSortBy, ReasonChip, RowState, SessionList, StepFold};

fn session(id: &str, status: &str, extra: &str) -> String {
    format!(r#"{{"id":"{id}","status":"{status}","cwd":"/work/app","createdAt":1000,"lastSeq":4{extra}}}"#)
}

fn idle(id: &str, extra: &str) -> String {
    session(id, "idle", &format!(r#","pendingPermissionCount":0{extra}"#))
}

fn body(sessions: &[String]) -> String {
    format!(r#"{{"sessions":[{}]}}"#, sessions.join(","))
}

#[test]
fn a_rollup_becomes_display_rows() {
    let list = SessionList::new(None, None);
    let sessions = [
        session("aaaaaaaa1", "running", r#","pendingPermissionCount":0,"title":"Build","proseCount":3,"lastActivityAt":5000"#),
        session("bbbbbbbb2", "idle", r#","pendingPermissionCount":1"#),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    let rows: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).collect();
    let build = rows.iter().find(|r| r.session_id == "aaaaaaaa1").unwrap();
    assert_eq!(build.title, "Build");
    assert_eq!(build.state, RowState::Working);
    assert_eq!(build.engine, "claude");
    let waiting = rows.iter().find(|r| r.session_id == "bbbbbbbb2").unwrap();
    assert_eq!(waiting.title, "bbbbbbbb");
    assert_eq!(waiting.state, RowState::Attention);
    assert!(list.busy());
}

#[test]
fn an_agent_row_is_named_by_the_agent_not_its_session_title() {
    let list = SessionList::new(None, None);
    let lead = idle("s1", r#","title":"ok great, let's wrap up","agent":{"id":"L","name":"WD-Lead","leads":true}"#);
    list.set_host("h1".into(), "mac".into(), true, body(&[lead])).unwrap();
    let row = list.groups(0.0).into_iter().flat_map(|g| g.rows).next().unwrap();
    assert_eq!(row.agent.as_deref(), Some("WD-Lead"));
}

#[test]
fn a_row_names_its_model_by_the_gateways_name_then_the_id() {
    let list = SessionList::new(None, None);
    let named = idle("s1", r#","model":"claude-opus-5-5","modelName":"Opus 5.5 (1M)""#);
    let bare = idle("s2", r#","model":"claude-sonnet-5""#);
    list.set_host("h1".into(), "mac".into(), true, body(&[named, bare])).unwrap();
    let rows: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).collect();
    let label = |id: &str| rows.iter().find(|r| r.session_id == id).and_then(|r| r.model_label.clone());
    assert_eq!(label("s1").as_deref(), Some("Opus 5.5 (1M)"));
    assert_eq!(label("s2").as_deref(), Some("Sonnet 5"));
}

#[test]
fn a_row_carries_its_model_badge_and_card_status() {
    let list = SessionList::new(None, None);
    let labelled =
        idle("s1", r#","model":"gpt-6.1-sol","modelName":"GPT-6.1 Sol","statusLabel":{"text":"Porting","emoji":"🦀","setAt":1}"#);
    let titled = idle("s2", r#","model":"claude-opus-5-5","title":"  Fix the list  ""#);
    let starting = session("s3", "starting", r#","pendingPermissionCount":0"#);
    list.set_host("h1".into(), "mac".into(), true, body(&[labelled, titled, starting])).unwrap();
    let rows: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).collect();
    let row = |id: &str| rows.iter().find(|r| r.session_id == id).unwrap();
    let badge = row("s1").model_badge.clone().unwrap();
    assert_eq!((badge.letter.as_str(), badge.version.as_deref()), ("S", Some("6.1")));
    assert_eq!((row("s1").card_status.as_str(), row("s1").card_status_is_label), ("Porting", true));
    assert_eq!(row("s2").model_badge.as_ref().map(|b| b.letter.as_str()), Some("O"));
    assert_eq!((row("s2").card_status.as_str(), row("s2").card_status_is_label), ("Fix the list", false));
    assert_eq!(row("s3").card_status, "Starting…");
    assert!(row("s3").model_badge.is_none());
}

#[test]
fn a_mark_counts_a_members_prose_after_it_as_unseen() {
    let list = SessionList::new(None, None);
    let member = |n: u32| idle("s1", &format!(r#","proseCount":{n},"agent":{{"id":"a1","name":"Docs","lead":"Lead"}}"#));
    let solo = |n: u32| idle("s2", &format!(r#","proseCount":{n}"#));
    list.set_host("h1".into(), "mac".into(), true, body(&[member(2), solo(2)])).unwrap();
    assert_eq!(list.unseen_total(), 0);
    assert!(list.mark_seen("h1".into(), "s1".into(), 10_000.0));
    assert!(list.mark_seen("h1".into(), "s2".into(), 10_000.0));
    list.set_host("h1".into(), "mac".into(), true, body(&[member(5), solo(9)])).unwrap();
    assert_eq!(list.unseen_total(), 3);
    let restored = SessionList::new(Some(list.config_json()), Some(list.marks_json()));
    restored.set_host("h1".into(), "mac".into(), true, body(&[member(5), solo(9)])).unwrap();
    assert_eq!(restored.unseen_total(), 3);
}

#[test]
fn html_from_a_wrong_key_keeps_the_last_reading() {
    let list = SessionList::new(None, None);
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("s1", "")])).unwrap();
    let err = list.set_host("h1".into(), "mac".into(), true, "<!doctype html>".into());
    assert!(matches!(err, Err(ListError::NotASessionList)));
    assert_eq!(list.groups(0.0).iter().map(|g| g.rows.len()).sum::<usize>(), 1);
}

#[test]
fn a_toggled_group_stays_collapsed_across_a_restore() {
    let list = SessionList::new(None, None);
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("s1", "")])).unwrap();
    let key = list.groups(0.0)[0].key.clone();
    list.toggle_group(key.clone());
    let restored = SessionList::new(Some(list.config_json()), None);
    restored.set_host("h1".into(), "mac".into(), true, body(&[idle("s1", "")])).unwrap();
    assert!(restored.groups(0.0).iter().find(|g| g.key == key).unwrap().collapsed);
}

#[test]
fn a_folded_group_still_hands_over_the_sessions_that_need_a_person() {
    let list = SessionList::new(None, None);
    let waiting = session("w1", "idle", r#","pendingPermissionCount":1"#);
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("s1", ""), waiting])).unwrap();
    let key = list.groups(0.0)[0].key.clone();
    assert!(list.groups(0.0)[0].folded.is_empty(), "an open group hands over no folded rows");
    list.toggle_group(key);
    let group = list.groups(0.0).remove(0);
    assert!(group.collapsed);
    let folded: Vec<_> = group.folded.iter().map(|r| r.session_id.as_str()).collect();
    assert_eq!(folded, ["w1"]);
}

#[test]
fn a_session_of_another_shape_is_skipped_and_counted() {
    let list = SessionList::new(None, None);
    let partial = idle("old", r#","capabilities":{"interactiveApprovals":true}"#);
    let skipped = list.set_host("h1".into(), "mac".into(), true, body(&[partial, r#"{"id":"broken"}"#.into(), idle("s2", "")])).unwrap();
    assert_eq!(skipped, 2);
    let ids: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).map(|r| r.session_id).collect();
    assert_eq!(ids, ["s2"]);
}

#[test]
fn values_from_a_newer_gateway_read_as_unknown() {
    let list = SessionList::new(None, None);
    let newer = session(
        "new",
        "hibernating",
        r#","pendingPermissionCount":0,"engine":"gemini","permissionMode":"yolo","subagents":[{"toolUseId":"t","status":"paused","startedAt":1,"toolCount":0}]"#,
    );
    list.set_host("h1".into(), "mac".into(), true, body(&[newer])).unwrap();
    let rows: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).collect();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].engine, "unknown");
}

#[test]
fn auto_shows_members_that_need_a_person_first_then_busy_and_selected_ones_and_trays_the_rest() {
    let list = SessionList::new(None, None);
    let agent = |id: &str, lead: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{lead}}}"#);
    let member = |id: &str, order: u32| agent(id, &format!(r#","lead":"L","order":{order}"#));
    let sessions = [
        idle("lead", &agent("L", "")),
        session("busy", "running", &format!(r#","pendingPermissionCount":0{}"#, member("M1", 1))),
        idle("quiet", &member("M2", 2)),
        session(
            "failed",
            "closed",
            &format!(r#","pendingPermissionCount":0,"failure":{{"message":"engine exited","at":1}}{}"#, member("M3", 3)),
        ),
        idle("blocked", &format!(r#","statusLabel":{{"text":"Need the key","waitingOn":"human","setAt":1}}{}"#, member("M4", 4))),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    let rows = |list: &SessionList| list.groups(0.0).into_iter().flat_map(|g| g.rows).collect::<Vec<_>>();
    let drawn = rows(&list);
    let ids: Vec<_> = drawn.iter().map(|r| r.session_id.as_str()).collect();
    assert_eq!(ids, ["lead", "failed", "blocked", "busy"]);
    let lead = drawn.iter().find(|r| r.session_id == "lead").unwrap();
    assert_eq!(lead.tray.iter().map(|t| t.session_id.as_str()).collect::<Vec<_>>(), ["quiet"]);
    assert!(!lead.team_expanded && !lead.needs_you);
    assert_eq!(lead.team_attention, 2);
    assert_eq!(lead.team_summary.as_deref(), Some("2 need you \u{00B7} 1 working \u{00B7} 1 idle"));
    let failed = drawn.iter().find(|r| r.session_id == "failed").unwrap();
    assert!(failed.needs_you);
    assert_eq!(failed.reasons, [ReasonChip { label: "Failed".into(), title: "engine exited".into(), danger: true }]);
    let blocked = drawn.iter().find(|r| r.session_id == "blocked").unwrap();
    assert_eq!(blocked.reasons[0].title, "Waiting on you: Need the key");

    list.select("h1".into(), "quiet".into());
    let drawn = rows(&list);
    assert!(drawn.iter().any(|r| r.session_id == "quiet" && r.selected));
    assert!(drawn.iter().filter(|r| r.selected).count() == 1);

    list.toggle_team("h1".into(), "lead".into());
    let drawn = rows(&list);
    assert!(drawn.iter().any(|r| r.session_id == "busy"));
    assert!(drawn.iter().find(|r| r.session_id == "lead").unwrap().team_expanded);
}

#[test]
fn a_leads_fleet_lists_members_that_need_a_person_whatever_the_filters() {
    let list = SessionList::new(None, None);
    let member = |id: &str, order: u32| format!(r#","agent":{{"id":"{id}","name":"{id}","lead":"L","order":{order}}}"#);
    let sessions = [
        idle("lead", r#","agent":{"id":"L","name":"Lead","leads":true}"#),
        session("busy", "running", &format!(r#","pendingPermissionCount":0{}"#, member("M1", 1))),
        session(
            "unstarted",
            "closed",
            &format!(
                r#","pendingPermissionCount":0,"failure":{{"message":"could not start","at":1,"conversation":3,"start":true}}{}"#,
                member("M2", 2)
            ),
        ),
        idle("asking", &format!(r#","pendingPermissionCount":2{}"#, member("M3", 3))),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    list.set_search("nothing matches this".into());
    let fleet = list.fleet("h1".into(), "lead".into());
    assert_eq!(fleet.iter().map(|m| m.session_id.as_str()).collect::<Vec<_>>(), ["unstarted", "asking"]);
    assert_eq!(
        (fleet[0].name.as_str(), fleet[0].text.as_str(), fleet[0].retry.clone()),
        ("M2", "could not start", Some(FleetRetry { n: 3, at: 1 }))
    );
    assert!(fleet[0].reasons[0].danger && fleet[0].face.is_some());
    assert_eq!((fleet[1].text.as_str(), fleet[1].retry.clone()), ("2 approvals waiting", None));
    assert!(list.fleet("h1".into(), "busy".into()).is_empty());
    assert!(list.may_lead("h1".into(), "lead".into()) && list.may_lead("h1".into(), "unread".into()));
    assert!(!list.may_lead("h1".into(), "busy".into()));
}

#[test]
fn a_search_reports_the_subset_and_clearing_shows_all() {
    let list = SessionList::new(None, None);
    let sessions = [idle("s1", r#","title":"Alpha""#), idle("s2", r#","title":"Beta""#)];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    assert!(list.subset().is_none());
    list.set_search("alpha".into());
    let subset = list.subset().unwrap();
    assert_eq!((subset.shown, subset.total), (1, 2));
    assert_eq!(subset.causes, ["search"]);
    list.clear_filters();
    assert!(list.subset().is_none());
    assert_eq!(list.adapters(), ["claude"]);
    assert_eq!(list.projects().len(), 1);
}

#[test]
fn a_config_set_whole_is_normalized_and_kept() {
    let list = SessionList::new(None, None);
    list.set_config_json(r#"{"groupBy":"state","sortBy":"gateway","adapters":["codex"],"search":"x"}"#.into());
    let stored: serde_json::Value = serde_json::from_str(&list.config_json()).unwrap();
    assert_eq!((stored.get("groupBy"), &stored["sortBy"]), (None, &serde_json::json!("recent")));
    assert_eq!(stored["adapters"], serde_json::json!(["codex"]));
    list.set_config_json("not json".into());
    let stored: serde_json::Value = serde_json::from_str(&list.config_json()).unwrap();
    assert_eq!(stored["search"], "");
}

#[test]
fn a_lead_pulled_in_by_a_filter_is_a_context_row() {
    let list = SessionList::new(None, None);
    let sessions = [
        idle("lead", r#","title":"Lead","agent":{"id":"L","name":"Lead","leads":true}"#),
        session("m", "running", r#","pendingPermissionCount":0,"title":"Worker","agent":{"id":"M","name":"Worker","lead":"L"}"#),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    list.set_search("worker".into());
    let rows: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).collect();
    let lead = rows.iter().find(|r| r.session_id == "lead").unwrap();
    assert!(lead.context);
    assert_eq!(lead.team_state, Some(RowState::Working));
    assert_eq!(list.team_members("h1".into(), "lead".into()), ["M"]);
}

#[test]
fn a_session_screen_mark_keeps_rows_for_the_catch_up_seam() {
    let list = SessionList::new(None, None);
    assert!(list.since("h1".into(), "s1".into()).is_none());
    assert!(list.mark("h1".into(), "s1".into(), Some(40), Some(1), Some(5), Some(2), 1_000.0));
    let mark = list.since("h1".into(), "s1".into()).unwrap();
    assert_eq!((mark.item_count, mark.conversation, mark.seen_at), (40, Some(1), 1_000.0));
    assert!(!list.mark("h1".into(), "s1".into(), Some(30), Some(1), Some(5), Some(2), 2_000.0));
}

#[test]
fn a_mark_after_a_cut_keeps_the_new_conversations_count() {
    let list = SessionList::new(None, None);
    assert!(list.mark("h1".into(), "s1".into(), Some(200), Some(1), Some(400), Some(100), 1_000.0));
    assert!(list.mark("h1".into(), "s1".into(), Some(5), Some(2), Some(410), Some(102), 2_000.0));
    let late = format!(r#"{{"session":{}}}"#, idle("s1", r#","conversation":2,"activityCount":411,"proseCount":103"#));
    assert!(!list.mark_session("h1".into(), "s1".into(), Some(200), Some(1), late, 3_000.0));
    let mark = list.since("h1".into(), "s1".into()).unwrap();
    assert_eq!((mark.item_count, mark.conversation), (5, Some(2)));
}

#[test]
fn leaving_after_an_unseen_cut_marks_none_of_the_next_conversations_prose() {
    let list = SessionList::new(None, None);
    let before = format!(r#"{{"sessions":[{}]}}"#, idle("s1", r#","conversation":1,"proseCount":10"#));
    list.set_host("h1".into(), "mac".into(), true, before).unwrap();
    assert!(list.mark("h1".into(), "s1".into(), Some(20), Some(1), Some(30), Some(10), 1_000.0));
    let after = format!(r#"{{"session":{}}}"#, idle("s1", r#","conversation":2,"activityCount":50,"proseCount":14"#));
    list.mark_session("h1".into(), "s1".into(), Some(22), Some(1), after, 2_000.0);
    let mark: serde_json::Value = serde_json::from_str(&list.marks_json()).unwrap();
    assert_eq!((mark["h1:s1"]["prose"].as_f64(), mark["h1:s1"]["activity"].as_f64()), (Some(10.0), Some(30.0)));
    assert_eq!(list.since("h1".into(), "s1".into()).unwrap().item_count, 22);
}

#[test]
fn team_leads_name_the_agents_a_row_could_join() {
    let list = SessionList::new(None, None);
    let sessions = [
        idle("plain", ""),
        idle("solo", r#","agent":{"id":"S","name":"Solo"}"#),
        idle("lead", r#","agent":{"id":"L","name":"Lead","leads":true}"#),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    assert!(list.team_leads("h1".into(), "plain".into()).is_empty());
    let leads = list.team_leads("h1".into(), "solo".into());
    assert_eq!(leads.len(), 1);
    assert_eq!((leads[0].session_id.as_str(), leads[0].agent_id.as_str(), leads[0].name.as_str()), ("lead", "L", "Lead"));
}

fn steps_of(list: &SessionList) -> usize {
    list.groups(0.0).into_iter().flat_map(|g| g.rows).flat_map(|r| r.chips).map(|c| c.count as usize).sum()
}

#[test]
fn a_chip_unfolds_its_kind_under_the_card() {
    let agents = r#","pendingPermissionCount":0,"subagents":[{"toolUseId":"a","agentType":"Explore","description":"d","status":"running","startedAt":0,"toolCount":1}]"#;
    let list = SessionList::new(None, None);
    list.set_host("h1".into(), "mac".into(), true, body(&[session("s1", "running", agents)])).unwrap();
    let row = |list: &SessionList| list.groups(0.0).into_iter().flat_map(|g| g.rows).next().unwrap();
    let folded = row(&list);
    assert_eq!((folded.steps.len(), folded.chips.len()), (0, 1));
    assert_eq!((folded.chips[0].kind, folded.chips[0].running, folded.chips[0].open), (StepFold::Agent, 1, false));
    list.toggle_steps("h1".into(), "s1".into(), StepFold::Agent);
    let open = row(&list);
    assert_eq!((open.steps.len(), open.chips[0].open), (1, true));
    assert!(list.config_json().contains(r#""expandedSteps":{"h1:s1":["agent"]}"#));
}

#[test]
fn headings_reorder_by_drop_and_reset() {
    let list = SessionList::new(None, None);
    let other = r#","project":{"name":"other","root":"/work/other"}"#;
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("w", ""), idle("i", other)])).unwrap();
    let keys = |list: &SessionList| list.groups(0.0).into_iter().map(|g| g.key).collect::<Vec<_>>();
    let before = keys(&list);
    assert_eq!(before, ["h1:/work/app", "h1:/work/other"]);
    assert!(list.groups(0.0).iter().all(|g| g.reorderable));
    list.move_group(before[0].clone(), before[1].clone());
    assert_eq!(keys(&list), vec![before[1].clone(), before[0].clone()]);
    assert!(list.group_order_customized());
    list.move_group(before[0].clone(), before[1].clone());
    assert_eq!(keys(&list), before);
    list.reset_group_order();
    assert_eq!(keys(&list), before);
}

#[test]
fn the_filter_menu_drives_the_list_directly() {
    let agents = r#","subagents":[{"toolUseId":"a","agentType":"Explore","description":"d","status":"done","startedAt":0,"toolCount":1},{"toolUseId":"b","agentType":"Explore","description":"d","status":"running","startedAt":0,"toolCount":1}]"#;
    let stored = r#"{"groupBy":"state","subagents":"none","shells":"all","tasks":"none"}"#;
    let list = SessionList::new(Some(stored.into()), None);
    list.set_host("h1".into(), "mac".into(), true, body(&[session("s1", "running", &format!(r#","pendingPermissionCount":0{agents}"#))]))
        .unwrap();
    assert!(!list.filter().engaged);
    assert_eq!(steps_of(&list), 1);
    assert!(!list.config_json().contains("subagents"));
    list.toggle_state(RowState::Idle);
    assert!(list.groups(0.0).iter().all(|g| g.rows.is_empty()));
    list.toggle_state(RowState::Idle);
    list.toggle_facet(ListFacet::Adapter, "codex".into());
    assert_eq!(list.filter().adapters, ["codex"]);
    list.toggle_facet(ListFacet::Adapter, "codex".into());
    list.set_sort_by(ListSortBy::Name);
    let filter = list.filter();
    assert_eq!((filter.sort_by, filter.adapters.len()), (ListSortBy::Name, 0));
    assert!(!list.config_json().contains("groupBy"));
}

#[test]
fn a_new_agent_seed_waits_for_the_meta_and_lists_leads_first() {
    let list = SessionList::new(None, None);
    let solo = idle("s1", r#","agent":{"id":"a1","name":"Solo"}"#);
    let lead = idle("s2", r#","agent":{"id":"a2","name":"Lead","leads":true}"#);
    let member = idle("s3", r#","agent":{"id":"a3","name":"Member","lead":"a2"}"#);
    list.set_host("h1".into(), "mac".into(), true, body(&[solo, lead, member])).unwrap();
    assert!(list.agent_seed("h1".into(), None).is_none());
    assert!(!list.set_meta("h1".into(), "<html>".into()));
    assert!(list.agent_seed("h1".into(), None).is_none());
    assert!(list.set_meta("h1".into(), r#"{"protocolVersion":1}"#.into()));
    let seed = list.agent_seed("h1".into(), Some("s1".into())).unwrap();
    let names: Vec<_> = seed.leads.iter().map(|l| l.name.as_str()).collect();
    assert_eq!(names, ["Lead", "Solo"]);
    assert_eq!(seed.lead.as_deref(), Some("a1"));
    list.remove_host("h1".into());
    assert!(list.agent_seed("h1".into(), None).is_none());
}

#[test]
fn a_row_carries_its_conversation_and_every_live_session_offers_a_cut() {
    let list = SessionList::new(None, None);
    let named = r#","agent":{"id":"c","name":"WD-Test"},"conversation":3,"sdkSessionId":"sdk""#;
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("c", named), idle("p", "")])).unwrap();
    let rows: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).collect();
    let agent = rows.iter().find(|r| r.session_id == "c").unwrap();
    assert_eq!(agent.conversation, 3);
    assert_eq!(agent.agent_detail.as_deref(), Some("conversation 3"));
    assert!(agent.can_new_conversation && agent.new_conversation_blocked.is_none());
    let plain = rows.iter().find(|r| r.session_id == "p").unwrap();
    assert_eq!(plain.conversation, 1);
    assert_eq!(plain.new_conversation_blocked.as_deref(), Some("This conversation is still new"));
    assert_eq!(wdffi::address_of("c".into(), Some(3), Some(agent.conversation)).conversation, None);
    assert_eq!(wdffi::address_of("c".into(), Some(2), Some(agent.conversation)).conversation, Some(2));
}

#[test]
fn a_member_takes_a_place_in_its_team_and_an_agent_of_no_team_takes_one_in_another() {
    let list = SessionList::new(Some(r#"{"groupBy":"none"}"#.into()), None);
    let agent = |id: &str, lead: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{lead}}}"#);
    let member = |id: &str, order: u32| agent(id, &format!(r#","lead":"L","order":{order}"#));
    let sessions = [
        idle("lead", &agent("L", "")),
        idle("a", &member("A", 0)),
        idle("b", &member("B", 1)),
        idle("c", &member("C", 2)),
        idle("solo", &agent("S", "")),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    list.toggle_team("h1".into(), "lead".into());
    let frame = |key: &str, top: f64| DragFrame { key: format!("h1:{key}"), top, height: 40.0 };

    let drawn = || list.groups(0.0).into_iter().flat_map(|g| g.rows).map(|r| r.session_id).collect::<Vec<_>>();
    let before = drawn();
    list.begin_drag("h1:a".into());
    assert_eq!(drawn(), before, "a lifted card changes no row of the core's");
    let frames = vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("c", 120.0), frame("solo", 160.0)];
    let rest = list.drag_move(frames.clone(), 40.0).unwrap();
    assert_eq!((rest.before.as_deref(), rest.gap), (Some("h1:b"), false), "where it rests it shows no gap");
    let target = list.drag_move(frames.clone(), 110.0).unwrap();
    assert_eq!((target.lane.as_str(), target.before.as_deref()), ("team:h1:lead", None));
    assert_eq!((target.gap, target.gap_before.as_deref(), target.gap_member), (true, Some("h1:solo"), true));
    let shown = vec![frame("lead", 0.0), frame("b", 40.0), frame("c", 80.0), frame("a", 120.0), frame("solo", 160.0)];
    assert_eq!(list.drag_move(shown, 110.0).unwrap(), target, "the gap showing there changes no answer");
    let ListDrop::Team { lead_agent_id, order, siblings, .. } = list.end_drag(true) else { panic!("no team move") };
    assert_eq!((lead_agent_id.as_str(), order), ("L", 2.0));
    assert_eq!(siblings.iter().map(|s| (s.agent_id.as_str(), s.order)).collect::<Vec<_>>(), [("B", 0.0), ("C", 1.0)]);

    list.begin_drag("h1:solo".into());
    let target = list.drag_move(frames, 50.0).unwrap();
    assert_eq!((target.join.as_deref(), target.before.as_deref()), (Some("h1:lead"), Some("h1:a")));
    assert_eq!((target.gap_before.as_deref(), target.gap_member), (Some("h1:a"), true));
    let ListDrop::Team { order, siblings, .. } = list.end_drag(true) else { panic!("no join") };
    assert_eq!((order, siblings.len()), (0.0, 3), "a join lands at the place its gap showed");
}

#[test]
fn an_agent_of_no_team_joins_the_agent_it_is_dropped_under_and_a_plain_session_is_refused() {
    let list = SessionList::new(Some(r#"{"groupBy":"none"}"#.into()), None);
    let sessions =
        [idle("solo", r#","agent":{"id":"S","name":"S"}"#), idle("other", r#","agent":{"id":"O","name":"O"}"#), idle("plain", "")];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    let frame = |key: &str, top: f64| DragFrame { key: format!("h1:{key}"), top, height: 40.0 };
    let frames = || vec![frame("solo", 0.0), frame("other", 40.0), frame("plain", 80.0)];
    list.begin_drag("h1:plain".into());
    assert_eq!(list.drag_move(frames(), 50.0).unwrap().refusal.as_deref(), Some("Only an agent can join a team"));
    list.end_drag(false);
    list.begin_drag("h1:other".into());
    let rest = list.drag_move(frames(), 40.0).unwrap();
    assert_eq!((rest.join, rest.gap), (None, false));
    let target = list.drag_move(frames(), 30.0).unwrap();
    assert_eq!((target.join.as_deref(), target.gap_before.as_deref(), target.gap_member), (Some("h1:solo"), Some("h1:plain"), true));
    assert!(matches!(list.end_drag(true), ListDrop::Team { order: 0.0, .. }));
}

#[test]
fn a_top_level_card_never_reorders() {
    let list = SessionList::new(Some(r#"{"groupBy":"custom","customGroups":[{"id":"g","name":"G","members":[]}]}"#.into()), None);
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("a", ""), idle("b", "")])).unwrap();
    let groups = list.groups(0.0);
    assert_eq!(groups.iter().map(|g| g.label.clone().unwrap_or_default()).collect::<Vec<_>>(), ["App"]);
    assert!(!list.config_json().contains("customGroups"));
    list.begin_drag("h1:b".into());
    let frames = vec![DragFrame { key: "h1:a".into(), top: 0.0, height: 40.0 }, DragFrame { key: "h1:b".into(), top: 40.0, height: 40.0 }];
    assert!(!list.drag_move(frames, 2.0).unwrap().gap);
    assert!(matches!(list.end_drag(true), ListDrop::Nothing));
}

#[test]
fn a_registered_project_without_agents_draws_an_empty_heading() {
    let list = SessionList::new(None, None);
    let projects = r#"[{"root":"/work/app","name":"App"},{"root":"/work/empty","name":"Empty","icon":{"type":"glyph","name":"rocket"}},{"root":"/work/gone","name":"Gone","missing":true}]"#;
    let sessions = idle("aaaaaaaa1", r#","agent":{"id":"a1","name":"Astra"}"#);
    list.set_host("h1".into(), "mac".into(), true, format!(r#"{{"sessions":[{sessions}],"projects":{projects}}}"#)).unwrap();
    let groups = list.groups(0.0);
    let empty = groups.iter().find(|g| g.key == "h1:/work/empty").expect("empty heading");
    assert_eq!(empty.label.as_deref(), Some("Empty"));
    assert_eq!(empty.cwd.as_deref(), Some("/work/empty"));
    assert_eq!(empty.project_glyph.as_deref(), Some("rocket"));
    assert_eq!(empty.sessions, 0);
    assert!(empty.rows.is_empty());
    assert!(!empty.missing);
    assert!(groups.iter().find(|g| g.key == "h1:/work/gone").expect("missing heading").missing);
    assert_eq!(groups.iter().filter(|g| g.key == "h1:/work/app").count(), 1);
}

#[test]
fn remote_cards_are_display_only_and_drop_when_the_report_clears() {
    let list = SessionList::new(None, None);
    let lead = idle("a", r#","agent":{"id":"lead","name":"Lead","leads":true}"#);
    list.set_host("mac".into(), "Mac".into(), true, body(&[lead])).unwrap();
    let pairs = r#"{"gatewayId":"mac-id","pairs":[]}"#;
    let rows = r#"{"rows":[{"gatewayId":"far","gateway":"Linux","online":false,"unpaired":true,
        "agent":{"id":"far:b","name":"B","lead":"lead"},"session":{"id":"far:s","cwd":"/away","status":"running","pendingPermissionCount":1}}]}"#;
    list.set_mesh("mac".into(), Some(pairs.into()), Some(rows.into()));
    let groups = list.groups(0.0);
    assert!(groups[0].rows[0].actionable);
    assert!(groups[0].rows[0].tray[0].remote);
    list.toggle_team("mac".into(), "a".into());
    let groups = list.groups(0.0);
    let remote = &groups[0].rows[1];
    assert!(!remote.actionable);
    assert_eq!(remote.remote_gateway.as_deref(), Some("Linux"));
    assert_eq!(remote.remote_status.as_deref(), Some("Unavailable"));
    assert_eq!(remote.detail_tone, "quiet");
    list.set_mesh("mac".into(), None, None);
    assert_eq!(list.groups(0.0)[0].rows.len(), 1);
}

#[test]
fn a_place_among_the_members_drawn_first_is_never_offered_to_one_that_is_not_and_the_drop_saves_what_the_gap_showed() {
    let list = SessionList::new(Some(r#"{"groupBy":"none"}"#.into()), None);
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let member = |id: &str, order: u32| agent(id, &format!(r#","lead":"L","order":{order}"#));
    let waits = |id: &str, extra: &str| session(id, "idle", &format!(r#","pendingPermissionCount":1{extra}"#));
    let sessions = [
        idle("lead", &agent("L", r#","leads":true"#)),
        idle("a", &member("A", 0)),
        waits("b", &member("B", 1)),
        idle("c", &member("C", 2)),
        waits("d", &member("D", 3)),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    list.toggle_team("h1".into(), "lead".into());
    let drawn: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).map(|r| r.session_id).collect();
    assert_eq!(drawn, ["lead", "b", "d", "a", "c"], "the members that need a person draw first");
    let frame = |key: &str, top: f64| DragFrame { key: format!("h1:{key}"), top, height: 40.0 };
    let frames = || vec![frame("lead", 0.0), frame("b", 40.0), frame("d", 80.0), frame("a", 120.0), frame("c", 160.0)];
    let moved = |drop: ListDrop| match drop {
        ListDrop::Team { order, siblings, .. } => (order, siblings.into_iter().map(|s| (s.agent_id, s.order)).collect::<Vec<_>>()),
        other => panic!("no team move: {other:?}"),
    };

    list.begin_drag("h1:c".into());
    let top = list.drag_move(frames(), 45.0).unwrap();
    assert_eq!(top.before.as_deref(), Some("h1:a"), "above the waiting members, the gap is the first place C can show");
    assert_eq!(top.gap_before.as_deref(), Some("h1:a"));
    assert_eq!(moved(list.end_drag(true)), (0.0, vec![("A".into(), 1.0), ("B".into(), 2.0)]), "C is stored first, so it draws above A");

    list.begin_drag("h1:b".into());
    let last = list.drag_move(frames(), 110.0).unwrap();
    assert_eq!(last.before.as_deref(), Some("h1:a"), "below D is the last place B can show");
    assert_eq!(moved(list.end_drag(true)), (3.0, vec![("C".into(), 1.0), ("D".into(), 2.0)]), "B is stored after D, the last of its kind");

    list.begin_drag("h1:b".into());
    let low = list.drag_move(frames(), 150.0).unwrap();
    assert_eq!(low.before.as_deref(), Some("h1:a"), "the team's end is not a place B can show: the gap stays under D");
    assert!(list.drag_move(frames(), 170.0).unwrap().leave, "under the team's last member it is out");
    list.end_drag(false);

    list.begin_drag("h1:d".into());
    let own = list.drag_move(frames(), 150.0).unwrap();
    assert_eq!((own.before.as_deref(), own.gap), (Some("h1:a"), false));
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "D already draws last of its kind: nothing to save");
}

#[test]
fn under_its_lead_with_no_other_member_measured_a_member_stays() {
    let (list, frame) = team_of_three();
    list.begin_drag("h1:a".into());
    let stays = list.drag_move(vec![frame("lead", 0.0), frame("solo", 400.0)], 35.0).unwrap();
    assert_eq!((stays.before.as_deref(), stays.gap, stays.leave), (Some("h1:b"), false, false));
    assert!(matches!(list.end_drag(true), ListDrop::Nothing));
}

#[test]
fn a_team_whose_lead_is_not_measured_still_places_its_member_among_the_members_that_are() {
    let (list, frame) = team_of_three();
    let window = || vec![frame("a", 40.0), frame("b", 80.0), frame("other", 140.0)];
    list.begin_drag("h1:a".into());
    let under = list.drag_move(window(), 70.0).unwrap();
    assert_eq!((under.lane.as_str(), under.before.as_deref(), under.leave, under.refusal), ("team:h1:lead", None, false, None));
    assert_eq!((under.gap_before.as_deref(), under.gap_member), (Some("h1:other"), true));
    assert!(matches!(list.end_drag(true), ListDrop::Team { order: 1.0, .. }));
    list.begin_drag("h1:a".into());
    let out = list.drag_move(window(), 90.0).unwrap();
    assert_eq!((out.leave, out.gap_before.as_deref(), out.gap_member), (true, Some("h1:other"), false));
    list.end_drag(false);
}

fn team_of_three() -> (std::sync::Arc<SessionList>, impl Fn(&str, f64) -> DragFrame) {
    let list = SessionList::new(Some(r#"{"groupBy":"none"}"#.into()), None);
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let sessions = [
        idle("lead", &agent("L", r#","leads":true"#)),
        idle("a", &agent("A", r#","lead":"L","order":0"#)),
        idle("b", &agent("B", r#","lead":"L","order":1"#)),
        idle("other", &agent("O", r#","leads":true"#)),
        idle("o1", &agent("O1", r#","lead":"O","order":0"#)),
        idle("solo", &agent("S", "")),
        idle("plain", ""),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&sessions)).unwrap();
    list.toggle_team("h1".into(), "lead".into());
    (list, |key: &str, top: f64| DragFrame { key: format!("h1:{key}"), top, height: 40.0 })
}

#[test]
fn a_member_dropped_under_another_lead_transfers_and_a_refused_stop_is_never_a_leave() {
    let (list, frame) = team_of_three();
    let frames =
        || vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 160.0), frame("plain", 200.0)];
    list.begin_drag("h1:a".into());
    let onto = list.drag_move(frames(), 110.0).unwrap();
    assert_eq!((onto.join.as_deref(), onto.leave, onto.refusal), (Some("h1:other"), false, None));
    let ListDrop::Team { lead_agent_id, order, siblings, .. } = list.end_drag(true) else { panic!("no transfer") };
    assert_eq!((lead_agent_id.as_str(), order), ("O", 1.0));
    assert!(siblings.is_empty());

    list.begin_drag("h1:a".into());
    let plain = list.drag_move(frames(), 190.0).unwrap();
    assert_eq!((plain.join, plain.leave, plain.gap, plain.refusal.as_deref()), (None, false, false, Some("Only an agent can lead a team")));
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "a refused drop asks for nothing, never a leave");

    list.begin_drag("h1:a".into());
    assert_eq!(list.drag_move(frames(), 150.0).unwrap().join.as_deref(), Some("h1:solo"));
    let out = list.drag_move(frames(), 125.0).unwrap();
    assert_eq!(
        (out.leave, out.gap_before.as_deref(), out.gap_member),
        (true, Some("h1:solo"), false),
        "below another agent's line it is out of every team"
    );
    assert!(matches!(list.end_drag(true), ListDrop::Leave));
}

#[test]
fn a_drop_is_judged_again_when_it_lands() {
    let (list, frame) = team_of_three();
    let frames = vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 160.0)];
    list.begin_drag("h1:a".into());
    assert_eq!(list.drag_move(frames.clone(), 150.0).unwrap().join.as_deref(), Some("h1:solo"));
    let joined = idle("solo", r#","agent":{"id":"S","name":"S","lead":"O","order":1}"#);
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let now = [
        idle("lead", &agent("L", r#","leads":true"#)),
        idle("a", &agent("A", r#","lead":"L","order":0"#)),
        idle("other", &agent("O", r#","leads":true"#)),
        joined,
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&now)).unwrap();
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "the agent it aimed at joined a team meanwhile");

    list.begin_drag("h1:a".into());
    assert_eq!(list.drag_move(frames.clone(), 110.0).unwrap().join.as_deref(), Some("h1:other"));
    assert_eq!(list.drag_move(Vec::new(), 110.0), None);
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "a reading with no frames leaves no target behind");
}

#[test]
fn a_gateway_the_app_cannot_write_to_is_refused_and_remote_siblings_count_without_a_write() {
    let list = SessionList::new(Some(r#"{"groupBy":"none"}"#.into()), None);
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let mac = [
        idle("lead", &agent("L", r#","leads":true"#)),
        idle("a", &agent("A", r#","lead":"L","order":0"#)),
        idle("b", &agent("B", r#","lead":"L","order":2"#)),
        idle("away", &agent("W", r#","lead":"far:FL","order":0"#)),
    ];
    list.set_host("mac".into(), "Mac".into(), true, body(&mac)).unwrap();
    list.set_host("win".into(), "Win".into(), false, body(&[idle("wl", &agent("WL", r#","leads":true"#))])).unwrap();
    let pairs = r#"{"gatewayId":"mac-id","pairs":[{"gatewayId":"far","name":"Linux"}]}"#;
    let mesh = r#"{"rows":[
        {"gatewayId":"far","gateway":"Linux","online":true,"agent":{"id":"far:R","name":"R","lead":"L","order":1},"session":{"id":"far:r","cwd":"/work/app","status":"idle","pendingPermissionCount":0}},
        {"gatewayId":"far","gateway":"Linux","online":true,"agent":{"id":"far:FL","name":"FL","leads":true},"session":{"id":"far:fl","cwd":"/work/app","status":"idle","pendingPermissionCount":0}},
        {"gatewayId":"far","gateway":"Linux","online":true,"agent":{"id":"far:X","name":"X","lead":"far:FL","order":1},"session":{"id":"far:x","cwd":"/work/app","status":"idle","pendingPermissionCount":0}}
    ]}"#;
    list.set_mesh("mac".into(), Some(pairs.into()), Some(mesh.into()));
    let frame = |key: &str, top: f64| DragFrame { key: key.into(), top, height: 40.0 };

    list.toggle_team("mac".into(), "lead".into());
    list.begin_drag("mac:a".into());
    let drawn: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).map(|r| r.key).collect();
    assert_eq!(&drawn[..4], ["mac:lead", "mac:a", "mac:far:r", "mac:b"], "{drawn:?}");
    let frames = vec![
        frame("mac:lead", 0.0),
        frame("mac:a", 40.0),
        frame("mac:far:r", 80.0),
        frame("mac:b", 120.0),
        frame("mac:far:fl", 160.0),
        frame("win:wl", 200.0),
    ];
    assert_eq!(
        list.drag_move(frames.clone(), 150.0).unwrap().refusal.as_deref(),
        Some("A team on Linux cannot be joined from this app yet")
    );
    assert_eq!(list.drag_move(frames.clone(), 190.0).unwrap().refusal.as_deref(), Some("A team on Win cannot be joined from this app yet"));
    let end = list.drag_move(frames, 110.0).unwrap();
    assert_eq!((end.lane.as_str(), end.before), ("team:mac:lead", None));
    let ListDrop::Team { lead_agent_id, order, siblings, .. } = list.end_drag(true) else { panic!("no reorder") };
    assert_eq!((lead_agent_id.as_str(), order), ("L", 2.0));
    assert_eq!(
        siblings.iter().map(|s| (s.host_id.as_str(), s.agent_id.as_str(), s.order)).collect::<Vec<_>>(),
        [("mac", "B", 1.0)],
        "the remote sibling keeps place 0 and gets no write"
    );

    list.toggle_team("mac".into(), "far:fl".into());
    list.begin_drag("mac:away".into());
    let drawn: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).map(|r| r.key).collect();
    let team: Vec<_> = drawn.iter().skip_while(|k| *k != "mac:far:fl").take(3).cloned().collect();
    assert_eq!(team, ["mac:far:fl", "mac:away", "mac:far:x"], "{drawn:?}");
    let frames = vec![frame("mac:far:fl", 0.0), frame("mac:away", 40.0), frame("mac:far:x", 80.0)];
    let end = list.drag_move(frames, 70.0).unwrap();
    assert_eq!((end.lane.as_str(), end.before), ("team:mac:far:fl", None));
    let ListDrop::Team { lead_agent_id, order, siblings, .. } = list.end_drag(true) else { panic!("no reorder under a remote lead") };
    assert_eq!((lead_agent_id.as_str(), order, siblings.len()), ("far:FL", 1.0, 0));
}

#[test]
fn a_reading_without_a_card_the_list_knows_is_no_target_and_the_place_it_rests_in_is_no_move() {
    let (list, frame) = team_of_three();
    let whole =
        || vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 200.0), frame("plain", 240.0)];
    list.begin_drag("h1:solo".into());
    assert_eq!(list.drag_move(whole(), 150.0).unwrap().join.as_deref(), Some("h1:other"));
    let rest = list.drag_move(whole(), 180.0).unwrap();
    assert_eq!((rest.join, rest.leave, rest.refusal, rest.gap), (None, false, None, false));
    assert!(matches!(list.end_drag(true), ListDrop::Nothing));

    list.begin_drag("h1:solo".into());
    assert_eq!(list.drag_move(whole(), 150.0).unwrap().join.as_deref(), Some("h1:other"));
    assert_eq!(list.drag_move(vec![frame("solo", 200.0)], 150.0), None, "no card the list knows has a frame");
    assert!(matches!(list.end_drag(true), ListDrop::Nothing));

    list.begin_drag("h1:solo".into());
    assert_eq!(list.drag_move(whole(), 150.0).unwrap().join.as_deref(), Some("h1:other"));
    assert_eq!(list.drag_move(vec![DragFrame { key: "gone".into(), top: 0.0, height: 40.0 }], 150.0), None);
    assert!(matches!(list.end_drag(true), ListDrop::Nothing));

    list.begin_drag("h1:solo".into());
    assert_eq!(list.drag_move(whole(), 150.0).unwrap().join.as_deref(), Some("h1:other"));
    assert!(matches!(list.end_drag(true), ListDrop::Team { .. }));
}

#[test]
fn a_leave_needs_the_team_the_card_was_lifted_from() {
    let (list, frame) = team_of_three();
    let frames = || vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 200.0)];
    list.begin_drag("h1:a".into());
    assert!(list.drag_move(frames(), 130.0).unwrap().leave);
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let moved = [
        idle("lead", &agent("L", r#","leads":true"#)),
        idle("a", &agent("A", r#","lead":"O","order":1"#)),
        idle("b", &agent("B", r#","lead":"L","order":1"#)),
        idle("other", &agent("O", r#","leads":true"#)),
        idle("o1", &agent("O1", r#","lead":"O","order":0"#)),
        idle("solo", &agent("S", "")),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&moved)).unwrap();
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "another client moved it to O meanwhile: the leave would undo that");

    list.begin_drag("h1:b".into());
    assert!(list.drag_move(frames(), 130.0).unwrap().leave);
    assert!(matches!(list.end_drag(true), ListDrop::Leave));
}

fn drawn_keys(list: &SessionList) -> Vec<String> {
    list.groups(0.0).into_iter().flat_map(|g| g.rows).map(|r| r.key).collect()
}

fn grown_team(without: &[&str]) -> String {
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let sessions = [
        ("lead", idle("lead", &agent("L", r#","leads":true"#))),
        ("a", idle("a", &agent("A", r#","lead":"L","order":0"#))),
        ("b", idle("b", &agent("B", r#","lead":"L","order":1"#))),
        ("c", idle("c", &agent("C", r#","lead":"L","order":2"#))),
        ("other", idle("other", &agent("O", r#","leads":true"#))),
        ("o1", idle("o1", &agent("O1", r#","lead":"O","order":0"#))),
        ("solo", idle("solo", &agent("S", ""))),
    ];
    body(&sessions.into_iter().filter(|(id, _)| !without.contains(id)).map(|(_, s)| s).collect::<Vec<_>>())
}

#[test]
fn a_lifted_card_holds_the_list_as_drawn_and_a_drop_that_asks_for_nothing_lets_it_go() {
    let (list, frame) = team_of_three();
    let frames =
        vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 160.0), frame("plain", 200.0)];
    let before = list.groups(0.0);
    list.begin_drag("h1:a".into());
    let aimed = list.drag_move(frames.clone(), 110.0).unwrap();
    list.set_host("h1".into(), "mac".into(), true, grown_team(&[])).unwrap();
    assert_eq!(list.groups(0.0), before, "a team that grew and a card that went change nothing under the finger");
    assert_eq!(list.drag_move(frames.clone(), 110.0).unwrap(), aimed, "the frames read at the lift still answer the same");
    assert!(matches!(list.end_drag(false), ListDrop::Nothing));
    assert_eq!(drawn_keys(&list), ["h1:lead", "h1:a", "h1:b", "h1:c", "h1:other", "h1:solo"], "put back, the list takes the poll");

    list.begin_drag("h1:a".into());
    list.set_host("h1".into(), "mac".into(), true, grown_team(&["c"])).unwrap();
    list.set_host("h1".into(), "mac".into(), true, grown_team(&["b"])).unwrap();
    assert!(drawn_keys(&list).contains(&"h1:b".into()));
    assert!(matches!(list.end_drag(true), ListDrop::Nothing));
    assert_eq!(drawn_keys(&list), ["h1:lead", "h1:a", "h1:c", "h1:other", "h1:solo"], "the latest poll wins");
}

#[test]
fn a_drop_that_asks_holds_the_list_until_it_is_sent_and_then_settles_in_one_step() {
    let (list, frame) = team_of_three();
    let frames =
        vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 160.0), frame("plain", 200.0)];
    let before = list.groups(0.0);
    list.begin_drag("h1:a".into());
    assert_eq!(list.drag_move(frames, 110.0).unwrap().join.as_deref(), Some("h1:other"));
    list.set_host("h1".into(), "mac".into(), true, grown_team(&[])).unwrap();
    let ListDrop::Team { lead_agent_id, .. } = list.end_drag(true) else { panic!("no transfer") };
    assert_eq!(lead_agent_id, "O");
    assert_eq!(list.groups(0.0), before, "the ask is out: the list still draws what was lifted from");
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let moved = [
        idle("lead", &agent("L", r#","leads":true"#)),
        idle("b", &agent("B", r#","lead":"L","order":1"#)),
        idle("other", &agent("O", r#","leads":true"#)),
        idle("o1", &agent("O1", r#","lead":"O","order":0"#)),
        idle("a", &agent("A", r#","lead":"O","order":1"#)),
    ];
    list.set_host("h1".into(), "mac".into(), true, body(&moved)).unwrap();
    assert_eq!(list.groups(0.0), before);
    list.drop_sent();
    list.toggle_team("h1".into(), "other".into());
    assert_eq!(drawn_keys(&list), ["h1:lead", "h1:b", "h1:other", "h1:o1", "h1:a"]);
}

#[test]
fn a_drop_of_a_card_or_onto_a_lead_that_went_while_it_was_up_asks_for_nothing() {
    let (list, frame) = team_of_three();
    let frames =
        vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 160.0), frame("plain", 200.0)];
    list.begin_drag("h1:a".into());
    assert_eq!(list.drag_move(frames.clone(), 110.0).unwrap().join.as_deref(), Some("h1:other"));
    list.set_host("h1".into(), "mac".into(), true, grown_team(&["a"])).unwrap();
    assert_eq!(list.drag_move(frames.clone(), 110.0).unwrap().join.as_deref(), Some("h1:other"), "it is still drawn, so still aimed");
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "the lifted session ended meanwhile");
    assert!(!drawn_keys(&list).contains(&"h1:a".into()));

    list.set_host("h1".into(), "mac".into(), true, grown_team(&[])).unwrap();
    let frames =
        vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("c", 120.0), frame("other", 160.0), frame("solo", 200.0)];
    list.begin_drag("h1:a".into());
    assert_eq!(list.drag_move(frames.clone(), 150.0).unwrap().join.as_deref(), Some("h1:other"));
    list.set_host("h1".into(), "mac".into(), true, grown_team(&["other", "o1"])).unwrap();
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "the lead it aimed at ended meanwhile");

    list.set_host("h1".into(), "mac".into(), true, grown_team(&[])).unwrap();
    list.begin_drag("h1:a".into());
    let above = list.drag_move(frames, 90.0).unwrap();
    assert_eq!((above.lane.as_str(), above.before.as_deref()), ("team:h1:lead", Some("h1:c")));
    list.set_host("h1".into(), "mac".into(), true, grown_team(&["c"])).unwrap();
    let ListDrop::Team { order, siblings, .. } = list.end_drag(true) else { panic!("no reorder") };
    let renumbered: Vec<_> = siblings.iter().map(|s| (s.agent_id.as_str(), s.order)).collect();
    assert_eq!((order, renumbered), (1.0, vec![("B", 0.0)]), "the member it landed before went: last among those the team has now");
}

#[test]
fn a_lifted_heading_holds_the_list_and_its_drop_takes_the_order_and_the_polls_at_once() {
    let list = SessionList::new(None, None);
    let project = |name: &str| format!(r#","project":{{"name":"{name}","root":"/work/{name}"}}"#);
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("w", ""), idle("i", &project("other"))])).unwrap();
    let keys = |list: &SessionList| list.groups(0.0).into_iter().map(|g| g.key).collect::<Vec<_>>();
    let before = list.groups(0.0);
    list.lift_group();
    list.set_host(
        "h1".into(),
        "mac".into(),
        true,
        body(&[idle("w", ""), idle("w2", ""), idle("i", &project("other")), idle("n", &project("new"))]),
    )
    .unwrap();
    assert_eq!(list.groups(0.0), before, "no heading and no card arrives under a lifted project");
    list.move_group("h1:/work/app".into(), "h1:/work/other".into());
    assert_eq!(keys(&list), ["h1:/work/other", "h1:/work/app"]);
    list.drop_group();
    let after = list.groups(0.0);
    assert_eq!(
        after.iter().map(|g| (g.key.as_str(), g.rows.len())).collect::<Vec<_>>(),
        [("h1:/work/other", 1), ("h1:/work/app", 2), ("h1:/work/new", 1)]
    );

    list.begin_drag("h1:w".into());
    list.lift_group();
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("w", "")])).unwrap();
    assert!(matches!(list.end_drag(false), ListDrop::Nothing));
    assert_eq!(list.groups(0.0), after, "a heading is still up");
    list.drop_group();
    assert_eq!(keys(&list), ["h1:/work/app"]);
}

#[test]
fn a_drop_still_out_and_a_lifted_heading_both_hold_the_list_whichever_ends_first() {
    let frames = |frame: &dyn Fn(&str, f64) -> DragFrame| {
        vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 160.0), frame("plain", 200.0)]
    };
    let grown = ["h1:lead", "h1:a", "h1:b", "h1:c", "h1:other", "h1:solo"];
    for card_first in [true, false] {
        let (list, frame) = team_of_three();
        let before = list.groups(0.0);
        list.begin_drag("h1:a".into());
        assert_eq!(list.drag_move(frames(&frame), 110.0).unwrap().join.as_deref(), Some("h1:other"));
        list.lift_group();
        list.set_host("h1".into(), "mac".into(), true, grown_team(&[])).unwrap();
        assert!(matches!(list.end_drag(true), ListDrop::Team { .. }));
        if card_first {
            list.drop_sent()
        } else {
            list.drop_group()
        }
        assert!(list.held());
        assert_eq!(list.groups(0.0), before, "one of the two is still out");
        if card_first {
            list.drop_group()
        } else {
            list.drop_sent()
        }
        assert!(!list.held());
        assert_eq!(drawn_keys(&list), grown);
    }

    let (list, frame) = team_of_three();
    let before = list.groups(0.0);
    list.begin_drag("h1:a".into());
    list.drag_move(frames(&frame), 150.0).unwrap();
    assert!(list.drag_move(frames(&frame), 125.0).unwrap().leave);
    list.set_host("h1".into(), "mac".into(), true, grown_team(&[])).unwrap();
    assert!(matches!(list.end_drag(true), ListDrop::Leave));
    assert_eq!(list.groups(0.0), before, "a leave is an ask too");
    list.drop_sent();
    assert_eq!(drawn_keys(&list), grown);
}

#[test]
fn a_meta_read_while_the_list_is_held_is_kept_for_when_it_is_let_go() {
    let list = SessionList::new(None, None);
    let lead = idle("l2", r#","agent":{"id":"L2","name":"Lead","leads":true}"#);
    let meta = r#"{"protocolVersion":1}"#;
    list.set_host("h1".into(), "mac".into(), true, body(&[idle("s1", "")])).unwrap();
    let seed = |list: &SessionList| list.agent_seed("h2".into(), None).map(|s| s.leads.into_iter().map(|l| l.agent_id).collect::<Vec<_>>());
    list.lift_group();
    list.set_host("h2".into(), "win".into(), false, body(std::slice::from_ref(&lead))).unwrap();
    assert!(list.set_meta("h2".into(), meta.into()));
    assert_eq!(seed(&list), None, "a held list does not know the gateway yet");
    list.drop_group();
    assert_eq!(seed(&list), Some(vec!["L2".to_owned()]), "the meta answer came through with the rows");

    list.begin_drag("h1:s1".into());
    list.remove_host("h2".into());
    assert_eq!(seed(&list), Some(vec!["L2".to_owned()]));
    list.set_host("h2".into(), "win".into(), false, body(std::slice::from_ref(&lead))).unwrap();
    assert!(matches!(list.end_drag(false), ListDrop::Nothing));
    assert_eq!(seed(&list), None, "removed and saved again, its meta is to be read again");

    list.lift_group();
    list.remove_host("h2".into());
    list.set_host("h2".into(), "win".into(), false, body(&[lead])).unwrap();
    assert!(list.set_meta("h2".into(), meta.into()));
    list.drop_group();
    assert_eq!(seed(&list), Some(vec!["L2".to_owned()]));
}

#[test]
fn a_gateway_removed_under_a_held_list_keeps_its_cards_and_their_read_marks_until_it_is_let_go() {
    let list = SessionList::new(None, None);
    let member = |n: u32| idle("s1", &format!(r#","proseCount":{n},"agent":{{"id":"a1","name":"Docs","lead":"Lead"}}"#));
    list.set_host("h1".into(), "mac".into(), true, body(&[member(2)])).unwrap();
    assert!(list.mark_seen("h1".into(), "s1".into(), 10_000.0));
    list.set_host("h1".into(), "mac".into(), true, body(&[member(5)])).unwrap();
    let (before, marks) = (list.groups(0.0), list.marks_json());
    assert_eq!(list.unseen_total(), 3);
    list.lift_group();
    assert!(!list.remove_host("h1".into()), "the marks change when the list is let go");
    assert_eq!((list.groups(0.0), list.unseen_total(), list.marks_json()), (before, 3, marks.clone()));
    list.drop_group();
    assert!(list.groups(0.0).is_empty());
    assert_ne!(list.marks_json(), marks);
}

#[test]
fn a_sibling_on_a_second_configured_gateway_is_written_on_its_own() {
    let list = SessionList::new(Some(r#"{"groupBy":"none"}"#.into()), None);
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let mac = [
        idle("lead", &agent("L", r#","leads":true"#)),
        idle("a", &agent("A", r#","lead":"L","order":1"#)),
        idle("b", &agent("B", r#","lead":"L","order":2"#)),
    ];
    list.set_host("mac".into(), "Mac".into(), true, body(&mac)).unwrap();
    list.set_host("win".into(), "Win".into(), false, body(&[idle("w", &agent("W", r#","lead":"mac-id:L","order":0"#))])).unwrap();
    list.set_mesh(
        "mac".into(),
        Some(r#"{"gatewayId":"mac-id","pairs":[{"gatewayId":"win-id","name":"Win"}]}"#.into()),
        Some(r#"{"rows":[]}"#.into()),
    );
    list.set_mesh(
        "win".into(),
        Some(r#"{"gatewayId":"win-id","pairs":[{"gatewayId":"mac-id","name":"Mac"}]}"#.into()),
        Some(r#"{"rows":[]}"#.into()),
    );
    let frame = |key: &str, top: f64| DragFrame { key: key.into(), top, height: 40.0 };

    list.toggle_team("mac".into(), "lead".into());
    list.begin_drag("mac:b".into());
    let drawn: Vec<_> = list.groups(0.0).into_iter().flat_map(|g| g.rows).map(|r| r.key).collect();
    assert_eq!(drawn, ["mac:lead", "win:w", "mac:a", "mac:b"]);
    let frames = vec![frame("mac:lead", 0.0), frame("win:w", 40.0), frame("mac:a", 80.0), frame("mac:b", 120.0)];
    let first = list.drag_move(frames, 45.0).unwrap();
    assert_eq!((first.lane.as_str(), first.before.as_deref()), ("team:mac:lead", Some("win:w")));
    let ListDrop::Team { lead_agent_id, order, siblings, .. } = list.end_drag(true) else { panic!("no reorder") };
    assert_eq!((lead_agent_id.as_str(), order), ("L", 0.0));
    assert_eq!(
        siblings.iter().map(|s| (s.host_id.as_str(), s.agent_id.as_str(), s.order)).collect::<Vec<_>>(),
        [("win", "W", 1.0), ("mac", "A", 2.0)]
    );
}

#[test]
fn a_card_the_rows_do_not_hold_that_is_measured_under_the_lifted_one_is_no_gap() {
    let (list, frame) = team_of_three();
    let frames = || vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("solo", 160.0)];
    let stale = || vec![frame("lead", 0.0), frame("a", 40.0), frame("b", 80.0), frame("other", 120.0), frame("ghost", 160.0)];
    let agent = |id: &str, extra: &str| format!(r#","agent":{{"id":"{id}","name":"{id}"{extra}}}"#);
    let without_solo = [
        idle("lead", &agent("L", r#","leads":true"#)),
        idle("a", &agent("A", r#","lead":"L","order":0"#)),
        idle("b", &agent("B", r#","lead":"L","order":1"#)),
        idle("other", &agent("O", r#","leads":true"#)),
        idle("o1", &agent("O1", r#","lead":"O","order":0"#)),
    ];
    list.begin_drag("h1:a".into());
    assert_eq!(list.drag_move(frames(), 150.0).unwrap().join.as_deref(), Some("h1:solo"));
    assert_eq!(
        list.drag_move(stale(), 150.0),
        None,
        "the other cards still have frames, the one the lifted card is over is not the list's"
    );
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "never a leave");

    list.begin_drag("h1:a".into());
    assert_eq!(list.drag_move(frames(), 150.0).unwrap().join.as_deref(), Some("h1:solo"));
    list.set_host("h1".into(), "mac".into(), true, body(&without_solo)).unwrap();
    assert_eq!(list.drag_move(frames(), 150.0).unwrap().join.as_deref(), Some("h1:solo"), "a poll takes no card from under a lifted one");
    assert!(matches!(list.end_drag(true), ListDrop::Nothing), "the drop is judged against the poll: never a leave");

    list.begin_drag("h1:a".into());
    assert_eq!(
        list.drag_move(stale(), 110.0).unwrap().join.as_deref(),
        Some("h1:other"),
        "a stale frame elsewhere does not block a known card"
    );
    assert!(matches!(list.end_drag(true), ListDrop::Team { .. }));
}

#[test]
fn archived_projects_draw_apart_and_never_move() {
    let list = SessionList::new(None, None);
    let old = r#"{"id":"old1","status":"idle","cwd":"/work/old","createdAt":1000,"lastSeq":4,"pendingPermissionCount":0,"project":{"name":"Old","root":"/work/old"},"projectArchived":true}"#;
    let projects = r#"[{"root":"/work/gone","name":"Gone","archived":true},{"root":"/work/new","name":"New"}]"#;
    let body = format!(r#"{{"sessions":[{},{old}],"projects":{projects}}}"#, idle("s1", ""));
    list.set_host("h1".into(), "mac".into(), true, body).unwrap();
    let active = list.groups(0.0);
    let ids: Vec<_> = active.iter().flat_map(|g| g.rows.iter().map(|r| r.session_id.as_str())).collect();
    assert_eq!(ids, ["s1"]);
    assert!(active.iter().all(|g| !g.archived));
    assert!(active.iter().any(|g| g.label.as_deref() == Some("New")));
    assert!(!active.iter().any(|g| g.label.as_deref() == Some("Gone")));
    let archived = list.archived_groups(0.0);
    let labels: Vec<_> = archived.iter().map(|g| g.label.clone().unwrap_or_default()).collect();
    assert_eq!(archived.len(), 2, "{labels:?}");
    assert_eq!(labels, ["Gone", "Old"], "by name");
    assert!(archived.iter().all(|g| g.archived && !g.reorderable));
    assert!(archived.iter().all(|g| g.collapsed), "folded until opened");
    list.toggle_group(archived[1].key.clone());
    assert_eq!(list.archived_groups(0.0).iter().map(|g| g.collapsed).collect::<Vec<_>>(), [true, false]);
    let ids: Vec<_> = archived.iter().flat_map(|g| g.rows.iter().map(|r| r.session_id.as_str())).collect();
    assert_eq!(ids, ["old1"]);
    assert_eq!(archived.iter().find(|g| !g.rows.is_empty()).unwrap().cwd.as_deref(), Some("/work/old"));
}

fn archived_at(id: &str, root: &str, extra: &str) -> String {
    format!(
        r#"{{"id":"{id}","status":"idle","cwd":"{root}","createdAt":1000,"lastSeq":4,"pendingPermissionCount":0,"project":{{"name":"P","root":"{root}"}},"projectArchived":true{extra}}}"#
    )
}

#[test]
fn the_closed_archived_section_counts_its_projects_and_hands_over_the_agents_that_need_a_person() {
    let list = SessionList::new(None, None);
    let waiting = archived_at("w1", "/work/old", r#","pendingPermissionCount":1"#).replace(r#""pendingPermissionCount":0,"#, "");
    let plain =
        r#"{"id":"e1","status":"closed","cwd":"/loose","createdAt":1000,"lastSeq":4,"pendingPermissionCount":0,"projectArchived":true}"#;
    let body = format!(r#"{{"sessions":[{},{waiting},{},{plain}]}}"#, idle("s1", ""), archived_at("o2", "/work/other", ""));
    list.set_host("h1".into(), "mac".into(), true, body).unwrap();
    let section = list.archived_section(0.0);
    assert_eq!(section.projects, 2, "Earlier is no project");
    assert_eq!(section.attention, 1);
    assert_eq!(section.waiting.iter().map(|r| r.session_id.as_str()).collect::<Vec<_>>(), ["w1"]);
    assert!(section.fold_summary.unwrap().contains("1 needs you"));
}

#[test]
fn an_earlier_group_in_both_parts_keeps_its_own_key_and_fold() {
    let list = SessionList::new(None, None);
    let loose = |id: &str, archived: bool| {
        format!(
            r#"{{"id":"{id}","status":"closed","cwd":"/loose{id}","createdAt":1000,"lastSeq":4,"pendingPermissionCount":0,"projectArchived":{archived}}}"#
        )
    };
    list.set_host("h1".into(), "mac".into(), true, body(&[loose("a", false), loose("b", true)])).unwrap();
    let active = list.groups(0.0);
    let archived = list.archived_groups(0.0);
    let (a, b) = (active.iter().find(|g| g.earlier).unwrap(), archived.iter().find(|g| g.earlier).unwrap());
    assert_ne!(a.key, b.key);
    let before = a.collapsed;
    list.toggle_group(b.key.clone());
    assert_eq!(list.groups(0.0).iter().find(|g| g.earlier).unwrap().collapsed, before);
    assert_ne!(list.archived_groups(0.0).iter().find(|g| g.earlier).unwrap().collapsed, b.collapsed);
}

#[test]
fn a_registry_and_its_sessions_that_disagree_draw_one_heading_in_each_part_under_distinct_keys() {
    for (session_archived, entry_archived) in [(false, true), (true, false)] {
        let list = SessionList::new(None, None);
        let session = format!(
            r#"{{"id":"s1","status":"idle","cwd":"/work/app","createdAt":1000,"lastSeq":4,"pendingPermissionCount":0,"project":{{"name":"App","root":"/work/app"}},"projectArchived":{session_archived}}}"#
        );
        let body = format!(r#"{{"sessions":[{session}],"projects":[{{"root":"/work/app","name":"App","archived":{entry_archived}}}]}}"#);
        list.set_host("h1".into(), "mac".into(), true, body).unwrap();
        let (active, archived) = (list.groups(0.0), list.archived_groups(0.0));
        assert_eq!((active.len(), archived.len()), (1, 1));
        assert_ne!(active[0].key, archived[0].key);
        let carded = if session_archived { &archived[0] } else { &active[0] };
        let empty = if session_archived { &active[0] } else { &archived[0] };
        assert_eq!(carded.rows.len(), 1);
        assert!(empty.rows.is_empty());
        assert_eq!(list.archived_section(0.0).projects, 1);
    }
}

#[test]
fn the_same_activity_label_can_change_the_face_on_a_card() {
    let list = SessionList::new(None, None);
    for kind in ["thinking", "writing", "command", "reading"] {
        let extra = format!(
            r#","pendingPermissionCount":0,"agent":{{"id":"a","name":"A"}},"activity":{{"kind":"{kind}","text":"Same","since":1}}"#
        );
        list.set_host("h1".into(), "mac".into(), true, body(&[session("s1", "running", &extra)])).unwrap();
        let row = list.groups(0.0).into_iter().flat_map(|g| g.rows).next().unwrap();
        let face = row.face.unwrap();
        assert_eq!(face.kind.as_deref(), Some(kind));
        assert_eq!(face.state, wdffi::FaceState::Working);
    }
}
